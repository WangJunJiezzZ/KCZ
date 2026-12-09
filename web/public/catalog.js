export function httpUrl(value, base) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim(), base);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export function readSources(data, base) {
  const records = Array.isArray(data?.sites) ? data.sites : [];
  const catalogRoot = httpUrl('./catalog/', base);
  const sources = [];
  for (const record of records) {
    if (!record || ![0, 1, '0', '1'].includes(record.type)) continue;
    const url = httpUrl(record.api, base);
    if (!url) continue;
    const type = Number(record.type);
    const builtin = Boolean(catalogRoot && url.origin === catalogRoot.origin && url.pathname.startsWith(catalogRoot.pathname));
    sources.push({ id: type + ':' + url.href, name: String(record.name || url.hostname), url: url.href, type, builtin });
  }
  return { sources, skipped: records.length - sources.length };
}

function readLines(record, base) {
  const names = String(record.vod_play_from ?? '').split('$$$');
  return String(record.vod_play_url ?? '').split('$$$').map((playlist, index) => {
    const episodes = playlist.split('#').flatMap(entry => {
      const parts = entry.split('$');
      const direct = parts.length === 1;
      const address = (direct ? parts[0] : parts[1]).split('|||')[0];
      if (direct && !/^https?:|^\/\//i.test(address)) return [];
      const url = httpUrl(address, base);
      return url ? [{ name: (direct ? '' : parts[0].trim()) || '正片', url: url.href }] : [];
    });
    return { name: names[index]?.trim() || '线路 ' + (index + 1), episodes };
  }).filter(line => line.episodes.length);
}

function episodeOrderKey(label) {
  const name = label.normalize('NFKC').trim();
  const season = /^s\s*(\d{1,3})\s*e\s*(\d{1,4})$/i.exec(name);
  if (season) return Number(season[1]) * 10000 + Number(season[2]);

  const date = /^((?:19|20)\d{2})[-./年]?(0[1-9]|1[0-2])[-./月]?(0[1-9]|[12]\d|3[01])(?:日|期)?$/.exec(name);
  if (date) return Number(date.slice(1).join(''));

  const number = /^(?:第\s*|ep(?:isode)?\s*)?(\d{1,4})\s*(?:集|话|期|回)?$/i.exec(name);
  return number ? Number(number[1]) : null;
}

export function orderEpisodes(episodes) {
  const numbered = [];
  const other = [];
  for (const episode of episodes) {
    const order = episodeOrderKey(episode.name);
    if (order === null) other.push(episode);
    else numbered.push({ episode, order });
  }
  numbered.sort((left, right) => right.order - left.order);
  return [
    ...numbered.map(({ episode, order }, index) => ({
      episode, order, previous: numbered[index + 1]?.episode, next: numbered[index - 1]?.episode
    })),
    ...other.map((episode, index) => ({ episode, order: null, previous: other[index - 1], next: other[index + 1] }))
  ];
}

function readXml(body) {
  const xml = new DOMParser().parseFromString(body, 'application/xml');
  if (!xml.documentElement || xml.querySelector('parsererror')) throw new Error('采集接口没有返回有效的 XML。');
  const list = xml.querySelector('list');
  return {
    page: list?.getAttribute('page'),
    pagecount: list?.getAttribute('pagecount'),
    class: Array.from(xml.querySelectorAll('class > ty'), node => ({ type_id: node.getAttribute('id'), type_name: node.textContent })),
    list: Array.from(xml.querySelectorAll('list > video'), node => {
      const field = key => node.querySelector(key)?.textContent || '';
      const lines = Array.from(node.querySelectorAll('dl > dd'));
      return {
        vod_id: field('id'), vod_name: field('name'), vod_pic: field('pic'), vod_remarks: field('note'),
        vod_content: field('des'), vod_year: field('year'), vod_area: field('area'),
        type_id: field('tid'), type_name: field('type'),
        vod_play_from: lines.map(line => line.getAttribute('flag')).join('$$$'),
        vod_play_url: lines.map(line => line.textContent).join('$$$')
      };
    })
  };
}

export function readResult(data, base) {
  if (!data || typeof data !== 'object' || !(Array.isArray(data.list) || Array.isArray(data.class))) {
    throw new Error('片源没有返回有效的片单。');
  }
  const items = (Array.isArray(data.list) ? data.list : []).flatMap((record, index) => {
    if (!record || typeof record.vod_name !== 'string' || !record.vod_name.trim()) return [];
    return [{
      id: String(record.vod_id ?? index),
      title: record.vod_name,
      picture: httpUrl(record.vod_pic, base)?.href || '',
      note: String(record.vod_remarks ?? ''),
      year: String(record.vod_year ?? '').trim(),
      metadata: [record.vod_year, record.type_name, record.vod_area].filter(Boolean).join(' · '),
      description: String(record.vod_content ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      category: String(record.type_id ?? ''),
      lines: readLines(record, base)
    }];
  });
  const categories = (Array.isArray(data.class) ? data.class : []).flatMap(record => {
    if (!record || record.type_id == null || typeof record.type_name !== 'string') return [];
    return [{ id: String(record.type_id), title: record.type_name }];
  });
  const pageCount = Number(data.pagecount);
  return { items, categories, pages: Number.isSafeInteger(pageCount) && pageCount > 0 ? pageCount : 1 };
}

export async function fetchCatalog(source, params = {}, signal) {
  const url = new URL(source.url);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  const response = await fetch(url, { credentials: source.builtin ? 'same-origin' : 'omit', signal });
  if (!response.ok) {
    const details = source.builtin ? await response.json().catch(() => null) : null;
    throw new Error(details?.message || '片源返回 HTTP ' + response.status + '。');
  }
  const body = await response.text();
  return readResult(source.type === 0 ? readXml(body) : JSON.parse(body), response.url);
}

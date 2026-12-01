const providers = {
  ruyi: {
    url: 'https://cj.rytvapi.com/api.php/provide/vod/from/rym3u8/',
    retryUrl: 'https://cj.rycjapi.com/api.php/provide/vod/from/rym3u8/',
    flag: 'rym3u8'
  },
  feifan: {
    url: 'https://api.ffzyapi.com/api.php/provide/vod/from/ffm3u8/',
    retryUrl: 'https://cj2.ffzyapi.com/api.php/provide/vod/from/ffm3u8/',
    flag: 'ffm3u8'
  },
  baofeng: {
    url: 'https://apibfzy.com/api.php/provide/vod/',
    retryUrl: 'https://bfzyapi.com/api.php/provide/vod/',
    flag: 'bfzym3u8'
  },
  hongniu: {
    url: 'https://www.hongniuzy2.com/api.php/provide/vod/',
    flag: 'hnm3u8'
  },
  s360: {
    url: 'https://360zyzz.com/api.php/provide/vod/',
    retryUrl: 'https://360zy.com/api.php/provide/vod/',
    flag: '360zy'
  },
  jinying: {
    url: 'https://jyzyapi.com/provide/vod/from/jinyingm3u8/',
    flag: 'jinyingm3u8'
  },
  wujin: {
    url: 'https://api.wujinapi.com/api.php/provide/vod/',
    flag: 'wjm3u8',
    excludedIds: new Set(['93364']) // The listed Interstellar cut was only 85 minutes.
  },
  qiyi: {
    url: 'https://www.iqiyizyapi.com/api.php/provide/vod/',
    retryUrl: 'https://iqiyizy.com/api.php/provide/vod/',
    flag: 'iqym3u8'
  }
};
const homeCache = new Map();
const kuaiche4k = {
  url: 'https://www.kuaichezy.com/api.php/provide/vod/',
  retryUrl: 'https://caiji.kuaichezy.org/api.php/provide/vod/',
  flag: 'kcm3u8',
  category: '62'
};
const kuaichePages = new Map();
const kuaicheManifests = new Map();
const kuaichePageLimit = 50;

function publicMedia(record, flag) {
  const labels = String(record.vod_play_from || '').split('$$$');
  const url = String(record.vod_play_url || '').split('$$$')[labels.indexOf(flag)];
  return (url || '').split('#').flatMap(part => {
    const [label, address] = part.split('$');
    if (!address) return [];
    try {
      const stream = new URL(address.split('|||')[0]);
      if (stream.protocol === 'https:' && !stream.username && !stream.password && /\.m3u8(?:$|\/)/i.test(stream.pathname)) {
        return [label.trim() + '$' + stream.href];
      }
    } catch {
      // A malformed episode is omitted from the available lines.
    }
    return [];
  }).join('#');
}

async function fetchProvider(address, params) {
  const upstream = new URL(address);
  for (const [key, value] of Object.entries(params)) upstream.searchParams.set(key, value);
  const response = await fetch(upstream, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Provider failed');
  const result = await response.json();
  if (!Array.isArray(result.list)) throw new Error('Provider returned an invalid catalog');
  return result;
}

async function fetchCatalog(provider, params) {
  try {
    return await fetchProvider(provider.url, params);
  } catch {
    return fetchProvider(provider.retryUrl || provider.url, params);
  }
}

function catalogRecords(records, flag) {
  return records.flatMap(record => {
    if (!record || typeof record.vod_name !== 'string') return [];
    const links = publicMedia(record, flag);
    if (!links) return [];
    return [{
      vod_id: record.vod_id,
      vod_name: record.vod_name,
      vod_pic: record.vod_pic,
      vod_remarks: record.vod_remarks,
      vod_year: record.vod_year,
      vod_area: record.vod_area,
      type_id: record.type_id,
      type_name: record.type_name,
      vod_content: record.vod_content,
      vod_play_from: '在线播放',
      vod_play_url: links
    }];
  });
}

function cacheKuaiche(cache, key, load) {
  const cached = cache.get(key);
  if (cached?.expires > Date.now()) return cached.promise;
  const entry = { expires: Date.now() + 300000, promise: load() };
  if (cache.size >= 512) cache.delete(cache.keys().next().value);
  cache.set(key, entry);
  entry.promise.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  return entry.promise;
}

function kuaichePage(page) {
  return cacheKuaiche(kuaichePages, page, () =>
    fetchCatalog(kuaiche4k, { ac: 'detail', t: kuaiche4k.category, pg: page }));
}

async function inBatches(items, size, visit) {
  const results = [];
  for (let offset = 0; offset < items.length; offset += size) {
    results.push(...await Promise.all(items.slice(offset, offset + size).map(visit)));
  }
  return results;
}

async function hasKuaiche4k(address) {
  const url = new URL(address);
  if (!/^v\d+\.kuaichezym3u8\.com$/.test(url.hostname) || url.port) return false;
  return cacheKuaiche(kuaicheManifests, url.href, async () => {
    const result = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(3000) });
    if (!result.ok || !result.body) {
      await result.body?.cancel();
      return false;
    }
    const decoder = new TextDecoder();
    let manifest = '';
    let received = 0;
    for await (const chunk of result.body) {
      received += chunk.byteLength;
      if (received > 16384) return false;
      manifest += decoder.decode(chunk, { stream: true });
    }
    manifest += decoder.decode();
    if (!manifest.startsWith('#EXTM3U')) return false;
    const variants = manifest.matchAll(/^#EXT-X-STREAM-INF:[^\r\n]*\bRESOLUTION=(\d+)x(\d+)\b/gm);
    return [...variants].some(([, width, height]) => Number(width) >= 3800 && Number(height) >= 1440);
  }).catch(() => false);
}

async function getKuaiche4k(query) {
  const rawPage = query.get('pg') || '1';
  const page = /^\d{1,2}$/.test(rawPage) ? Number(rawPage) : 1;
  if (page < 1 || page > kuaichePageLimit) return { list: [], class: [], pagecount: 1 };

  const titleKey = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const keyword = titleKey(query.get('wd')?.trim().slice(0, 100) || '');
  const id = query.get('ids');
  const first = await kuaichePage(keyword || id ? 1 : page);
  let records = first.list;
  let pages = Math.min(kuaichePageLimit, Math.max(1, Number(first.pagecount) || 1));
  if (keyword || id) {
    // The upstream API supports paged category listings without title search.
    const remaining = Array.from({ length: pages - 1 }, (_, index) => index + 2);
    const results = await inBatches(remaining, 6, kuaichePage);
    records = records.concat(...results.map(result => result.list)).filter(record =>
      record && (id ? String(record.vod_id) === id : typeof record.vod_name === 'string' && titleKey(record.vod_name).includes(keyword)));
    pages = Math.max(1, Math.ceil(records.length / 20));
    records = records.slice((page - 1) * 20, page * 20);
  }

  const rows = catalogRecords(records.filter(record => String(record?.type_id) === kuaiche4k.category), kuaiche4k.flag);
  const checked = await inBatches(rows, 10, async row => {
    const entries = row.vod_play_url.split('#');
    const valid = await Promise.all(entries.map(entry => hasKuaiche4k(entry.slice(entry.indexOf('$') + 1))));
    const links = entries.filter((_, index) => valid[index]);
    if (!links.length) return null;
    return { ...row, vod_remarks: '', vod_play_from: '4K 在线播放', vod_play_url: links.join('#') };
  });
  return { list: checked.filter(Boolean), class: [], pagecount: pages };
}

export async function getCatalog(key, query) {
  if (key === 'kuaiche4k') return getKuaiche4k(query);
  const provider = Object.hasOwn(providers, key) ? providers[key] : null;
  if (!provider) return null;

  const params = { ac: 'detail' };
  for (const name of ['t', 'ids', 'pg']) {
    const value = query.get(name);
    if (value && /^\d{1,12}$/.test(value)) params[name] = value;
  }
  const keyword = query.get('wd')?.trim().slice(0, 100);
  if (keyword) params.wd = keyword;
  const home = !params.t && !params.ids && !params.wd && (!params.pg || params.pg === '1');
  const cached = home ? homeCache.get(key) : null;
  if (cached && Date.now() - cached.time < 60000) return cached.data;
  const [details, index] = await Promise.all([
    fetchCatalog(provider, params).catch(error => {
      if (cached) return null;
      throw error;
    }),
    home ? fetchCatalog(provider, {}).catch(() => null) : null
  ]);
  if (!details) return cached.data;
  const records = provider.excludedIds
    ? details.list.filter(record => !provider.excludedIds.has(String(record?.vod_id)))
    : details.list;
  const list = catalogRecords(records, provider.flag);
  const data = { list, class: index?.class || details.class || cached?.data.class || [], pagecount: details.pagecount };
  if (home && list.length) homeCache.set(key, { time: Date.now(), data });
  return data;
}

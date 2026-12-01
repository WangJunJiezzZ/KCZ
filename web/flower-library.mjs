import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { load } from 'cheerio';

const origin = 'https://www.huanjuanwp.shop';
const detailPath = /^\/index\.php\/vod\/detail\/id\/(\d{1,9})\.html$/;
const fidPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const videoFile = /\.(?:mp4|m4v|mkv|avi|mov|webm|ts)$/i;
const destination = 'Wexfnw';
const previousDestination = '来自：分享';
const execute = promisify(execFile);
const bridgeQualities = [['4k', '夸克 4K 转码'], ['super', '夸克 高清转码']];
const visitorQualities = [['original', '夸克 原画优先'], ['4k', '夸克 4K 优先'], ['super', '夸克 高清优先']];
const categories = [
  { type_id: 1, type_name: '电影' },
  { type_id: 2, type_name: '剧集' },
  { type_id: 3, type_name: '动漫' },
  { type_id: 21, type_name: '综艺' },
  { type_id: 22, type_name: '臻彩严选' }
];

function integer(value) {
  const chinese = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  if (/^\d+$/u.test(value)) return Number(value);
  if (value === '两') return 2;
  const [left, right] = value.split('十');
  if (right === undefined) return chinese.indexOf(left);
  return (left ? chinese.indexOf(left) : 1) * 10 + (right ? chinese.indexOf(right) : 0);
}

function seasonNumber(text) {
  const chinese = /第([0-9一二两三四五六七八九十]+)季/u.exec(text);
  const english = /(?:season[\s._-]*|\bS)(\d{1,3})(?:\b|E\d)/i.exec(text);
  return chinese ? integer(chinese[1]) : Number(english?.[1] || 0);
}

function episodeNumber(text) {
  const match = /(?:\bS\d{1,3}E|(?:^|[\s._-])EP?[\s._-]*|第\s*)(\d{1,4})(?!\d)/i.exec(text) ||
    /^0*(\d{1,4})\s*(?:集|话)?(?:[ ._-]|$)/u.exec(text);
  return Number(match?.[1] || 0);
}

function shareUrl(value) {
  try {
    const url = new URL(value);
    if (url.origin !== 'https://pan.quark.cn' || url.username || url.password ||
        !/^\/s\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)) return '';
    const code = url.searchParams.get('pwd');
    return url.origin + url.pathname.replace(/\/$/, '') + (code && /^[\w-]{1,16}$/.test(code) ? '?pwd=' + code : '');
  } catch {
    return '';
  }
}

function picture(value) {
  if (!value) return '';
  try {
    const url = new URL(value, origin);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

export function createFlowerLibrary({ cliPath, cwd, findTarget, findFile, existingSample = {}, resolveCloud, shareReader, original = false }) {
  const qualities = shareReader || original ? visitorQualities : bridgeQualities;
  const selections = new Map();
  const pending = new Map();
  const uncertainTransfers = new Map();
  const cache = new Map();

  function cached(key, build, lifetime = 5 * 60 * 1000) {
    const hit = cache.get(key);
    if (hit?.until > Date.now()) return hit.value;
    const value = build().catch(error => {
      if (cache.get(key)?.value === value) cache.delete(key);
      throw error;
    });
    if (cache.size >= 160) cache.delete(cache.keys().next().value);
    cache.set(key, { until: Date.now() + lifetime, value });
    return value;
  }

  async function cli(args, timeout = 23000) {
    if (!cliPath) throw new Error('夸克转存工具尚未配置。');
    let stdout;
    try {
      ({ stdout } = await execute(process.execPath, [cliPath, ...args], {
        cwd, windowsHide: true, timeout, maxBuffer: 2000000, encoding: 'utf8'
      }));
    } catch (error) {
      stdout = error.stdout;
    }
    for (const line of String(stdout || '').split(/\r?\n/)) {
      try {
        const item = JSON.parse(line);
        if (typeof item.code === 'number' && item.code === 0 && item.data) return item.data;
      } catch {
        // The official tool can include additional status records.
      }
    }
    throw new Error(args[0] === 'saveas' ? '夸克暂未确认转存，请重试。' : '夸克未返回该分享的文件。');
  }

  function page(path) {
    return cached(path, async () => {
      const site = new URL(path, origin);
      if (site.origin !== origin) throw new Error('Unexpected Flower page');
      const response = await fetch(site, { redirect: 'error', signal: AbortSignal.timeout(8500) });
      if (!response.ok) throw new Error('花卷暂时无法打开。');
      return load(await response.text());
    });
  }

  async function filesFromShare(link, season) {
    const list = async args => {
      const files = [];
      for (let pg = 1; ; pg++) {
        const detail = shareReader ? await shareReader({ link, parent: args[2], page: pg, size: 50 })
          : await cli([...args, '--url', link, '--page', String(pg), '--size', '50']);
        const batch = Array.isArray(detail.files) ? detail.files : [];
        files.push(...batch);
        if (batch.length < 50 || files.length >= Number(detail.file_count)) return files;
      }
    };
    function videosFrom(entries, hint, parent) {
      return entries.flatMap(file => {
        if (!fidPattern.test(file.fid) || !videoFile.test(file.filename || '') || !Number.isSafeInteger(Number(file.size)) ||
            Number(file.size) <= 0) return [];
        const foundSeason = seasonNumber(file.filename) || hint;
        if (season && foundSeason && foundSeason !== season) return [];
        return [{ fid: file.fid, name: file.filename, size: Number(file.size), number: episodeNumber(file.filename), parent }];
      });
    }
    const walk = async (parent, depth, hint) => {
      const entries = await list(['share-detail', '--pdir-fid', parent]);
      const folders = entries.filter(file => String(file.file_type) === '0' && fidPattern.test(file.fid));
      const videos = videosFrom(entries, hint, parent);
      if (depth >= 3) return videos;
      for (const folder of folders) {
        const folderSeason = seasonNumber(folder.filename) || hint;
        if (season && folderSeason && season !== folderSeason) continue;
        videos.push(...await walk(folder.fid, depth + 1, folderSeason));
      }
      return videos;
    };
    return cached('share:' + link + ':' + season, async () => {
      if (!shareReader && season && link === shareUrl(existingSample.share) && season === seasonNumber(existingSample.filename)) {
        const term = 'S' + String(season).padStart(2, '0');
        const files = await list(['share-search', '--keyword', term]).catch(() => []);
        const verified = videosFrom(files, 0).filter(file => seasonNumber(file.name) === season && file.number);
        if (verified.some(file => file.fid === existingSample.fid)) return verified;
      }
      return walk('0', 0, 0);
    }, 30 * 60 * 1000);
  }

  async function details(id) {
    return cached('details:' + id, async () => {
      const $ = await page('/index.php/vod/detail/id/' + id + '.html');
      const title = $('h1').first().text().trim();
      if (!title) return null;
      const season = seasonNumber(title);
      const links = new Map();
      $('.down-card').each((_, card) => {
        const link = shareUrl($(card).find('a.down-card-url').attr('href'));
        if (link) links.set(link, $(card).find('.down-card-name').text().trim());
      });
      if (!links.size) {
        return { vod_id: 'hj' + id, vod_name: title, vod_remarks: '暂未找到夸克分享' };
      }
      const collections = await Promise.allSettled([...links].map(async ([link, label]) => {
        const files = await filesFromShare(link, season);
        return files.map(file => ({ ...file, link, label: files.length === 1 ? label : '' }));
      }));
      if (collections.every(result => result.status === 'rejected')) throw new Error('花卷的夸克分享暂时无法读取。');
      const chosen = new Map();
      for (const file of collections.flatMap(result => result.status === 'fulfilled' ? result.value : [])) {
        const number = file.number || episodeNumber(file.label);
        const label = number ? '第' + String(number).padStart(2, '0') + '集' : '';
        const key = label || file.name;
        const previous = chosen.get(key);
        if (!previous || (file.name === existingSample.filename && file.size === existingSample.size)) {
          chosen.set(key, { ...file, label });
        }
      }
      const episodes = [...chosen.values()].map(file => {
        const key = createHash('sha256').update(file.link + '/' + file.fid).digest('hex').slice(0, 32);
        if (selections.size >= 2500) selections.delete(selections.keys().next().value);
        selections.set(key, file);
        return { key, label: file.label || (chosen.size === 1 ? '正片' : file.name.replace(/[$#]/g, ' ')) };
      });
      return {
        vod_id: 'hj' + id, vod_name: title,
        vod_year: $('a[href*="/year/"]').first().text().trim(),
        vod_play_from: qualities.map(([, label]) => label).join('$$$'),
        vod_play_url: qualities.map(([quality]) =>
          episodes.map(({ key, label }) => label + '$/flower-media/' + key + '/' + quality + '.mp4').join('#')).join('$$$')
      };
    });
  }

  async function catalog(query) {
    const id = /^hj(\d{1,9})$/.exec(query.get('ids') || '')?.[1];
    if (id) {
      const item = await details(id);
      return { list: item ? [item] : [], pagecount: 1, class: categories };
    }
    const pg = /^\d{1,6}$/.test(query.get('pg') || '') ? Math.max(1, Number(query.get('pg'))) : 1;
    const keyword = query.get('wd')?.trim().slice(0, 100);
    const category = categories.find(item => String(item.type_id) === query.get('t'));
    const paging = pg === 1 ? '' : '/page/' + pg;
    const path = keyword
      ? pg === 1 ? '/index.php/vod/search.html?wd=' + encodeURIComponent(keyword)
        : '/index.php/vod/search' + paging + '/wd/' + encodeURIComponent(keyword) + '.html'
      : '/index.php/vod/show' + (category ? '/id/' + category.type_id : '') + paging + '.html';
    const $ = await page(path);
    const items = new Map();
    $('a[href*="/vod/detail/id/"]').each((_, anchor) => {
      const href = $(anchor).attr('href');
      const match = detailPath.exec(href || '');
      if (!match) return;
      const image = $(anchor).find('img[alt]').first();
      const title = (image.attr('alt') || $(anchor).find('strong').first().text()).trim();
      if (!title || items.has(match[1])) return;
      items.set(match[1], {
        vod_id: 'hj' + match[1], vod_name: title, vod_pic: picture(image.attr('data-original') || image.attr('data-src')),
        vod_remarks: $(anchor).find('.module-item-note').first().text().trim(),
        type_id: category?.type_id, type_name: category?.type_name
      });
    });
    const last = Array.from($('a[href*="/page/"]'), node => Number(/\/page\/(\d+)/.exec($(node).attr('href') || '')?.[1] || 0));
    return { list: [...items.values()], pagecount: Math.max(pg, ...last), class: categories };
  }

  async function prepare(key, requested) {
    const file = selections.get(key);
    if (!file || !qualities.some(([quality]) => quality === requested)) throw new Error('选集已过期，请重新打开影片。');
    const sameSample = file.name === existingSample.filename && file.size === existingSample.size;
    const identity = file.name + '\0' + file.size;
    let work = pending.get(identity);
    if (!work) {
      work = (async () => {
        if (sameSample) {
          const existing = await findFile('0', file);
          if (existing) return existing;
        }
        const target = await findTarget(destination);
        let personal = target ? await findFile(target, file) : null;
        if (!personal) {
          const previous = await findTarget(previousDestination);
          if (previous) personal = await findFile(previous, file);
        }
        if (!personal) {
          if (!target) throw new Error('夸克根目录找不到「' + destination + '」，本次未发起转存。');
          if ((uncertainTransfers.get(identity) || 0) > Date.now()) {
            throw new Error('夸克仍在处理上次转存，请稍后再播放。');
          }
          if (uncertainTransfers.size >= 2500) uncertainTransfers.delete(uncertainTransfers.keys().next().value);
          uncertainTransfers.set(identity, Date.now() + 120000);
          let transferError;
          try {
            await cli(['saveas', '--url', file.link, '--fid-list', file.fid, '--to-pdir-fid', target], 55000);
          } catch (error) { transferError = error; }
          for (let attempt = 0; attempt < 4 && !personal; attempt++) {
            if (attempt) await new Promise(resolve => setTimeout(resolve, 1000));
            personal = await findFile(target, file);
          }
          if (!personal) throw transferError || new Error('夸克已接收转存，文件还未出现在「' + destination + '」，请稍后重试。');
        }
        uncertainTransfers.delete(identity);
        return personal;
      })().finally(() => pending.delete(identity));
      pending.set(identity, work);
    }
    const personal = await work;
    const quality = await resolveCloud(key, personal, requested, file);
    if (typeof quality === 'object') return quality;
    return { quality, path: '/flower-media/' + key + '/' + quality + '.mp4' };
  }

  return { catalog, prepare, selection: key => selections.get(key) };
}

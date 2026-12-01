import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { quarkFormats, quarkQualityLabels, quarkStreamDetails } from './quark-streams.mjs';

const sourcePath = '/catalog/flower-test';
const qualities = [
  { id: '4k', name: '夸克 4K 转码' },
  { id: 'super', name: '夸克 高清转码' },
];
const mediaPaths = new Map(qualities.map(quality => ['/flower-' + quality.id + '.mp4', quality]));
const selectedMedia = /^\/flower-media\/([a-f0-9]{32})\/(original|4k|2k|super|high|normal|low)\.(mp4|mkv|webm|mov|avi|ts)$/;
export function isBridgeMediaPath(path) {
  return mediaPaths.has(path) || selectedMedia.test(path);
}
const assetPaths = new Set(['/', '/index.html', '/app.js', '/catalog.js', '/hls.js', '/styles.css', '/logo.png']);

function bridgeMediaUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.drive.quark.cn') || url.username || url.password || url.port)
    throw new Error('Unexpected media origin');
  return url;
}

export function readQuarkTvVariants(playback, fileSize) {
  const approved = new Map();
  for (const info of playback.video_info || []) {
    const size = Number(info?.size);
    if (!Number.isSafeInteger(size) || size <= 0 || Number(info.accessable) !== 1 || !info.url) continue;
    const format = String(info.format || '').toLowerCase().replace(/^matroska$/, 'mkv').replace(/^m4v$/, 'mp4');
    if (!quarkFormats.has(format) || format === 'm3u8') continue;
    const original = size === fileSize;
    const quality = original ? 'original' : String(info.resolution).toLowerCase();
    if (!quarkQualityLabels.has(quality) || (!original && info.trans_status !== 'success') || approved.has(quality)) continue;
    let url;
    try { url = bridgeMediaUrl(info.url); } catch { continue; }
    approved.set(quality, { url: url.href, size, quality, ...quarkStreamDetails(info, quality, format) });
  }
  return approved;
}

export function readQuarkTvDownload(download, fid, file) {
  if (!download?.download_url || (download.fid && download.fid !== fid) ||
      (Number(download.size) > 0 && Number(download.size) !== file.size)) return null;
  const format = file.name.split('.').pop().toLowerCase().replace(/^m4v$/, 'mp4');
  if (!quarkFormats.has(format) || format === 'm3u8') return null;
  let url;
  try { url = bridgeMediaUrl(download.download_url); } catch { return null; }
  return { url: url.href, size: file.size, quality: 'original', ...quarkStreamDetails({}, 'original', format) };
}

async function openMedia(url, range, signal) {
  for (let redirects = 0; redirects < 2; redirects++) {
    const reply = await fetch(url, {
      method: 'GET', headers: { Range: range, 'Accept-Encoding': 'identity' }, signal, redirect: 'manual',
    });
    if (![301,302,303,307,308].includes(reply.status)) return reply;
    await reply.body?.cancel();
    url = bridgeMediaUrl(new URL(reply.headers.get('location'), url));
  }
  throw new Error('Media redirect limit reached');
}

async function relay(request, response, variant, refreshVariant) {
  const type = quarkFormats.get(variant.format) || 'video/mp4';
  if (request.method === 'HEAD' && !request.headers.range) {
    response.writeHead(200, {
      'Content-Type': type, 'Content-Length': String(variant.size),
      'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store'
    }).end();
    return;
  }
  const range = request.headers.range || 'bytes=0-';
  if (!/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) {
    response.writeHead(416, {'Content-Range':'bytes */'+variant.size}).end();
    return;
  }
  let active;
  response.once('close', () => active?.abort());
  for (let attempt = 0; attempt < 2; attempt++) {
    active = new AbortController();
    const timer = setTimeout(() => active.abort(), 11500);
    let upstream;
    try {
      if (response.destroyed) return;
      upstream = await openMedia(bridgeMediaUrl(variant.url), range, active.signal);
    } catch (error) {
      if (response.destroyed) return;
      if (attempt > 0) throw error;
      continue;
    } finally {
      clearTimeout(timer);
    }
    if ([401,403].includes(upstream.status) && attempt === 0) {
      await upstream.body?.cancel();
      variant = await refreshVariant(variant);
      if (!variant) throw new Error('The playback grant could not be refreshed');
      continue;
    }
    if (![200,206,416].includes(upstream.status) && attempt === 0) {
      await upstream.body?.cancel();
      continue;
    }
    if (![200,206,416].includes(upstream.status)) {
      await upstream.body?.cancel();
      console.log('Media upstream error', upstream.status);
      throw new Error('Upstream media unavailable');
    }
    const contentRange = upstream.headers.get('content-range') || '';
    const total = /^bytes \d+-\d+\/(\d+)$/i.exec(contentRange)?.[1];
    if (variant.original && request.headers.range && upstream.ok &&
        (upstream.status !== 206 || Number(total) !== variant.size)) {
      await upstream.body?.cancel();
      throw new Error('Upstream did not return the expected original media range');
    }
    const headers = {
      'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff'
    };
    for (const name of ['content-range','content-length']) {
      const value = upstream.headers.get(name);
      if (value) headers[name] = value;
    }
    console.log('Media', range, upstream.status, contentRange);
    response.writeHead(upstream.status, headers);
    if (request.method === 'HEAD' || !upstream.body) {
      await upstream.body?.cancel();
      response.end();
      return;
    }
    await pipeline(Readable.fromWeb(upstream.body), response);
    return;
  }
}

function json(response, data) {
  response.writeHead(200, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify(data));
}
const item = {
  vod_id:8, vod_name:'人生切割术 第二季', vod_remarks:'花卷试播 · 第08集',
  vod_year:'2025', type_id:1, type_name:'连续剧',
};
export function startFlowerBridge(resolveVariant, library, port = 8768) {
  const host = '127.0.0.1:' + port;
  const origin = 'http://' + host;
  const server = createServer(async (request, response) => {
    if (request.headers.host !== host) {
      response.writeHead(403).end();
      return;
    }
    try {
      const url = new URL(request.url, origin);
      const path = url.pathname;
      if (path === '/flower-prepare' && request.method === 'POST' && library) {
        if (request.headers.origin || request.headers['sec-fetch-site'] ||
            request.headers['content-type'] !== 'application/json') {
          response.writeHead(403).end();
          return;
        }
        try {
          let body = '';
          for await (const chunk of request) {
            body += chunk;
            if (body.length > 1024) throw new Error('请求内容过长。');
          }
          const { key, quality } = JSON.parse(body);
          json(response, await library.prepare(key, quality));
        } catch (error) {
          response.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
            .end(JSON.stringify({ message: /[\u3400-\u9fff]/.test(error.message) ? error.message : '花卷暂时未能准备播放。' }));
        }
        return;
      }
      if (!['GET','HEAD'].includes(request.method)) {
        response.writeHead(405).end();
        return;
      }
      const fetchSite = request.headers['sec-fetch-site'];
      const selected = selectedMedia.exec(path);
      if ((selected || mediaPaths.has(path) || path.startsWith('/catalog/flower')) && fetchSite && !['same-origin','none'].includes(fetchSite)) {
        response.writeHead(403).end();
        return;
      }
      if (selected || mediaPaths.has(path)) {
        const key = selected?.[1];
        const quality = selected?.[2] ?? mediaPaths.get(path).id;
        const format = selected?.[3] || 'mp4';
        const found = await resolveVariant(quality, false, key);
        const variant = found?.format === format ? found : null;
        if (!variant) {
          response.writeHead(503, {'Cache-Control':'no-store'}).end();
          return;
        }
        await relay(request, response, variant, async () => {
          const refreshed = await resolveVariant(quality, true, key);
          return refreshed?.format === format && refreshed.size === variant.size ? refreshed : null;
        });
        return;
      }
      if (path === '/catalog/flower' && library) {
        json(response, await library.catalog(url.searchParams));
        return;
      }
      if (path === '/sources.json') {
        json(response,{sites:[{name:'花卷试播', api:sourcePath, type:1}]});
        return;
      }
      if (path === sourcePath) {
        const entries = await Promise.all([...mediaPaths].map(async ([path, quality]) =>
          await resolveVariant(quality.id) ? [path, quality] : null));
        const available = entries.filter(Boolean);
        const playableItem = {
          ...item,
          vod_play_from: available.map(([, quality]) => quality.name).join('$$$'),
          vod_play_url: available.map(([path]) => '第08集$' + origin + path).join('$$$'),
        };
        json(response,{list:[playableItem],class:[{type_id:1,type_name:'连续剧'}],pagecount:1});
        return;
      }
      if (assetPaths.has(path)) {
        const upstream = await fetch('http://127.0.0.1:8765'+path,{redirect:'error',signal:AbortSignal.timeout(7000)});
        response.writeHead(upstream.status, {'Content-Type':upstream.headers.get('content-type')||'application/octet-stream','Cache-Control':'no-cache'});
        if (request.method === 'HEAD' || !upstream.body) response.end();
        else await pipeline(Readable.fromWeb(upstream.body),response);
        return;
      }
      response.writeHead(404).end();
    } catch (error) {
      if (!response.destroyed && !response.headersSent) {
        console.log('Preview failure', error.name);
        response.writeHead(502, {'Cache-Control':'no-store'}).end();
      } else if (!response.destroyed) response.destroy();
    }
  });
  return server.listen(port, '127.0.0.1', () => {
    console.log('Local Flower media service ready');
  });
}

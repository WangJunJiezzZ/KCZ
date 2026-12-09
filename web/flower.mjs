import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { prepareVisitorFlower, serveVisitorMedia, startVisitorQr, visitorCatalog, visitorQrStatus } from './flower-visitor.mjs';
import { isBridgeMediaPath } from './quark-flower-bridge.mjs';
import { quarkFormats } from './quark-streams.mjs';

const visitorMode = process.env.KCZ_FLOWER_MODE === 'visitor';
const bridgePort = Number(process.env.KCZ_FLOWER_BRIDGE_PORT);
const bridgeOrigin = !visitorMode && Number.isInteger(bridgePort) && bridgePort > 0 && bridgePort < 65536
  ? 'http://127.0.0.1:' + bridgePort
  : '';
const bridgeMediaTypes = new Set(quarkFormats.values());
const selectionRoute = /^\/flower-media\/([a-f0-9]{32})\/(original|4k|super)\.mp4$/;
const playerPrefix = '/media/huajuan';
const externalOrigins = new Set([
  process.env.KCZ_FLOWER_HTTPS_ORIGIN,
  ...(process.env.KCZ_FLOWER_HTTPS_ORIGINS || '').split(/\s+/),
].filter(Boolean));
const bridgeTokenFile = bridgeOrigin && process.env.KCZ_FLOWER_BRIDGE_TOKEN_FILE;
const bridgeToken = bridgeTokenFile ? readFileSync(bridgeTokenFile, 'utf8').trim() : '';
if (bridgeTokenFile && !/^[a-zA-Z0-9_-]{43}$/.test(bridgeToken)) {
  throw new Error('The Flower bridge token is invalid');
}
const bridgeHeaders = bridgeToken ? { Authorization: 'Bearer ' + bridgeToken } : {};

for (const origin of externalOrigins) {
  if (!/^https:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?$/.test(origin)) {
    throw new Error('Flower HTTPS origins must be complete HTTPS origins');
  }
}
if (visitorMode && !externalOrigins.size) throw new Error('Flower visitor mode requires an HTTPS origin');

export const flowerSource = visitorMode || bridgeOrigin ? {
  name: '花卷 4K', type: 1, api: './catalog/huajuan'
} : null;

function localPlaylist(value) {
  const origin = bridgeOrigin || 'http://127.0.0.1';
  return String(value ?? '').split('#').flatMap(part => {
    const [label, address] = part.split('$');
    if (!label || !address) return [];
    try {
      const media = new URL(address, origin);
      return media.origin === origin && (visitorMode ? selectionRoute.test(media.pathname) : isBridgeMediaPath(media.pathname))
        ? [label + '$' + playerPrefix + media.pathname]
        : [];
    } catch {
      return [];
    }
  }).join('#');
}

export async function flowerCatalog(query) {
  const result = visitorMode ? await visitorCatalog(query) : await bridgeCatalog(query);
  if (!Array.isArray(result.list)) throw new Error('Invalid Flower catalog');
  const matches = result.list.flatMap(item => {
    if (typeof item?.vod_name !== 'string') return [];
    const names = String(item.vod_play_from ?? '').split('$$$');
    const lines = String(item.vod_play_url ?? '').split('$$$').flatMap((line, index) => {
      const playlist = localPlaylist(line);
      return names[index] && playlist ? [{ name: names[index], playlist }] : [];
    });
    return [{
      vod_id: item.vod_id, vod_name: item.vod_name, vod_year: item.vod_year, vod_remarks: item.vod_remarks,
      type_id: item.type_id, type_name: item.type_name, vod_pic: item.vod_pic,
      vod_play_from: lines.map(line => line.name).join('$$$'),
      vod_play_url: lines.map(line => line.playlist).join('$$$')
    }];
  });
  return {
    list: matches, pagecount: result.pagecount,
    class: Array.isArray(result.class) ? result.class : []
  };
}

async function bridgeCatalog(query) {
  const legacy = query.get('ids') === '8';
  const upstream = await fetch(bridgeOrigin + (legacy ? '/catalog/flower-test' : '/catalog/flower?' + query), {
    headers: bridgeHeaders, signal: AbortSignal.timeout(69000), redirect: 'error'
  });
  if (!upstream.ok) throw new Error('Flower catalog unavailable');
  return upstream.json();
}

export const flowerActions = new Set(['/flower/prepare', '/flower/qr/start', '/flower/qr/status']);

export async function handleFlowerAction(incoming, response) {
  const reject = (status, message) => response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
  }).end(JSON.stringify({ message }));
  const origin = incoming.headers.origin;
  const authorizedOrigin = (!visitorMode && origin === 'http://' + incoming.headers.host) ||
    (externalOrigins.has(origin) && incoming.headers['x-forwarded-proto'] === 'https');
  if (!flowerSource || !authorizedOrigin ||
      incoming.headers['sec-fetch-site'] !== 'same-origin' || incoming.headers['content-type'] !== 'application/json') {
    return reject(403, '请从花卷选集弹窗开始播放。');
  }
  let body = '';
  for await (const chunk of incoming) {
    body += chunk;
    if (body.length > 1024) return reject(413, '请求内容过长。');
  }
  let selection;
  try { selection = JSON.parse(body); } catch { return reject(400, '选集参数无效。'); }
  if (incoming.url !== '/flower/prepare' && !visitorMode) return reject(404, '夸克扫码入口未启用。');
  if (incoming.url === '/flower/qr/status') return visitorQrStatus(incoming, response);
  const match = typeof selection?.path === 'string' && selection.path.startsWith(playerPrefix)
    ? selectionRoute.exec(selection.path.slice(playerPrefix.length)) : null;
  if (!match) return reject(400, '选集参数无效。');
  if (incoming.url === '/flower/qr/start') return startVisitorQr(incoming, response, match[1]);
  if (visitorMode) return prepareVisitorFlower(incoming, response, match[1], match[2]);
  const reply = await fetch(bridgeOrigin + '/flower-prepare', {
    method: 'POST', headers: { ...bridgeHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: match[1], quality: match[2] }),
    redirect: 'error', signal: AbortSignal.timeout(85000)
  });
  const result = await reply.json();
  if (!reply.ok) return reject(502, result.message || '夸克暂时未能准备播放。');
  const episodePath = '/flower-media/' + match[1] + '/';
  const validStream = stream => typeof stream?.path === 'string' &&
    stream.path.startsWith(episodePath) && isBridgeMediaPath(stream.path);
  const candidates = Array.isArray(result.streams) ? result.streams : [{ path: result.path }];
  const streams = candidates.filter(validStream).map(({ path, label, type, original }) => ({
    path: playerPrefix + path, label, type, original: original === true
  }));
  if (!streams.length) {
    return reject(502, '夸克返回了无效的播放路径。');
  }
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    .end(JSON.stringify({ path: streams[0].path, streams }));
}

export async function serveFlowerMedia(incoming, response, path) {
  const upstreamPath = path.slice(playerPrefix.length);
  if (visitorMode) return serveVisitorMedia(incoming, response, upstreamPath);
  if (!flowerSource || !isBridgeMediaPath(upstreamPath)) {
    response.writeHead(404).end();
    return;
  }

  const range = incoming.headers.range;
  if (range && !/^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(range)) {
    response.writeHead(416).end();
    return;
  }
  const controller = new AbortController();
  response.once('close', () => controller.abort());
  const timeout = setTimeout(() => controller.abort(), 17500);
  let media;
  try {
    media = await fetch(bridgeOrigin + upstreamPath, {
      method: incoming.method,
      headers: range ? { ...bridgeHeaders, Range: range } : bridgeHeaders,
      redirect: 'error', signal: controller.signal
    });
  } finally {
    clearTimeout(timeout);
  }
  if (media.status === 416) {
    await media.body?.cancel();
    const size = media.headers.get('content-range');
    response.writeHead(416, size ? { 'Content-Range': size } : {}).end();
    return;
  }
  const mediaType = media.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (![200, 206].includes(media.status) || !bridgeMediaTypes.has(mediaType)) {
    await media.body?.cancel();
    throw new Error('Flower media unavailable');
  }
  const headers = {
    'Content-Type': mediaType, 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff'
  };
  for (const key of ['content-range', 'content-length']) {
    const value = media.headers.get(key);
    if (value) headers[key] = value;
  }
  response.writeHead(media.status, headers);
  if (!media.body) response.end();
  else await pipeline(Readable.fromWeb(media.body), response);
}

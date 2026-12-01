import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const bridgePort = Number(process.env.KCZ_FLOWER_BRIDGE_PORT);
const bridgeOrigin = Number.isInteger(bridgePort) && bridgePort > 0 && bridgePort < 65536
  ? 'http://127.0.0.1:' + bridgePort
  : '';
const mediaRoute = /^\/(?:flower-(?:4k|super)\.mp4|flower-media\/[a-zA-Z0-9_-]+\/(?:4k|super)\.mp4)$/;
const playerPrefix = '/media/huajuan';

export const flowerSource = bridgeOrigin ? {
  name: '花卷 4K', type: 1, api: './catalog/huajuan'
} : null;

function localPlaylist(value) {
  return String(value ?? '').split('#').flatMap(part => {
    const [label, address] = part.split('$');
    if (!label || !address) return [];
    try {
      const media = new URL(address, bridgeOrigin);
      return media.origin === bridgeOrigin && mediaRoute.test(media.pathname)
        ? [label + '$' + playerPrefix + media.pathname]
        : [];
    } catch {
      return [];
    }
  }).join('#');
}

export async function flowerCatalog(query) {
  const legacy = query.get('ids') === '8';
  const upstream = await fetch(bridgeOrigin + (legacy ? '/catalog/flower-test' : '/catalog/flower?' + query), {
    signal: AbortSignal.timeout(69000), redirect: 'error'
  });
  if (!upstream.ok) throw new Error('Flower catalog unavailable');
  const result = await upstream.json();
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

export async function prepareFlowerSelection(incoming, response) {
  const reject = (status, message) => response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
  }).end(JSON.stringify({ message }));
  if (!flowerSource || incoming.headers.origin !== 'http://' + incoming.headers.host ||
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
  const match = /^\/media\/huajuan\/flower-media\/([a-f0-9]{32})\/(4k|super)\.mp4$/.exec(selection?.path || '');
  if (!match) return reject(400, '选集参数无效。');
  const reply = await fetch(bridgeOrigin + '/flower-prepare', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: match[1], quality: match[2] }),
    redirect: 'error', signal: AbortSignal.timeout(85000)
  });
  const result = await reply.json();
  if (!reply.ok) return reject(502, result.message || '夸克暂时未能准备播放。');
  if (!mediaRoute.test(result.path) || !result.path.startsWith('/flower-media/' + match[1] + '/')) {
    return reject(502, '夸克返回了无效的播放路径。');
  }
  response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    .end(JSON.stringify({ path: playerPrefix + result.path }));
}

export async function serveFlowerMedia(incoming, response, path) {
  const upstreamPath = path.slice(playerPrefix.length);
  if (!flowerSource || !mediaRoute.test(upstreamPath)) {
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
      headers: range ? { Range: range } : {},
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
  if (![200, 206].includes(media.status) || !/^video\/mp4\b/i.test(media.headers.get('content-type') || '')) {
    await media.body?.cancel();
    throw new Error('Flower media unavailable');
  }
  const headers = { 'Content-Type': 'video/mp4', 'Cache-Control': 'private, no-store', 'Accept-Ranges': 'bytes' };
  for (const key of ['content-range', 'content-length']) {
    const value = media.headers.get(key);
    if (value) headers[key] = value;
  }
  response.writeHead(media.status, headers);
  if (!media.body) response.end();
  else await pipeline(Readable.fromWeb(media.body), response);
}

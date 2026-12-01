import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import QRCode from 'qrcode';
import { createFlowerLibrary } from './flower-library.mjs';
import {
  ensureQuarkFolder, findQuarkEpisode, getQuarkMedia, issueQuarkQr, pollQuarkQr,
  readPublicQuarkShare, saveQuarkEpisode, trustedQuarkMedia
} from './quark-web-client.mjs';

const cookieName = '__Host-kcz-quark';
const library = createFlowerLibrary({ shareReader: readPublicQuarkShare });
const sessions = new Map();
const prefix = '/media/huajuan';
const qrLifetime = 120000;
const loginLifetime = 4 * 60 * 60 * 1000;
const expiryTimer = setInterval(removeExpiredSessions, 60000);
expiryTimer.unref();

function removeExpiredSessions() {
  for (const [id, session] of sessions) {
    if (session.expires <= Date.now()) sessions.delete(id);
  }
}

function getSession(request) {
  const id = request.headers.cookie?.split(';').map(value => value.trim())
    .find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  const session = sessions.get(id);
  return session && session.expires > Date.now() ? session : null;
}

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' })
    .end(JSON.stringify(data));
}

export const visitorCatalog = library.catalog;

export async function startVisitorQr(request, response, selection) {
  if (!library.selection(selection)) return json(response, 400, { message: '选集已过期，请重新打开影片。' });
  const current = getSession(request);
  if (current?.ready) return json(response, 200, { status: 'ready' });
  if (current?.qr) return json(response, 200, { status: 'waiting', image: current.image });
  removeExpiredSessions();
  if (sessions.size >= 128) return json(response, 503, { message: '扫码请求较多，请稍后重试。' });
  const id = randomBytes(32).toString('base64url');
  const session = { expires: Date.now() + qrLifetime, qr: null, ready: false };
  sessions.set(id, session);
  try {
    session.qr = await issueQuarkQr();
    session.image = await QRCode.toDataURL(session.qr.scan, { width: 240, margin: 2 });
  } catch (error) {
    sessions.delete(id);
    throw error;
  }
  response.setHeader('Set-Cookie', cookieName + '=' + id + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=14400');
  return json(response, 200, { status: 'waiting', image: session.image });
}

export async function visitorQrStatus(request, response) {
  const session = getSession(request);
  if (!session) return json(response, 200, { status: 'expired' });
  if (session.ready) return json(response, 200, { status: 'ready' });
  if (session.polling || session.nextPoll > Date.now()) {
    return json(response, 200, { status: session.status || 'waiting' });
  }
  session.nextPoll = Date.now() + 1800;
  session.polling = true;
  try {
    const status = await pollQuarkQr(session.qr);
    session.status = status;
    if (status === 'expired') session.expires = 0;
    if (status === 'ready') {
      session.ready = true;
      session.jar = session.qr.jar;
      session.qr = session.image = null;
      session.expires = Date.now() + loginLifetime;
      session.media = new Map();
      session.pending = new Map();
      session.lastSave = new Map();
    }
    return json(response, 200, { status });
  } finally {
    session.polling = false;
  }
}

async function locateEpisode(session, file) {
  if (!session.folder) {
    session.folder = ensureQuarkFolder(session.jar).catch(error => {
      session.folder = null;
      throw error;
    });
  }
  const target = await session.folder;
  const prior = await findQuarkEpisode(session.jar, target, file) || await findQuarkEpisode(session.jar, '0', file);
  if (prior) return prior;
  const identity = file.name + '\0' + file.size;
  if ((session.lastSave.get(identity) || 0) > Date.now()) throw new Error('夸克正在处理转存，请稍后重试。');
  session.lastSave.set(identity, Date.now() + 120000);
  await saveQuarkEpisode(session.jar, target, file);
  for (let attempt = 0; attempt < 7; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 1250));
    const found = await findQuarkEpisode(session.jar, target, file);
    if (found) {
      session.lastSave.delete(identity);
      return found;
    }
  }
  throw new Error('夸克尚未确认转存，请稍后重试。');
}

export async function prepareVisitorFlower(request, response, key, quality) {
  const file = library.selection(key);
  if (!file) return json(response, 400, { message: '选集已过期，请重新打开影片。' });
  const session = getSession(request);
  if (!session?.ready) return json(response, 401, { code: 'quark_login', message: '请用夸克 App 扫码登录。' });
  const identity = file.name + '\0' + file.size;
  let pending = session.pending.get(identity);
  if (!pending) {
    pending = locateEpisode(session, file).finally(() => session.pending.delete(identity));
    session.pending.set(identity, pending);
  }
  try {
    const { streams, pending: transcoding } = await getQuarkMedia(session.jar, await pending, file, quality,
      url => probeMediaSize(session.jar, url));
    if (!streams.length) {
      return json(response, 502, { message: transcoding
        ? '夸克正在处理转码，请稍后重试。' : '文件已在网盘，夸克暂未提供可用的原画或转码线路。' });
    }
    const grantId = randomBytes(16).toString('hex');
    if (session.media.size >= 30) session.media.delete(session.media.keys().next().value);
    session.media.set(grantId, {
      expires: Date.now() + 20 * 60 * 1000,
      streams: streams.map(stream => ({ ...stream, assets: new Map() }))
    });
    const choices = streams.map(({ format, type, label, original }, index) => ({
      path: prefix + '/flower-media/' + grantId + '/' + index + '.' + format, type, label, original
    }));
    return json(response, 200, { path: choices[0].path, streams: choices });
  } catch (error) {
    return json(response, 502, { message: /[\u3400-\u9fff]/.test(error.message) ? error.message : '夸克暂时未能准备播放。' });
  }
}

function rewriteManifest(text, url, grant, base) {
  function localRoute(value) {
    const target = trustedQuarkMedia(new URL(value, url));
    if (!target) throw new Error('Unknown HLS origin');
    const id = createHash('sha256').update(target.href).digest('hex').slice(0, 24);
    if (grant.assets.size >= 10000 && !grant.assets.has(id)) throw new Error('HLS manifest too large');
    grant.assets.set(id, target);
    return base + '/asset/' + id;
  }
  return text.split(/\r?\n/).map(line => {
    if (!line.trim()) return line;
    if (!line.startsWith('#')) return localRoute(line.trim());
    return line.replace(/\bURI="([^"]+)"/g, (_, value) => 'URI="' + localRoute(value) + '"');
  }).join('\n');
}

async function openMedia(jar, url, request, signal) {
  for (let redirects = 0; redirects < 3; redirects++) {
    const headers = { 'Accept-Encoding': 'identity' };
    const raw = await jar.getCookieString(url.href);
    if (raw) headers.Cookie = raw;
    const range = request.headers.range;
    if (range) headers.Range = range;
    const result = await fetch(url, { method: request.method, headers, signal, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(result.status)) return { result, url };
    await result.body?.cancel();
    const location = result.headers.get('location');
    url = location && trustedQuarkMedia(new URL(location, url));
    if (!url) throw new Error('Invalid Quark media redirect');
  }
  throw new Error('Quark media redirect limit');
}

async function probeMediaSize(jar, url) {
  try {
    const request = { method: 'GET', headers: { range: 'bytes=0-0' } };
    const { result } = await openMedia(jar, url, request, AbortSignal.timeout(2500));
    const total = /^bytes 0-0\/(\d+)$/.exec(result.headers.get('content-range') || '')?.[1];
    await result.body?.cancel();
    return result.status === 206 ? Number(total) : 0;
  } catch {
    return 0;
  }
}

export async function serveVisitorMedia(request, response, path) {
  const match = /^\/flower-media\/([a-f0-9]{32})\/(\d)(?:\.([a-z\d]{2,5})|\/asset\/([a-f0-9]{24}))$/.exec(path);
  const session = getSession(request);
  if (!session?.ready) return response.writeHead(401).end();
  const group = match && session.media.get(match[1]);
  if (!group || group.expires <= Date.now()) return response.writeHead(404).end();
  const grant = group.streams[Number(match[2])];
  const target = match[4] ? grant?.assets.get(match[4]) : match[3] === grant?.format ? grant.url : null;
  if (!target) return response.writeHead(404).end();
  const range = request.headers.range;
  if (range && !/^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(range)) return response.writeHead(416).end();
  const controller = new AbortController();
  response.once('close', () => controller.abort());
  const timer = setTimeout(() => controller.abort(), 17000);
  try {
    const { result, url } = await openMedia(session.jar, target, request, controller.signal);
    const type = result.headers.get('content-type') || '';
    const headers = {
      'Content-Type': (!match[4] && (!type || type === 'application/octet-stream'))
        ? grant.mime : type || 'application/octet-stream', 'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff'
    };
    if (result.ok && (match[3] === 'm3u8' || /mpegurl/i.test(type) || /\.m3u8$/i.test(url.pathname))) {
      headers['Content-Type'] = 'application/vnd.apple.mpegurl';
      if (request.method === 'HEAD') return response.writeHead(200, headers).end();
      const manifest = await result.text();
      if (manifest.length > 2000000 || !manifest.trimStart().startsWith('#EXTM3U')) throw new Error('Invalid Quark HLS playlist');
      if (/\bKEYFORMAT="(?!identity")/i.test(manifest)) throw new Error('Unsupported protected format');
      const playlist = rewriteManifest(manifest, url, grant, prefix + '/flower-media/' + match[1] + '/' + match[2]);
      response.writeHead(200, headers).end(playlist);
      return;
    }
    clearTimeout(timer);
    if ((grant.original && range && result.status === 200) || ![200, 206, 416].includes(result.status) || (result.ok && type &&
        !/^(?:video\/|audio\/|application\/(?:octet-stream|mp4)\b|text\/vtt\b)/i.test(type))) {
      await result.body?.cancel();
      throw new Error('Quark media unavailable');
    }
    for (const header of ['content-length', 'content-range', 'accept-ranges']) {
      const value = result.headers.get(header);
      if (value) headers[header] = value;
    }
    response.writeHead(result.status, headers);
    if (result.body) await pipeline(Readable.fromWeb(result.body), response);
    else response.end();
  } finally {
    clearTimeout(timer);
  }
}

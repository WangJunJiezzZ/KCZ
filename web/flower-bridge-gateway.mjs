import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const token = (await readFile(process.env.KCZ_FLOWER_BRIDGE_TOKEN_FILE, 'utf8')).trim();
if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) throw new Error('The Flower bridge token is invalid');
const auth = Buffer.from('Bearer ' + token);
const upstream = 'http://127.0.0.1:8768';
const mediaPath = /^\/(?:flower-(?:4k|super)\.mp4|flower-media\/[a-f0-9]{32}\/(?:4k|super)\.mp4)$/;

const server = createServer(async (request, response) => {
  if (request.headers.host !== '127.0.0.1:8768') {
    response.writeHead(403).end();
    return;
  }
  const supplied = Buffer.from(request.headers.authorization || '');
  if (supplied.length !== auth.length || !timingSafeEqual(auth, supplied)) {
    response.writeHead(401).end();
    return;
  }
  const address = new URL(request.url, upstream);
  const prepare = request.method === 'POST' && address.pathname === '/flower-prepare';
  const media = ['GET', 'HEAD'].includes(request.method) && mediaPath.test(address.pathname);
  const catalog = request.method === 'GET' && ['/catalog/flower', '/catalog/flower-test'].includes(address.pathname);
  if (address.origin !== upstream || (!prepare && !media && !catalog)) {
    response.writeHead(404).end();
    return;
  }
  const controller = new AbortController();
  response.once('close', () => controller.abort());
  const timeout = setTimeout(() => controller.abort(), prepare ? 82000 : catalog ? 67000 : 16500);
  try {
    const headers = {};
    let body;
    if (prepare) {
      if (request.headers['content-type'] !== 'application/json') {
        response.writeHead(415).end();
        return;
      }
      body = '';
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 1024) {
          response.writeHead(413).end();
          return;
        }
      }
      headers['Content-Type'] = 'application/json';
    } else if (media && request.headers.range) {
      if (!/^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(request.headers.range)) {
        response.writeHead(416).end();
        return;
      }
      headers.Range = request.headers.range;
    }
    const result = await fetch(address, {
      method: request.method, headers, body, signal: controller.signal, redirect: 'error'
    });
    clearTimeout(timeout);
    const returned = { 'Cache-Control': 'private, no-store' };
    for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      const value = result.headers.get(header);
      if (value) returned[header] = value;
    }
    response.writeHead(result.status, returned);
    if (result.body) await pipeline(Readable.fromWeb(result.body), response);
    else response.end();
  } catch {
    if (!response.headersSent && !response.destroyed) {
      response.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' })
        .end(JSON.stringify({ message: '本机花卷服务暂时不可用。' }));
    } else if (!response.destroyed) response.destroy();
  } finally {
    clearTimeout(timeout);
  }
});

server.listen(18768, '127.0.0.1', () => console.log('Authorized local Flower bridge gateway ready'));

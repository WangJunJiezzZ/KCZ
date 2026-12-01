import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { getCatalog } from './catalog.mjs';
import { flowerActions, flowerCatalog, flowerSource, handleFlowerAction, serveFlowerMedia } from './flower.mjs';

const port = Number(process.env.KCZ_WEB_PORT || 8765);
const root = fileURLToPath(new URL('./dist', import.meta.url));
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8'
};

function error(response, status, message) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  response.writeHead(status, { 'Content-Type': mime['.json'], 'Cache-Control': 'no-store' });
  response.end(JSON.stringify({ message }));
}

async function serveCatalog(response, key, params) {
  try {
    const data = flowerSource && key === 'huajuan' ? await flowerCatalog(params) : await getCatalog(key, params);
    if (!data) return error(response, 404, '这个片源未启用。');
    response.writeHead(200, { 'Content-Type': mime['.json'], 'Cache-Control': 'no-cache' });
    response.end(JSON.stringify(data));
  } catch {
    error(response, 502, '这个片源暂时无法加载。可以重试，或切换到另一条线路。');
  }
}

const server = createServer(async (incoming, response) => {
  const host = incoming.headers.host;
  if (host !== '127.0.0.1:' + port && host !== 'localhost:' + port) {
    error(response, 403, '此网页服务仅供本机访问。');
    return;
  }
  if (incoming.method === 'POST' && flowerActions.has(incoming.url)) {
    await handleFlowerAction(incoming, response).catch(() => {
      const message = incoming.url === '/flower/prepare' ? '花卷暂时未能准备播放。' : '夸克扫码暂时不可用，请重试。';
      if (!response.destroyed) error(response, 502, message);
    });
    return;
  }
  if (!['GET', 'HEAD'].includes(incoming.method)) {
    error(response, 405, '请求方式不受支持。');
    return;
  }
  try {
    const url = new URL(incoming.url, 'http://' + host);
    const site = incoming.headers['sec-fetch-site'];
    if (url.pathname.startsWith('/media/huajuan/')) {
      if (site && site !== 'same-origin' && site !== 'none') {
        error(response, 403, '播放地址仅供当前网页使用。');
        return;
      }
      await serveFlowerMedia(incoming, response, url.pathname).catch(() => {
        if (!response.destroyed) error(response, 502, '花卷播放线路暂时不可用。');
      });
      return;
    }
    if (flowerSource && url.pathname === '/sources.json') {
      const data = JSON.parse(await readFile(resolve(root, 'sources.json'), 'utf8'));
      data.sites.push(flowerSource);
      response.writeHead(200, { 'Content-Type': mime['.json'], 'Cache-Control': 'no-store' });
      response.end(incoming.method === 'HEAD' ? undefined : JSON.stringify(data));
      return;
    }
    if (url.pathname.startsWith('/catalog/') && incoming.method === 'GET') {
      if (site && site !== 'same-origin' && site !== 'none') {
        error(response, 403, '片库接口仅供当前网页使用。');
      } else {
        await serveCatalog(response, url.pathname.slice('/catalog/'.length), url.searchParams);
      }
      return;
    }
    const file = resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(root + sep)) throw new Error('Invalid path');
    const info = await stat(file);
    if (!info.isFile()) throw new Error('Not a file');
    response.writeHead(200, {
      'Content-Type': mime[extname(file)] || 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    if (incoming.method === 'HEAD') response.end();
    else pipeline(createReadStream(file), response, () => {});
  } catch {
    error(response, 404, '没有找到这个页面。');
  }
});

server.listen(port, '127.0.0.1', () => {
  process.stdout.write('看锤子网页端 http://127.0.0.1:' + port + '/\n');
});

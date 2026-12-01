import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFlowerLibrary } from './flower-library.mjs';

if (!process.env.KCZ_QUARK_STATE_DIR) throw new Error('Set KCZ_QUARK_STATE_DIR to the existing local OpenList integration');
const state = resolve(process.env.KCZ_QUARK_STATE_DIR);
const read = file => readFile(join(state, file), 'utf8');
const importLocal = file => import(pathToFileURL(join(state, file)).href);
const fetchUpstream = fetch.bind(globalThis);
const localOpenList = 'http://127.0.0.1:8766';
const localAuthBridge = 'http://127.0.0.1:8767';
const [sample, meta, driver, adminToken, storageId] = await Promise.all([
  read('scratch/selected-flower-test.json').then(JSON.parse),
  read('scratch/quark-driver-meta.go'),
  read('scratch/quark-driver-util.go'),
  read('local-api-token').then(value => value.trim()),
  read('storage-id').then(value => value.trim())
]);
if (sample.episode !== 8 || !sample.filename || sample.size <= 0 || !/^\d+$/.test(storageId)) {
  throw new Error('Unexpected approved playback entry');
}

async function openList(path, method = 'GET') {
  const response = await fetchUpstream(localOpenList + path, {
    method, headers: { Authorization: adminToken }, redirect: 'error',
    signal: AbortSignal.timeout(6500)
  });
  if (!response.ok) throw new Error('OpenList request failed');
  return response.json();
}

const { data: storage } = await openList('/api/admin/storage/get?id=' + storageId);
if (storage?.mount_path !== '/quark-test' || storage?.driver !== 'QuarkTV') throw new Error('Unexpected local mount');
const { device_id: deviceId, root_folder_id: rootId } = JSON.parse(storage.addition);
if (!deviceId || rootId !== '0') throw new Error('Unexpected local mount identity');
const config = Object.fromEntries([...meta.slice(meta.indexOf('conf: Conf{')).split('codeApi:')[0]
  .matchAll(/(\w+):\s+"([^"]+)"/g)].map(([, name, value]) => [name, value]));
const userAgent = driver.match(/UserAgent\s*=\s*"([^"]+)"/)?.[1];
const fileEndpoint = 'https://open-api-drive.quark.cn/file';
if (config.api !== new URL(fileEndpoint).origin || !config.signKey || !config.clientID || !userAgent) {
  throw new Error('Unexpected QuarkTV driver profile');
}

let session;
let sessionExpires = 0;
let authorizedLoad;
let pendingRefresh;
const saved = new Map();
const variantCache = new Map();

function makeClient(accessToken, request) {
  const fields = ['app_ver', 'device_id', 'device_brand', 'platform', 'device_name', 'device_model',
    'build_device', 'build_product', 'device_gpu', 'activity_rect', 'channel'];
  const device = Object.fromEntries(fields.map(key => [key, String(request[key] || '')]));

  return async function fileApi(params) {
    const timestamp = String(Date.now());
    const endpoint = new URL(fileEndpoint);
    endpoint.search = new URLSearchParams({
      ...device,
      req_id: createHash('md5').update(deviceId + timestamp).digest('hex'),
      access_token: accessToken,
      ...params
    });
    const response = await fetchUpstream(endpoint, {
      redirect: 'error', signal: AbortSignal.timeout(7500),
      headers: {
        Accept: 'application/json',
        'User-Agent': userAgent,
        'x-pan-tm': timestamp,
        'x-pan-token': createHash('sha256').update(['GET', '/file', timestamp, config.signKey].join('&')).digest('hex'),
        'x-pan-client-id': config.clientID
      }
    });
    const result = await response.json();
    if (!response.ok || !result.data) {
      if ([401, 403].includes(response.status) || [10001, 11001].includes(Number(result.errno))) sessionExpires = 0;
      throw new Error(params.method === 'list' ? '夸克网盘目录暂时无法读取。' : '夸克暂时没有返回可用的转码信息。');
    }
    return result.data;
  };
}

async function readQuark(params) {
  const api = await getClient();
  try {
    return await api(params);
  } catch {
    return (await getClient())(params);
  }
}

async function lookup(parent, match) {
  for (let page = 0; ; page++) {
    const directory = await readQuark({
      method: 'list', parent_fid: parent, order_by: '3', desc: '1',
      category: '', source: '', ex_source: '', list_all: '0', page_size: '100', page_index: String(page)
    });
    const files = Array.isArray(directory.files) ? directory.files : [];
    const matches = files.filter(item => match(item) && /^[a-zA-Z0-9_-]{1,128}$/.test(item.fid || ''));
    if (matches.length > 1) throw new Error('找到多个同名同大小文件，无法确认播放对象。');
    if (matches.length) return matches[0].fid;
    if (files.length < 100 || (page + 1) * 100 >= Number(directory.total_count)) return null;
  }
}

async function loadVariants(fid) {
  const playback = await readQuark({
    method: 'streaming', group_by: 'source', fid, resolution: 'low,normal,high,super,2k,4k',
    support: 'dolby_vision'
  });
  const approved = new Map();
  for (const info of playback.video_info || []) {
    if (!['4k', 'super', 'high'].includes(info.resolution) || info.format !== 'mp4' ||
        info.trans_status !== 'success' || info.accessable !== 1 || info.size <= 0 || !info.url) continue;
    const url = new URL(info.url);
    if (url.protocol === 'https:' && url.hostname.endsWith('.drive.quark.cn') && !url.username && !url.password) {
      approved.set(info.resolution, { url: url.href, size: info.size });
    }
  }
  if (!approved.has('super') && approved.has('high')) approved.set('super', approved.get('high'));
  return approved;
}

globalThis.fetch = async (url, init) => {
  const result = await fetchUpstream(url, init);
  if (url !== 'https://api.extscreen.com/quarkdrive/token' || init?.method !== 'POST' || !result.ok) return result;
  const payload = JSON.parse(Buffer.from(init.body));
  if (payload.refresh_token && payload.device_id === deviceId) {
    authorizedLoad = result.clone().json().then(reply => {
      if (!reply.data?.access_token) throw new Error('Quark refresh supplied no access grant');
      session = makeClient(reply.data.access_token, payload);
      sessionExpires = Date.now() + 20 * 60 * 1000;
    }).then(() => true, () => false);
  }
  return result;
};

async function refreshPlayback() {
  authorizedLoad = undefined;
  await fetchUpstream(localAuthBridge + '/warm', {
    redirect: 'error', signal: AbortSignal.timeout(6500)
  }).then(result => result.body?.cancel(), () => {});
  const current = await openList('/api/admin/storage/get?id=' + storageId);
  if (current.data?.mount_path !== '/quark-test' || current.data?.driver !== 'QuarkTV') {
    throw new Error('The dedicated OpenList mount is unavailable');
  }
  if (!current.data.disabled) {
    const disabled = await openList('/api/admin/storage/disable?id=' + storageId, 'POST');
    if (disabled.code !== 200) throw new Error('Could not refresh the dedicated OpenList mount');
  }
  // OpenList can time out during its account check after exchanging a valid playback grant.
  await openList('/api/admin/storage/enable?id=' + storageId, 'POST').catch(() => null);
  if (!await authorizedLoad) throw new Error('Quark playback authorization could not be refreshed');
}

async function getClient() {
  if (sessionExpires <= Date.now()) {
    if (!pendingRefresh) {
      pendingRefresh = refreshPlayback().finally(() => { pendingRefresh = undefined; });
    }
    await pendingRefresh;
  }
  return session;
}

function currentVariants(fid, stale) {
  const current = variantCache.get(fid);
  if (current && current.until > Date.now() && !stale) return current.value;
  const entry = { until: Date.now() + 15 * 60 * 1000, value: loadVariants(fid) };
  if (variantCache.size >= 192) variantCache.delete(variantCache.keys().next().value);
  variantCache.set(fid, entry);
  entry.value.then(result => {
    if (!result.size && variantCache.get(fid) === entry) variantCache.delete(fid);
  }, () => {
    if (variantCache.get(fid) === entry) variantCache.delete(fid);
  });
  return entry.value;
}

let legacyFile;
const findFile = (parent, file) => {
  if (parent === rootId && file.name === sample.filename && file.size === sample.size && legacyFile) return legacyFile;
  return lookup(parent, item => item.filename === file.name && Number(item.size) === file.size);
};
async function resolveVariant(quality, stale, key) {
  if (!key && !legacyFile) legacyFile = await findFile(rootId, { name: sample.filename, size: sample.size });
  const fid = key ? saved.get(key) : legacyFile;
  return fid ? (await currentVariants(fid, stale)).get(quality) : null;
}

const library = createFlowerLibrary({
  cliPath: process.env.KCZ_QUARK_CLI,
  cwd: join(state, 'scratch'),
  existingSample: sample,
  findTarget: name => lookup(rootId, item => item.filename === name && Number(item.isdir) === 1),
  findFile,
  async resolveCloud(key, fid, requested) {
    const variants = await currentVariants(fid);
    const quality = [requested, 'super', '4k'].find(option => variants.has(option));
    if (!quality) throw new Error('文件已转存，夸克转码还未就绪，请稍后再播放。');
    if (saved.size >= 2500) saved.delete(saved.keys().next().value);
    saved.set(key, fid);
    return quality;
  }
});

const { startFlowerPreview } = await importLocal('flower-variant-preview.mjs');
await importLocal('loopback.mjs');
startFlowerPreview(resolveVariant, library);
void resolveVariant('4k').catch(() => console.log('Flower playback will retry authorization on demand'));

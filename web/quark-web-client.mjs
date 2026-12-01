import { randomUUID } from 'node:crypto';
import { CookieJar } from 'tough-cookie';
import { orderQuarkStreams, quarkFormats, quarkQualityLabels, quarkStreamDetails } from './quark-streams.mjs';

const authOrigin = 'https://uop.quark.cn';
const driveOrigin = 'https://drive-pc.quark.cn';
const shareOrigin = 'https://drive.quark.cn';
const clientId = '532';
const folderName = 'Wexfnw';
const fidPattern = /^[a-zA-Z0-9_-]{1,128}$/;

function endpoint(origin, path, query) {
  const url = new URL(path, origin);
  for (const [key, value] of Object.entries(query || {})) url.searchParams.set(key, value);
  return url;
}

async function provider(url, { jar, body, signal } = {}) {
  const headers = { Accept: 'application/json' };
  const cookies = jar && await jar.getCookieString(url.href);
  if (cookies) headers.Cookie = cookies;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers, body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8500)]) : AbortSignal.timeout(8500)
  });
  if (jar) {
    for (const value of response.headers.getSetCookie()) await jar.setCookie(value, url.href, { ignoreError: true });
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('夸克请求暂时失败，请稍后重试。');
  }
  return response.json();
}

export async function issueQuarkQr() {
  const jar = new CookieJar();
  const requestId = randomUUID().toUpperCase();
  const url = endpoint(authOrigin, '/cas/ajax/getTokenForQrcodeLogin', {
    client_id: clientId, v: '1.2', request_id: requestId
  });
  const result = await provider(url, { jar });
  const token = result.data?.members?.token;
  if (result.status !== 2000000 || typeof token !== 'string' || !token || token.length > 1000) {
    throw new Error('夸克暂时无法生成登录二维码。');
  }
  return {
    jar, requestId, token,
    scan: endpoint('https://su.quark.cn', '/4_eMHBJ', {
      token, client_id: clientId, ssb: 'weblogin', uc_param_str: '',
      uc_biz_str: 'S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0'
    }).href
  };
}

export async function pollQuarkQr({ jar, requestId, token }) {
  const url = endpoint(authOrigin, '/cas/ajax/getServiceTicketByQrcodeToken', {
    client_id: clientId, v: '1.2', request_id: requestId, token
  });
  const result = await provider(url, { jar });
  const members = result.data?.members;
  if (result.status === 2000000 && members?.service_ticket) {
    const account = await provider(endpoint('https://pan.quark.cn', '/account/info', {
      st: members.service_ticket, lw: 'scan'
    }), { jar });
    const signed = await jar.getCookies(driveOrigin);
    if (!account.data || !signed.some(cookie => cookie.key === '__pus' && cookie.value)) {
      throw new Error('夸克没有返回有效的登录会话，请重新扫码。');
    }
    return 'ready';
  }
  if ([50004002, 50004003, 50004004].includes(result.status)) return 'expired';
  return members && Object.keys(members).length ? 'scanned' : 'waiting';
}

async function drive(origin, path, { jar, query, body } = {}) {
  const url = endpoint(origin, '/1/clouddrive' + path, { pr: 'ucpro', fr: 'pc', ...query });
  const result = await provider(url, { jar, body });
  if (result.code !== undefined ? result.code !== 0 : result.status !== 200) {
    throw new Error('夸克未完成网盘请求，请稍后重试。');
  }
  return result;
}

function shareIdentity(link) {
  const url = new URL(link);
  const pwd_id = /^\/s\/([a-zA-Z0-9_-]+)$/.exec(url.pathname)?.[1];
  if (url.origin !== 'https://pan.quark.cn' || !pwd_id) throw new Error('夸克分享链接无效。');
  return { pwd_id, passcode: url.searchParams.get('pwd') || '' };
}

async function openShare(link, jar) {
  const share = shareIdentity(link);
  const result = await drive(shareOrigin, '/share/sharepage/token', {
    jar, body: { ...share, support_visit_limit_private_share: true }
  });
  if (!result.data?.stoken) throw new Error('分享已失效或提取码有误。');
  return { pwd_id: share.pwd_id, stoken: result.data.stoken };
}

function listShare(share, parent, page, size, jar) {
  return drive(shareOrigin, '/share/sharepage/detail', {
    jar, query: { ...share, pdir_fid: parent, _page: page, _size: size, force: 0, _fetch_total: 1, ver: 2 }
  });
}

export async function readPublicQuarkShare({ link, parent, page, size }) {
  const share = await openShare(link);
  const result = await listShare(share, parent, page, size);
  return {
    file_count: Number(result.metadata?._total) || undefined,
    files: (result.data?.list || []).map(row => ({
      fid: row.fid, filename: row.file_name, size: row.size, file_type: row.dir ? '0' : '1'
    }))
  };
}

async function listFind(jar, parent, match) {
  for (let page = 1; ; page++) {
    const result = await drive(driveOrigin, '/file/sort', {
      jar, query: { pdir_fid: parent, _page: page, _size: 100, _fetch_total: 1, _sort: 'file_name:asc' }
    });
    const entries = result.data?.list || [];
    const found = entries.filter(row => fidPattern.test(row.fid || '') && match(row));
    if (found.length > 1) throw new Error('存在多个同名文件，请在夸克网盘核对后重试。');
    if (found.length || entries.length < 100 || (Number(result.metadata?._total) > 0 && page * 100 >= Number(result.metadata._total))) {
      return found[0]?.fid;
    }
  }
}

export async function ensureQuarkFolder(jar) {
  const find = () => listFind(jar, '0', row => row.dir && row.file_name === folderName);
  const existing = await find();
  if (existing) return existing;
  const created = await drive(driveOrigin, '/file', {
    jar, body: { pdir_fid: '0', file_name: folderName, dir_path: '', dir_init_lock: false }
  });
  const target = created.data?.fid || await find();
  if (!fidPattern.test(target || '') || target === '0') throw new Error('无法确认 Wexfnw 文件夹。');
  return target;
}

export function findQuarkEpisode(jar, target, file) {
  return listFind(jar, target, row => !row.dir && row.file_name === file.name && Number(row.size) === file.size);
}

export async function saveQuarkEpisode(jar, target, file) {
  const share = await openShare(file.link, jar);
  let selected;
  for (let page = 1; !selected; page++) {
    const result = await listShare(share, file.parent, page, 100, jar);
    const items = result.data?.list || [];
    selected = items.find(row => row.fid === file.fid && row.file_name === file.name && Number(row.size) === file.size);
    if (items.length < 100 || selected ||
        (Number(result.metadata?._total) > 0 && page * 100 >= Number(result.metadata._total))) break;
  }
  if (!selected?.share_fid_token) throw new Error('选中的分享文件已变化，请重新打开影片。');
  await drive(shareOrigin, '/share/sharepage/save', {
    jar, body: {
      ...share, fid_list: [selected.fid], fid_token_list: [selected.share_fid_token],
      to_pdir_fid: target, pdir_fid: file.parent, pdir_save_all: false, exclude_fids: [], scene: 'link'
    }
  });
}

export function trustedQuarkMedia(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      (url.hostname.endsWith('.quark.cn') || url.hostname.endsWith('.quarkcdn.com')) ? url : null;
  } catch {
    return null;
  }
}

export async function getQuarkMedia(jar, fid, file, preferred, probeSize) {
  const result = await drive(driveOrigin, '/file/v2/play', { jar, body: { fid } });
  const versions = new Map();
  let pending = false;
  let probedSize = false;
  for (const version of result.data?.video_list || []) {
    const info = version?.video_info;
    if (!info) continue;
    if (info.finish === false) pending = true;
    if (info.finish === false || info.success === false) continue;
    const url = trustedQuarkMedia(info.url);
    if (!url) continue;

    const tier = String(version.resolution).toLowerCase();
    const extension = url.pathname.split('.').pop().toLowerCase().replace(/^m4v$/, 'mp4');
    const reportedFormat = String(info.format || '').toLowerCase()
      .replace(/^matroska$/, 'mkv').replace(/^hls$/, 'm3u8').replace(/^m4v$/, 'mp4');
    const possibleFormat = extension === 'm3u8' || !quarkFormats.has(reportedFormat) ? extension : reportedFormat;
    let size = Number(info.size ?? version.size);
    if (!(size > 0) && file.size > 0 && tier === 'super' && possibleFormat !== 'm3u8' && !probedSize && probeSize) {
      probedSize = true;
      size = await probeSize(url);
    }
    const original = possibleFormat !== 'm3u8' && file.size > 0 && size === file.size;
    const quality = original ? 'original' : tier;
    if (!quarkQualityLabels.has(quality) || versions.has(quality)) continue;

    const sourceFormat = original ? file.name.split('.').pop().toLowerCase().replace(/^m4v$/, 'mp4') : '';
    const format = [possibleFormat, sourceFormat].find(value => quarkFormats.has(value)) || 'mp4';
    versions.set(quality, { url, ...quarkStreamDetails(info, quality, format) });
  }
  return { streams: orderQuarkStreams(versions, preferred), pending };
}

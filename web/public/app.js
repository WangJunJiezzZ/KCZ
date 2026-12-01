import { fetchCatalog, httpUrl, orderEpisodes, readResult, readSources } from './catalog.js';

const byId = id => document.getElementById(id);
const pageTitles = { library: '片库', history: '最近观看', sources: '片源' };
const libraryGrid = byId('library-grid');
const libraryEnd = byId('library-end');
const libraryFeedback = byId('library-feedback');
const libraryStatus = byId('library-status');
const libraryRetry = byId('library-retry');
const libraryMore = byId('library-more');
const sourceStatus = byId('source-status');
const sourceSelect = byId('source-select');
const searchConcurrency = 10;
const playerDialog = byId('player-dialog');
const playerStatus = byId('player-status');
const playerActions = byId('player-actions');
const playerQuality = byId('player-quality');
const video = byId('video');
const speed = byId('speed');

function load(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem('kcz.' + key)) ?? fallback;
  } catch {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem('kcz.' + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

let localSources = load('sources', []);
let defaultSources = [];
let history = load('history', []);
let sourceId = load('selected', '');
let category = '';
let search = '';
let categories = [];
let categoriesExpanded = false;
let library;
let playerRequest;
let playback;
let lastSaved = 0;
let hls;

const libraryObserver = new IntersectionObserver(entries => {
  if (entries.some(entry => entry.isIntersecting)) loadLibraryPage();
}, { rootMargin: '0px 0px 240px 0px' });

function sources() {
  return [...defaultSources, ...localSources.filter(source => !defaultSources.some(builtin => builtin.id === source.id))];
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, action, className) {
  const node = element('button', text, className);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function showPage(name) {
  if (name !== 'library') stopLibrary();
  for (const id of Object.keys(pageTitles)) byId(id).hidden = id !== name;
  for (const control of document.querySelectorAll('nav [data-page]')) {
    if (control.dataset.page === name) control.setAttribute('aria-current', 'page');
    else control.removeAttribute('aria-current');
  }
  byId('page-title').textContent = pageTitles[name];
  if (name === 'history') renderHistory();
  if (name === 'sources') renderSources();
}

function setSource(id) {
  sourceId = id;
  save('selected', id);
  categories = [];
  openLibrary();
}

function openLibrary(keyword = '') {
  search = keyword;
  category = '';
  categoriesExpanded = false;
  byId('query').value = search;
  showPage('library');
  resetLibrary();
}

function renderSourcePicker(available) {
  sourceSelect.replaceChildren(...available.map(source => new Option(source.name, source.id)));
  if (!available.some(source => source.id === sourceId)) sourceId = available[0]?.id || '';
  sourceSelect.value = sourceId;
  byId('source-picker').hidden = Boolean(search) || !available.length;
  byId('shelf-head').hidden = !available.length && !search;
  return available.find(source => source.id === sourceId);
}

function renderCategories() {
  const group = byId('categories');
  group.replaceChildren();
  if (!categories.length || search) return;
  const tabs = [{ id: '', title: '全部' }, ...categories];
  const visibleCount = 7;
  group.append(...tabs.map((tab, index) => {
    const node = button(tab.title, () => {
      category = tab.id;
      resetLibrary();
    }, index >= visibleCount ? 'extra-category' : '');
    node.setAttribute('aria-pressed', String(category === tab.id));
    return node;
  }));
  if (tabs.length <= visibleCount) return;
  const toggle = button('', () => {
    categoriesExpanded = !categoriesExpanded;
    updateToggle();
  }, 'category-toggle secondary');
  function updateToggle() {
    group.classList.toggle('expanded', categoriesExpanded);
    toggle.textContent = categoriesExpanded ? '收起分类' : '更多分类';
    toggle.setAttribute('aria-expanded', String(categoriesExpanded));
  }
  updateToggle();
  group.append(toggle);
}

function appendCards(grid, items, openCard) {
  grid.append(...items.map(item => {
    const card = button('', () => openCard(item), 'card');
    card.setAttribute('aria-label', item.sourceName ? item.title + ' · ' + item.sourceName : item.title);
    const poster = element('div', '', 'poster');
    const title = element('strong', item.title);
    title.title = item.title;
    const body = element('div', '', 'card-body');
    if (item.picture) {
      const image = element('img');
      image.alt = '';
      image.loading = 'lazy';
      image.src = item.picture;
      image.addEventListener('error', () => {
        poster.replaceChildren();
        poster.textContent = item.title.slice(0, 2);
      });
      poster.append(image);
    } else {
      poster.textContent = item.title.slice(0, 2);
    }
    body.append(title);
    if (item.sourceName) {
      const label = element('span', item.sourceName, 'muted');
      label.title = item.sourceName;
      body.append(label);
    }
    const description = [item.metadata, item.note].filter(Boolean).join(' · ');
    if (description) body.append(element('span', description, 'muted'));
    card.append(poster, body);
    if (item.duration > 0) {
      const progress = element('progress');
      progress.max = item.duration;
      progress.value = item.position;
      progress.setAttribute('aria-label', '观看进度');
      card.append(progress);
    }
    return card;
  }));
}

function stopLibrary() {
  library?.controller.abort();
  library = undefined;
  libraryObserver.disconnect();
  libraryGrid.removeAttribute('aria-busy');
}

function resetLibrary() {
  stopLibrary();
  const available = sources();
  const selected = renderSourcePicker(available);
  const activeSources = search ? available : selected ? [selected] : [];
  libraryGrid.replaceChildren();
  libraryGrid.before(libraryFeedback);
  libraryMore.hidden = true;
  renderCategories();
  const searchTitle = byId('shelf-title');
  searchTitle.textContent = search ? '全源搜索 · ' + search : '';
  searchTitle.hidden = !search;
  byId('clear-search').hidden = !search;
  window.scrollTo(0, 0);
  if (!activeSources.length) {
    libraryStatus.textContent = '网页片源暂未加载。';
    libraryRetry.hidden = false;
    return;
  }
  library = {
    category, search, controller: new AbortController(), seen: new Set(),
    entries: activeSources.map(source => ({ source, nextPage: 1, state: 'ready', error: '' }))
  };
  loadLibraryPage();
}

async function loadLibraryPage(state = 'ready') {
  const listing = library;
  if (!listing || listing.loading) return;
  const pending = listing.entries.filter(entry => entry.state === state);
  if (!pending.length) return;

  const { search, controller, seen } = listing;
  listing.loading = true;
  libraryObserver.disconnect();
  libraryGrid.setAttribute('aria-busy', 'true');
  if (seen.size) libraryGrid.after(libraryFeedback);
  libraryStatus.textContent = seen.size ? '正在加载更多…' : search ? '正在搜索全部片源…' : '正在加载片库…';
  libraryRetry.hidden = true;
  libraryMore.hidden = true;

  const queue = pending.values();
  const workers = Math.min(searchConcurrency, pending.length);
  await Promise.all(Array.from({ length: workers }, async () => {
    for (const entry of queue) {
      if (controller.signal.aborted) return;
      await loadSourcePage(listing, entry);
    }
  }));
  if (controller.signal.aborted) return;

  listing.loading = false;
  libraryGrid.removeAttribute('aria-busy');
  const failed = listing.entries.filter(entry => entry.state === 'failed');
  const hasMore = listing.entries.some(entry => entry.state === 'ready');
  const paused = listing.entries.some(entry => entry.state === 'paused');
  if (paused && seen.size) libraryGrid.after(libraryFeedback);
  libraryRetry.hidden = !failed.length;
  libraryMore.hidden = !paused;
  if (failed.length) {
    libraryStatus.textContent = search ? '有 ' + failed.length + ' 个片源搜索失败，可重试。' : failed[0].error;
  } else if (seen.size || hasMore) {
    libraryStatus.textContent = '';
  } else if (paused) {
    libraryStatus.textContent = '已查页面没有匹配片名，可继续加载。';
  } else {
    libraryStatus.textContent = search ? '所有片源均未找到匹配片名。' : '这个站点没有推荐影片。可以选分类或搜索片名。';
  }
  if (hasMore) libraryObserver.observe(libraryEnd);
}

async function loadSourcePage(listing, entry) {
  const { category, search, controller, seen } = listing;
  const { source, nextPage: page } = entry;
  try {
    let results;
    if (source.catalog) {
      const needle = search.toLocaleLowerCase();
      const items = source.catalog.items.filter(item => (!category || item.category === category) && (!needle || item.title.toLocaleLowerCase().includes(needle)));
      results = { ...source.catalog, items: items.slice((page - 1) * 30, page * 30), pages: Math.ceil(items.length / 30) };
    } else {
      const params = {};
      if (search || category || page > 1) {
        params.ac = source.type === 0 ? 'videolist' : 'detail';
        params.pg = page;
        if (search) params.wd = search;
        else if (category) params.t = category;
      }
      results = await fetchCatalog(source, params, AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]));
    }
    if (controller.signal.aborted) return;
    if (results.categories.length && !search && (page === 1 || !categories.length)) {
      categories = results.categories;
      renderCategories();
    }
    const items = source.builtin && search ? matchSearch(results.items, search) : results.items;
    const unique = items.filter(item => {
      const key = JSON.stringify([source.id, item.id, item.title, item.year]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const cards = search ? unique.map(item => ({ ...item, sourceName: source.name })) : unique;
    appendCards(libraryGrid, cards, item => openTitle(source, item));
    entry.nextPage = page + 1;
    entry.state = page >= results.pages ? 'done' : search && !unique.length ? 'paused' : 'ready';
    entry.error = '';
  } catch (error) {
    if (controller.signal.aborted) return;
    entry.state = 'failed';
    entry.error = error.name === 'TimeoutError' && source.builtin
      ? '「' + source.name + '」响应超时。其他站点仍可选择。'
      : error instanceof TypeError || error.name === 'TimeoutError'
      ? '无法连接片源。请检查接口地址、网络和跨域访问设置。' : error.message || '片源加载失败。';
  }
}

function normalizedTitle(title) {
  return title.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function matchSearch(items, query) {
  const term = normalizedTitle(query);
  if (!term) return [];
  const exact = [];
  const related = [];
  for (const item of items) {
    const title = normalizedTitle(item.title);
    if (title === term) exact.push(item);
    else if (title.includes(term)) related.push(item);
  }
  return [...exact, ...related];
}

function persistSources(updated) {
  if (save('sources', updated)) {
    localSources = updated;
    renderSources();
    return true;
  }
  sourceStatus.textContent = '当前浏览器无法保存片源。请检查存储权限或缩小导入文件。';
  return false;
}

function addSources(added) {
  return persistSources(Array.from(new Map([...localSources, ...added].map(source => [source.id, source])).values()));
}

function renderSources() {
  byId('source-list').replaceChildren(...sources().map(source => {
    const row = element('li');
    row.append(element('span', source.name), button('浏览', () => setSource(source.id)));
    if (localSources.some(item => item.id === source.id)) {
      row.append(button('移除', () => {
        sourceStatus.textContent = '';
        if (!persistSources(localSources.filter(item => item.id !== source.id))) return;
        if (sourceId === source.id) {
          sourceId = '';
          category = search = '';
          categories = [];
          byId('query').value = '';
        }
      }));
    }
    return row;
  }));
}

function renderHistory() {
  byId('history-status').hidden = history.length > 0;
  const grid = byId('history-grid');
  grid.replaceChildren();
  appendCards(grid, history, item => {
    const source = sources().find(entry => entry.id === item.sourceId);
    if (source) openTitle(source, item, item);
    else if (!item.sourceId?.startsWith('android:')) openDirect(item.title, item.url, item);
    else {
      showPlayer(item.title);
      playerStatus.textContent = '这条记录来自旧版片源。可以在片库搜索同名影片。';
    }
  });
}

function resetVideo() {
  saveProgress(true);
  playback?.controller.abort();
  clearTimeout(playback?.timer);
  playback = undefined;
  playerQuality.textContent = '';
  playerQuality.hidden = true;
  unloadVideo();
}

function unloadVideo() {
  hls?.destroy();
  hls = undefined;
  video.pause();
  video.removeAttribute('src');
  video.load();
  video.hidden = byId('player-tools').hidden = true;
}

function showPlayer(title) {
  playerRequest?.abort();
  playerRequest = new AbortController();
  resetVideo();
  byId('player-title').textContent = title;
  const summary = byId('player-summary');
  summary.hidden = true;
  summary.open = false;
  byId('episode-step').hidden = true;
  byId('episodes').replaceChildren();
  showPlayerActions('');
  if (!playerDialog.open) playerDialog.showModal();
  playerDialog.scrollTop = 0;
  return playerRequest.signal;
}

function showPlayerActions(message, ...actions) {
  playerStatus.textContent = message;
  playerActions.replaceChildren(...actions);
  playerActions.hidden = !actions.length;
}

async function loadTitle(source, item, signal) {
  if (item.lines?.length) return item;
  if (source.catalog) return source.catalog.items.find(entry => entry.id === item.id);
  const params = { ac: source.type === 0 ? 'videolist' : 'detail', ids: item.id };
  const result = await fetchCatalog(source, params, signal);
  return result.items.find(entry => entry.id === item.id);
}

function episodeLabel(name) {
  const number = name.normalize('NFKC').trim().match(/^(?:第\s*|EP\s*)?(\d+)\s*(?:集|话)?$/i);
  return number ? String(Number(number[1])) : normalizedTitle(name);
}

function isFeature(name) {
  return /^(?:(正片|电影|完整版|高清|超清|蓝光|4k|hd|bd|dvd|720p|1080p|2160p)(国语|普通话|粤语|英语|中字|双语)?|(国语|粤语|英语|双语)版)$/i.test(normalizedTitle(name));
}

function matchingEpisode(details, episode) {
  const options = details.lines.flatMap(line => line.episodes);
  if (!episode) return options.length ? null : undefined;
  const exact = options.filter(option => episodeLabel(option.name) === episodeLabel(episode));
  if (exact.length === 1) return exact[0];
  if (options.length === 1 && isFeature(episode) && isFeature(options[0].name)) return options[0];
}

async function findAlternative(source, item, episode, signal) {
  const params = { ac: source.type === 0 ? 'videolist' : 'detail', wd: item.title };
  const items = source.catalog?.items || (await fetchCatalog(source, params, signal)).items;
  const exact = items.filter(entry => normalizedTitle(entry.title) === normalizedTitle(item.title) && entry.year === item.year);
  if (exact.length !== 1) return null;
  const details = await loadTitle(source, exact[0], signal);
  if (!details || normalizedTitle(details.title) !== normalizedTitle(item.title) || details.year !== item.year) return null;
  const match = matchingEpisode(details, episode);
  return match === undefined ? null : { details, match };
}

function showTitleFailure(message, retry, source, item, episode, signal) {
  const retryButton = button('重试', retry, 'primary');
  const alternatives = sources().filter(entry => entry.id !== source.id);
  if (!/^[12]\d{3}$/.test(item.year) || !alternatives.length) {
    showPlayerActions(message, retryButton);
    return;
  }
  const searchButton = button('查找其他片源', async () => {
    searchButton.disabled = true;
    searchButton.textContent = '正在查找…';
    const lookupSignal = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
    const results = await Promise.allSettled(alternatives.map(async entry => {
      const match = await findAlternative(entry, item, episode, lookupSignal);
      return match ? button('切换到' + entry.name, () => openTitle(entry, match.details, undefined, match.match), 'secondary') : null;
    }));
    if (signal.aborted || searchButton.parentNode !== playerActions) return;
    const matches = results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
    if (matches.length) showPlayerActions(message, retryButton, ...matches);
    else {
      searchButton.textContent = '重新查找其他片源';
      searchButton.disabled = false;
      const incomplete = results.some(result => result.status === 'rejected');
      playerStatus.textContent = incomplete
        ? '暂未找到匹配线路，部分片源未能响应。'
        : '未找到片名、年份和集数匹配的其他线路。';
    }
  }, 'secondary');
  showPlayerActions(message, retryButton, searchButton);
}

async function openTitle(source, item, resume, selectedEpisode) {
  const signal = showPlayer(item.title);
  showPlayerActions('正在加载影片…');
  const retryTitle = () => openTitle(source, item, resume, selectedEpisode);
  try {
    const flower = source.builtin && new URL(source.url).pathname === '/catalog/huajuan';
    const details = await loadTitle(source, item, AbortSignal.any([signal, AbortSignal.timeout(flower ? 71000 : 18000)]));
    if (signal.aborted) return;
    if (!details || (source.builtin && normalizedTitle(item.title) !== normalizedTitle(details.title))) {
      throw new Error('站点返回的详情与所选影片对不上。请换一个站点查找。');
    }
    byId('player-title').textContent = details.title;
    const note = byId('player-note');
    note.textContent = [details.metadata, details.description].filter(Boolean).join(' · ');
    byId('player-summary').hidden = !note.textContent;
    const lines = details.lines || [];
    if (!lines.length) {
      showTitleFailure('这个片源没有可在浏览器播放的线路。', retryTitle, source, details, resume?.episode, signal);
      return;
    }
    const feature = lines.every(line => line.episodes.every(episode => isFeature(episode.name)));
    showPlayerActions(feature ? '选择播放版本。' : '选择集数开始播放。');
    const controls = [];
    let initial;
    lines.forEach((line, index) => {
      const group = element('div');
      const title = element('h3', line.name);
      const options = element('div', '', 'episode-list');
      const lineControls = new Map();
      for (const { episode, previous: previousEpisode, next: nextEpisode } of orderEpisodes(line.episodes)) {
        const entry = {
          sourceId: source.id, id: item.id, title: details.title, picture: details.picture || item.picture,
          year: details.year, url: episode.url, episode: episode.name, line: index, lineName: line.name
        };
        const play = () => startVideo(entry, message => showTitleFailure(message, play, source, details, episode.name, signal));
        const control = button(episode.name, () => {
          for (const previous of controls) previous.setAttribute('aria-pressed', String(previous === control));
          const before = lineControls.get(previousEpisode);
          const after = lineControls.get(nextEpisode);
          if (!feature) {
            const previous = byId('previous-episode');
            const next = byId('next-episode');
            previous.disabled = !before;
            next.disabled = !after;
            previous.onclick = () => before?.click();
            next.onclick = () => after?.click();
          }
          byId('episode-step').hidden = feature || (!before && !after);
          playerDialog.scrollTop = 0;
          play();
        });
        control.setAttribute('aria-pressed', 'false');
        controls.push(control);
        lineControls.set(episode, control);
        options.append(control);
        if (episode === selectedEpisode || (resume && sameEpisode(resume, entry))) initial = control;
      }
      group.append(title, options);
      byId('episodes').append(group);
    });
    if (initial) initial.click();
    else if (resume?.url && !source.builtin) playDirect(resume);
    else if (!resume && controls.length === 1 && feature) controls[0].click();
  } catch (error) {
    if (signal.aborted) return;
    if (resume?.url && !source.builtin) playDirect(resume);
    else showTitleFailure(error.message || '影片详情加载失败。', retryTitle, source, item, resume?.episode, signal);
  }
}

function playDirect(item) {
  startVideo(item, message => showPlayerActions(message, button('重试', () => playDirect(item), 'primary')));
}

function openDirect(title, url, resume) {
  showPlayer(title);
  playDirect(resume || { id: url, title, picture: '', url, episode: '正片' });
}

function rememberKey(item) {
  return JSON.stringify(item.sourceId ? [item.sourceId, item.id] : [item.url]);
}

function sameEpisode(left, right) {
  return left.episode === right.episode &&
    (left.lineName && right.lineName ? left.lineName === right.lineName : left.line === right.line);
}

function saveProgress(force = false) {
  if (!playback?.ready || !Number.isFinite(video.currentTime) || video.currentTime <= 0) return;
  if (!force && Date.now() - lastSaved < 3000) return;
  lastSaved = Date.now();
  const { item } = playback;
  const entry = { ...item, position: video.currentTime, duration: Number.isFinite(video.duration) ? video.duration : 0, note: item.episode };
  history = [entry, ...history.filter(old => rememberKey(old) !== rememberKey(entry))].slice(0, 60);
  save('history', history);
}

async function isStreamPlaylist(url, signal) {
  if (/\.(mp4|m4v|webm|og[gv])$/i.test(url.pathname)) return false;
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      headers: { Range: 'bytes=0-1023' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(4500)])
    });
    if (!response.ok || !response.body) return false;
    const type = response.headers.get('content-type') || '';
    const reader = response.body.getReader();
    try {
      if (/mpegurl/i.test(type)) return true;
      const { value } = await reader.read();
      return Boolean(value && new TextDecoder().decode(value.subarray(0, 64)).trimStart().startsWith('#EXTM3U'));
    } finally {
      await reader.cancel().catch(() => {});
    }
  } catch {
    return false;
  }
}

function playbackFailed(current, message) {
  if (playback !== current || current.failed) return;
  clearTimeout(current.timer);
  if (current.streams.length && (!current.deadline || Date.now() < current.deadline)) {
    if (current.ready && Number.isFinite(video.currentTime) && video.currentTime > 0) current.resume = video.currentTime;
    void loadVideoStream(current, current.streams.shift(), true);
    return;
  }
  current.failed = true;
  current.onFailure(message);
}

function requestPlay(current, attempt) {
  video.play().catch(error => {
    if (playback !== current || current.attempt !== attempt || current.failed) return;
    if (error.name === 'NotAllowedError') {
      clearTimeout(current.timer);
      current.deadline = undefined;
      showPlayerActions('浏览器暂停了自动播放。', button('播放', () => requestPlay(current, attempt), 'primary'));
    } else if (error.name !== 'AbortError') {
      playbackFailed(current, '视频无法起播。可以重试或更换线路。');
    }
  });
}

async function postFlower(path, body, signal, timeout = 12000) {
  const response = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)])
  });
  const result = await response.json();
  return { response, result };
}

async function waitForQuarkLogin(selection, signal) {
  showPlayerActions('正在获取夸克登录二维码…');
  const { response, result } = await postFlower('/flower/qr/start', selection, signal);
  if (!response.ok) throw new Error(result.message || '获取二维码失败，请重试。');
  if (result.status === 'ready') return;
  signal.throwIfAborted();
  const image = document.createElement('img');
  image.src = result.image;
  image.alt = '夸克登录二维码';
  image.className = 'quark-login-qr';
  showPlayerActions('请用夸克 App 扫码并确认。首次播放会把所选视频转存到你的 Wexfnw 文件夹。', image);
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    signal.throwIfAborted();
    const check = await postFlower('/flower/qr/status', {}, signal);
    if (!check.response.ok) throw new Error(check.result.message || '扫码暂时失败，请重试。');
    if (check.result.status === 'ready') return;
    if (check.result.status === 'expired') throw new Error('二维码已过期，点「重试」重新生成。');
    if (check.result.status === 'scanned') playerStatus.textContent = '已扫码，请在夸克 App 确认登录。';
  }
}

async function startVideo(item, onFailure) {
  resetVideo();
  const url = httpUrl(item.url);
  if (!url) {
    onFailure('这个播放地址不可用。');
    return;
  }
  const saved = history.find(entry => rememberKey(entry) === rememberKey(item) &&
    (!item.sourceId || sameEpisode(entry, item)));
  const resume = saved && (saved.duration <= 0 || saved.position < saved.duration - 2) ? saved.position : 0;
  const controller = new AbortController();
  const signal = AbortSignal.any([playerRequest.signal, controller.signal]);
  const cloud = url.origin === location.origin && url.pathname.startsWith('/media/huajuan/');
  const current = playback = {
    item, resume, onFailure, controller, signal, cloud, ready: false, failed: false, attempt: 0, streams: []
  };
  lastSaved = 0;
  try {
    let stream = { url };
    if (cloud && url.pathname.startsWith('/media/huajuan/flower-media/')) {
      showPlayerActions('正在检查夸克网盘。首次播放会转存所选剧集…');
      const selection = { path: url.pathname };
      let prepared = await postFlower('/flower/prepare', selection, signal, 90000);
      if (prepared.response.status === 401 && prepared.result.code === 'quark_login') {
        await waitForQuarkLogin(selection, signal);
        signal.throwIfAborted();
        showPlayerActions('夸克已登录，正在准备播放…');
        prepared = await postFlower('/flower/prepare', selection, signal, 90000);
      }
      if (!prepared.response.ok) throw new Error(prepared.result.message || '夸克暂时未能准备播放。');
      if (playback !== current || current.failed) return;
      const choices = Array.isArray(prepared.result.streams) ? prepared.result.streams : [{ path: prepared.result.path }];
      current.streams = choices.flatMap(choice => {
        const address = httpUrl(choice.path, location.origin);
        if (!address || address.origin !== location.origin || !address.pathname.startsWith('/media/huajuan/flower-media/')) return [];
        const playlist = /\.m3u8$/i.test(address.pathname);
        if (!playlist && choice.type && !video.canPlayType(choice.type)) return [];
        return [{ url: address, playlist, label: choice.label, original: choice.original === true }];
      });
      stream = current.streams.shift();
      if (!stream) throw new Error('当前浏览器没有可用的夸克播放格式。');
    }
    await loadVideoStream(current, stream);
  } catch (error) {
    playbackFailed(current, error.message);
  }
}

async function loadVideoStream(current, stream, fallback = false) {
  const { url } = stream;
  const attempt = ++current.attempt;
  const isCurrent = () => playback === current && !current.failed && current.attempt === attempt;
  if (fallback) {
    current.ready = current.played = false;
    unloadVideo();
  }
  current.stream = stream;
  playerQuality.textContent = stream.label || '';
  playerQuality.hidden = !stream.label;
  showPlayerActions(fallback ? '正在切换到' + stream.label + '…' : '正在加载视频…');
  current.deadline ??= Date.now() + 60000;
  const wait = stream.original && current.streams.length ? 20000 : current.cloud ? 38000 : 22000;
  current.timer = setTimeout(() => {
    if (isCurrent()) playbackFailed(current, '视频加载超时。可以重试或更换线路。');
  }, Math.min(wait, current.deadline - Date.now()));
  try {
    const isHls = stream.playlist ?? (/\.m3u8(?:$|[/?])/i.test(url.pathname) || await isStreamPlaylist(url, current.signal));
    if (!isCurrent()) return;
    if (isHls) {
      const nativeHls = video.canPlayType('application/vnd.apple.mpegurl');
      // Native HLS is the fallback on browsers without standard Media Source, including iOS.
      const Hls = window.MediaSource || !nativeHls ? (await import('./hls.js')).default : null;
      if (!isCurrent()) return;
      if (Hls?.isSupported()) {
        hls = new Hls({ enableWorker: false, preferManagedMediaSource: false });
        hls.on(Hls.Events.ERROR, (_, error) => {
          if (isCurrent() && error.fatal) playbackFailed(current, '这条视频线路加载失败。可以重试或更换线路。');
        });
        hls.loadSource(url.href);
        hls.attachMedia(video);
      } else if (nativeHls) {
        video.src = url.href;
      } else {
        throw new Error('当前浏览器不支持 HLS 播放。');
      }
    } else {
      video.src = url.href;
    }
    requestPlay(current, attempt);
  } catch (error) {
    if (isCurrent()) playbackFailed(current, error.message);
  }
}

video.addEventListener('loadedmetadata', () => {
  if (!playback) return;
  playback.ready = true;
  video.hidden = byId('player-tools').hidden = false;
  if (playback.resume > 0) video.currentTime = playback.resume;
  video.playbackRate = Number(speed.value);
});
video.addEventListener('playing', () => {
  if (!playback) return;
  clearTimeout(playback.timer);
  playback.timer = playback.deadline = undefined;
  playback.played = true;
  playback.failed = false;
  showPlayerActions('');
});
video.addEventListener('waiting', () => {
  const current = playback;
  if (!current?.played || !current.stream.original || current.timer || video.paused) return;
  current.timer = setTimeout(() => playbackFailed(current, '原画持续缓冲。可以重试或更换线路。'), 18000);
});
video.addEventListener('pause', () => {
  if (!playback?.played) return;
  clearTimeout(playback.timer);
  playback.timer = undefined;
});
video.addEventListener('error', () => {
  if (playback && video.error) playbackFailed(playback, '视频无法播放。可以重试或更换线路。');
});
video.addEventListener('timeupdate', () => saveProgress());
video.addEventListener('ended', () => saveProgress(true));
window.addEventListener('pagehide', () => saveProgress(true));
speed.addEventListener('change', () => { video.playbackRate = Number(speed.value); });

playerDialog.addEventListener('close', () => {
  if (playerDialog.open) return;
  playerRequest?.abort();
  resetVideo();
  if (!byId('history').hidden) renderHistory();
});

for (const control of document.querySelectorAll('[data-page]')) {
  control.addEventListener('click', () => {
    if (control.dataset.page === 'library') openLibrary();
    else showPage(control.dataset.page);
  });
}
for (const close of document.querySelectorAll('[data-close]')) {
  close.addEventListener('click', () => close.closest('dialog').close());
}
sourceSelect.addEventListener('change', () => setSource(sourceSelect.value));
byId('clear-search').addEventListener('click', () => openLibrary());
byId('search').addEventListener('submit', event => {
  event.preventDefault();
  openLibrary(byId('query').value.trim());
});
byId('direct-button').addEventListener('click', () => {
  byId('direct-status').textContent = '';
  byId('direct-dialog').showModal();
});
byId('direct-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const url = httpUrl(form.get('url'));
  if (!url) {
    byId('direct-status').textContent = '请输入有效的 HTTP 或 HTTPS 视频地址。';
    return;
  }
  byId('direct-dialog').close();
  openDirect(form.get('name').trim() || url.pathname.split('/').pop() || url.hostname, url.href);
});

byId('add-source').addEventListener('submit', event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const { sources: added } = readSources({ sites: [{ name: form.get('name').trim(), api: form.get('url'), type: form.get('type') }] });
  if (!added.length) {
    sourceStatus.textContent = '请输入有效的 HTTP 或 HTTPS 接口地址。';
    return;
  }
  if (addSources(added)) {
    event.currentTarget.reset();
    setSource(added[0].id);
  }
});

byId('source-file').addEventListener('change', async event => {
  const input = event.currentTarget;
  const [file] = input.files;
  input.value = '';
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) {
    sourceStatus.textContent = '请选择 2 MB 以内的 JSON 文件。';
    return;
  }
  try {
    const data = JSON.parse(await file.text());
    const { sources: added, skipped } = readSources(data);
    if (Array.isArray(data?.list)) {
      const catalog = readResult(data);
      if (catalog.items.length) added.push({ id: 'import:' + file.name, name: file.name.replace(/\.json$/i, ''), catalog });
    }
    if (!added.length) {
      sourceStatus.textContent = skipped ? '这个配置没有网页端支持的 type 0 或 type 1 接口。' : '文件里没有可用的片单或采集接口。';
      return;
    }
    if (!addSources(added)) return;
    sourceStatus.textContent = '已导入 ' + added.length + ' 个片源' + (skipped ? '，跳过 ' + skipped + ' 个不兼容的站点。' : '。');
    setSource(added[0].id);
  } catch {
    sourceStatus.textContent = '无法读取这个 JSON 文件，请检查格式。';
  }
});
libraryRetry.addEventListener('click', () => library ? loadLibraryPage('failed') : loadSources());
libraryMore.addEventListener('click', () => loadLibraryPage('paused'));

async function loadSources() {
  try {
    const response = await fetch('./sources.json', { signal: AbortSignal.timeout(5000) });
    if (response.ok) {
      defaultSources = readSources(await response.json(), response.url).sources;
      if (!byId('sources').hidden) renderSources();
    }
  } catch {
    // Existing browser sources still work if the default config cannot be read.
  }
  if (!byId('library').hidden) resetLibrary();
}

loadSources();

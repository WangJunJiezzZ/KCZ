import { fetchCatalog, httpUrl, orderEpisodes, readResult, readSources } from './catalog.js';
import { bindPlayerControls } from './player-controls.js';

const byId = id => document.getElementById(id);
const pageTitles = { library: '片库', history: '最近观看', sources: '片源管理' };
const libraryGrid = byId('library-grid');
const libraryEnd = byId('library-end');
const libraryFeedback = byId('library-feedback');
const libraryStatus = byId('library-status');
const libraryRetry = byId('library-retry');
const libraryMore = byId('library-more');
const sourceStatus = byId('source-status');
const sourceSelect = byId('source-select');
const categoryFilter = byId('category-filter');
const categoryToggle = byId('category-toggle');
const moreCategories = byId('more-categories');
const preferredCategories = [
  ['电影', '电影片'], ['剧集', '电视剧', '连续剧'], ['综艺', '综艺片'], ['动漫', '动漫片'], ['纪录片', '记录片']
];
const searchConcurrency = 10;
const playerDialog = byId('player-dialog');
const playerStage = byId('player-stage');
const playerArt = byId('player-art');
const playerStatus = byId('player-status');
const playerActions = byId('player-actions');
const playerQuality = byId('player-quality');
const video = byId('video');
const speed = byId('speed');
const prebuffer = byId('prebuffer');
const prebufferStatus = byId('prebuffer-status');
const playerSessionKey = 'kcz.player';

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

function readPlayerSession() {
  try {
    return JSON.parse(sessionStorage.getItem(playerSessionKey));
  } catch {
    return null;
  }
}

function writePlayerSession() {
  try {
    if (playerSession) sessionStorage.setItem(playerSessionKey, JSON.stringify(playerSession));
    else sessionStorage.removeItem(playerSessionKey);
  } catch {
    // Playback can continue when storage is unavailable.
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
let playerSession;
let playback;
let lastSaved = 0;
let hls;
let preferredRate = load('speed', 1);
if (![...speed.options].some(option => Number(option.value) === preferredRate)) preferredRate = 1;
speed.value = String(preferredRate);

const resetPlayerControls = bindPlayerControls({
  dialog: playerDialog, stage: playerStage, video, feedback: byId('seek-feedback'),
  isReady: () => playback?.ready && !playback.failed
});

const libraryObserver = new IntersectionObserver(entries => {
  if (entries.some(entry => entry.isIntersecting)) loadLibraryPage();
}, { rootMargin: '0px 0px 240px 0px' });

const marqueeActive = matchMedia('(max-width: 650px) and (prefers-reduced-motion: no-preference), (pointer: coarse) and (prefers-reduced-motion: no-preference)');
const marqueeResize = new ResizeObserver(entries => {
  for (const { target } of entries) {
    const distance = Math.ceil(target.firstElementChild.getBoundingClientRect().width - target.clientWidth);
    target.classList.toggle('scrolling', distance > 1);
    if (distance <= 1) continue;
    target.style.setProperty('--marquee-end', `${-distance}px`);
    target.style.setProperty('--marquee-duration', `${Math.max(5, distance / 12 + 3)}s`);
  }
});
const marqueeVisibility = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!target.isConnected) marqueeVisibility.unobserve(target);
    if (isIntersecting && marqueeActive.matches) marqueeResize.observe(target);
    else {
      marqueeResize.unobserve(target);
      target.classList.remove('scrolling');
    }
  }
});
new MutationObserver(records => {
  for (const { removedNodes } of records) {
    for (const node of removedNodes) {
      if (!(node instanceof Element) || node.isConnected) continue;
      const labels = node.matches('.marquee-label') ? [node] : node.querySelectorAll('.marquee-label');
      for (const label of labels) {
        marqueeVisibility.unobserve(label);
        marqueeResize.unobserve(label);
      }
    }
  }
}).observe(document.body, { childList: true, subtree: true });
marqueeActive.addEventListener('change', () => {
  for (const label of document.querySelectorAll('.marquee-label')) {
    marqueeVisibility.unobserve(label);
    marqueeResize.unobserve(label);
    label.classList.remove('scrolling');
    if (marqueeActive.matches) marqueeVisibility.observe(label);
  }
});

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

function marqueeLabel(tag, text, className = '') {
  const label = element(tag, '', `marquee-label ${className}`.trim());
  label.title = text;
  label.append(element('span', text));
  if (marqueeActive.matches) marqueeVisibility.observe(label);
  return label;
}

function showPage(name) {
  if (name !== 'library') {
    stopLibrary();
    byId('source-picker').hidden = byId('clear-search').hidden = true;
    window.scrollTo(0, 0);
  }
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
  return available.find(source => source.id === sourceId);
}

function renderCategories() {
  const group = byId('categories');
  const focused = document.activeElement?.dataset.category;
  categoryFilter.hidden = !categories.length || Boolean(search);
  if (categoryFilter.hidden) return;
  const common = preferredCategories
    .map(names => categories.find(tab => names.includes(tab.title.trim())))
    .filter(Boolean);
  const primary = [...common, ...categories.filter(tab => !common.includes(tab))].slice(0, preferredCategories.length);
  const extra = categories.filter(tab => !primary.includes(tab));
  const createFilter = ({ id, title }) => {
    const node = button(title, () => {
      if (category === id) return;
      category = id;
      resetLibrary();
    });
    node.dataset.category = id;
    node.setAttribute('aria-pressed', String(category === id));
    return node;
  };
  group.replaceChildren(createFilter({ id: '', title: '全部' }), ...primary.map(createFilter));
  moreCategories.replaceChildren(...extra.map(createFilter));
  categoryToggle.hidden = !extra.length;
  updateCategoryDisclosure();
  if (focused !== undefined) {
    [...group.children, ...moreCategories.children].find(node => node.dataset.category === focused)?.focus({ preventScroll: true });
  }
}

function updateCategoryDisclosure() {
  moreCategories.hidden = !categoriesExpanded || categoryToggle.hidden;
  categoryToggle.querySelector('span').textContent = categoriesExpanded ? '收起分类' : '更多分类';
  categoryToggle.setAttribute('aria-expanded', String(!moreCategories.hidden));
  categoryToggle.classList.toggle('has-selection', moreCategories.hidden && Boolean(moreCategories.querySelector('[aria-pressed="true"]')));
}

function appendCards(grid, items, openCard) {
  grid.append(...items.map(item => {
    const card = button('', () => openCard(item), 'card');
    card.setAttribute('aria-label', item.sourceName ? item.title + ' · ' + item.sourceName : item.title);
    const poster = element('div', '', 'poster');
    const title = marqueeLabel('strong', item.title);
    const body = element('div', '', 'card-body');
    if (item.picture) {
      const image = element('img');
      image.alt = '';
      image.loading = 'lazy';
      image.src = item.picture;
      image.addEventListener('error', () => {
        image.remove();
        poster.classList.add('is-empty');
      });
      poster.append(image);
    } else poster.classList.add('is-empty');
    body.append(title);
    const metadata = item.metadata?.split(' · ').slice(0, 2).join(' · ');
    const description = [item.sourceName, metadata, item.note].filter(Boolean).join(' · ');
    if (description) body.append(marqueeLabel('span', description, 'muted'));
    if (item.duration > 0) {
      const progress = element('progress');
      progress.max = item.duration;
      progress.value = item.position;
      progress.setAttribute('aria-label', '观看进度');
      poster.append(progress);
    }
    card.append(poster, body);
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
  byId('page-title').textContent = search ? '全源搜索 · ' + search : pageTitles.library;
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
    if (results.categories.length && !search && (page === 1 || !categories.length) &&
      (results.categories.length !== categories.length || results.categories.some((tab, i) =>
        tab.id !== categories[i].id || tab.title !== categories[i].title))) {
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
    appendCards(libraryGrid, cards, item => openTitle(source, item, { playLatest: true }));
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
    if (source) openTitle(source, item, { resume: item });
    else if (!item.sourceId?.startsWith('android:')) openDirect(item.title, item.url, item);
    else {
      showPlayer(item.title);
      setPlayerState('error', '这条记录来自旧版片源。可以在片库搜索同名影片。');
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
  resetPlayerControls();
  updatePrebuffer(false);
  video.preload = 'metadata';
  prebuffer.hidden = true;
  hls?.destroy();
  hls = undefined;
  video.pause();
  video.controls = false;
  video.removeAttribute('src');
  video.load();
  playerStage.classList.remove('has-frame');
  byId('speed-picker').hidden = true;
  updatePlayerTools();
}

function showPlayer(title, source, item) {
  playerRequest?.abort();
  playerRequest = new AbortController();
  resetVideo();
  playerSession = undefined;
  writePlayerSession();
  byId('player-title').textContent = title;
  playerArt.hidden = true;
  playerArt.removeAttribute('src');
  if (item?.picture) playerArt.src = item.picture;
  updatePlayerContext(source?.name, item?.metadata);
  const summary = byId('player-summary');
  summary.hidden = true;
  summary.open = false;
  byId('episode-step').hidden = true;
  updatePlayerTools();
  playerDialog.classList.toggle('has-episodes', Boolean(source));
  byId('episode-panel').hidden = !source;
  byId('episode-heading').textContent = '选集';
  byId('episode-count').textContent = '';
  byId('player-lines').replaceChildren();
  byId('episodes').replaceChildren();
  setPlayerState('idle', '');
  if (!playerDialog.open) playerDialog.showModal();
  playerDialog.scrollTop = 0;
  if (window.MediaSource || !video.canPlayType('application/vnd.apple.mpegurl')) {
    // Warm up the local module while the episode list loads or the user chooses an episode.
    void import('./hls.js').catch(() => {});
  }
  return playerRequest.signal;
}

function updatePlayerContext(sourceName, metadata, episode) {
  const context = byId('player-context');
  const label = [sourceName, metadata, episode].filter(Boolean).join(' · ');
  context.replaceChildren(...(label ? [marqueeLabel('span', label)] : []));
  context.hidden = !label;
}

function updatePlayerTools() {
  byId('player-tools').hidden = playerQuality.hidden && byId('episode-step').hidden && byId('speed-picker').hidden && prebuffer.hidden;
}

function updatePrebuffer(active) {
  if (playback) playback.prebuffering = active;
  prebuffer.textContent = active ? '继续播放' : '缓存';
  prebufferStatus.hidden = !active;
  if (active) showBufferedSeconds();
}

function showBufferedSeconds() {
  if (!playback?.prebuffering) return;
  const { buffered, currentTime } = video;
  let seconds = 0;
  for (let index = 0; index < buffered.length; index++) {
    if (buffered.start(index) <= currentTime + 0.1 && buffered.end(index) > currentTime) {
      seconds = Math.floor(buffered.end(index) - currentTime);
      break;
    }
  }
  const label = `已缓存 ${seconds} 秒`;
  if (prebufferStatus.textContent !== label) prebufferStatus.textContent = label;
}

function setPlayerState(state, message, ...actions) {
  playerStage.dataset.state = state;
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
    setPlayerState('error', message, retryButton);
    return;
  }
  const searchButton = button('查找其他片源', async () => {
    searchButton.disabled = true;
    searchButton.textContent = '正在查找…';
    const lookupSignal = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
    const results = await Promise.allSettled(alternatives.map(async entry => {
      const match = await findAlternative(entry, item, episode, lookupSignal);
      if (!match) return null;
      const control = button('', () => openTitle(entry, match.details, { selectedEpisode: match.match }), 'secondary');
      control.append(marqueeLabel('span', '切换到' + entry.name));
      return control;
    }));
    if (signal.aborted || searchButton.parentNode !== playerActions) return;
    const matches = results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
    if (matches.length) setPlayerState('error', message, retryButton, ...matches);
    else {
      searchButton.textContent = '重新查找其他片源';
      searchButton.disabled = false;
      const incomplete = results.some(result => result.status === 'rejected');
      playerStatus.textContent = incomplete
        ? '暂未找到匹配线路，部分片源未能响应。'
        : '未找到片名、年份和集数匹配的其他线路。';
    }
  }, 'secondary');
  setPlayerState('error', message, retryButton, searchButton);
}

async function openTitle(source, item, options = {}) {
  const { resume, restored } = options;
  const signal = showPlayer(item.title, source, item);
  playerSession = {
    sourceId: source.id, item: { id: item.id, title: item.title, picture: item.picture, metadata: item.metadata, year: item.year },
    episode: restored?.episode, position: restored?.position, paused: restored?.paused, line: restored?.line
  };
  writePlayerSession();
  const episodePanel = byId('episode-panel');
  episodePanel.setAttribute('aria-busy', 'true');
  setPlayerState('loading', '正在加载影片…');
  const retryTitle = () => openTitle(source, item, options);
  try {
    const flower = source.builtin && new URL(source.url).pathname === new URL('./catalog/huajuan', document.baseURI).pathname;
    const details = await loadTitle(source, item, AbortSignal.any([signal, AbortSignal.timeout(flower ? 71000 : 18000)]));
    if (signal.aborted) return;
    if (!details || (source.builtin && normalizedTitle(item.title) !== normalizedTitle(details.title))) {
      throw new Error('站点返回的详情与所选影片对不上。请换一个站点查找。');
    }
    byId('player-title').textContent = details.title;
    if (!item.picture && details.picture) playerArt.src = details.picture;
    updatePlayerContext(source.name, details.metadata || item.metadata);
    const note = byId('player-note');
    note.textContent = details.description || '';
    byId('player-summary').hidden = !note.textContent;
    if (!details.lines?.length) throw new Error('这个片源没有可在浏览器播放的线路。');
    renderEpisodes(source, item, details, options, signal);
  } catch (error) {
    if (signal.aborted) return;
    episodePanel.hidden = true;
    if (resume?.url && !source.builtin) playDirect(resume);
    else showTitleFailure(error.message || '影片详情加载失败。', retryTitle, source, item, resume?.episode, signal);
  } finally {
    if (!signal.aborted) episodePanel.removeAttribute('aria-busy');
  }
}

function renderEpisodes(source, item, details, { resume, selectedEpisode, playLatest, restored }, signal) {
  const lines = details.lines;
  const feature = lines.every(line => line.episodes.every(episode => isFeature(episode.name)));
  const episodeArea = byId('episodes');
  const lineArea = byId('player-lines');
  const episodeHeading = byId('episode-heading');
  const episodeCount = byId('episode-count');
  const previous = byId('previous-episode');
  const next = byId('next-episode');
  let selectedControl;
  let initial;
  let latest;
  let latestOrder = -Infinity;
  episodeHeading.textContent = feature ? '播放版本' : '选集';
  episodeArea.classList.toggle('feature-options', feature);
  setPlayerState('idle', feature ? '选择版本开始播放' : '选择一集开始播放');

  const panels = lines.map((line, index) => {
    const options = element('div', '', 'episode-list');
    options.id = 'episode-line-' + index;
    options.setAttribute('aria-label', line.name);
    const lineButton = button('', () => activateLine(index));
    lineButton.append(marqueeLabel('span', line.name));
    lineButton.setAttribute('aria-controls', options.id);
    if (lines.length === 1) lineButton.disabled = true;
    const lineControls = new Map();
    for (const { episode, order, previous: previousEpisode, next: nextEpisode } of orderEpisodes(line.episodes)) {
      const entry = {
        sourceId: source.id, id: item.id, title: details.title, picture: details.picture || item.picture,
        year: details.year, metadata: details.metadata || item.metadata, url: episode.url,
        episode: episode.name, line: index, lineName: line.name
      };
      const play = snapshot => startVideo(entry, message => showTitleFailure(message, () => play(), source, details, episode.name, signal), snapshot);
      const control = button(episode.name, () => {
        activateLine(index);
        selectedControl?.setAttribute('aria-pressed', 'false');
        control.setAttribute('aria-pressed', 'true');
        selectedControl = control;
        updatePlayerContext(source.name, details.metadata || item.metadata, episode.name);
        const before = lineControls.get(previousEpisode);
        const after = lineControls.get(nextEpisode);
        previous.disabled = !before;
        next.disabled = !after;
        previous.onclick = () => before?.click();
        next.onclick = () => after?.click();
        byId('episode-step').hidden = feature || (!before && !after);
        playerDialog.scrollTop = 0;
        play(restored?.episode && sameEpisode(restored.episode, entry) ? restored : undefined);
        restored = undefined;
      });
      control.setAttribute('aria-pressed', 'false');
      lineControls.set(episode, control);
      options.append(control);
      const reference = restored?.episode ?? resume;
      if (episode === selectedEpisode || (reference && sameEpisode(reference, entry) && (!initial || entry.line === reference.line))) {
        initial = control;
      }
      if (playLatest && order !== null && order > latestOrder) {
        latest = control;
        latestOrder = order;
      }
    }
    lineArea.append(lineButton);
    episodeArea.append(options);
    return { lineButton, options };
  });

  function activateLine(index) {
    panels.forEach(({ lineButton, options }, i) => {
      options.hidden = i !== index;
      lineButton.setAttribute('aria-pressed', String(i === index));
    });
    episodeCount.textContent = lines[index].episodes.length + (feature ? ' 个选项' : ' 集');
    if (playerSession) {
      playerSession.line = lines[index].name;
      writePlayerSession();
    }
  }

  if (initial || latest) (initial || latest).click();
  else {
    const restoredLine = lines.findIndex(line => line.name === restored?.line);
    activateLine(Math.max(0, restoredLine));
    if (resume?.url && !source.builtin) playDirect(resume);
    else if (!restored && !resume && lines.length === 1 && lines[0].episodes.length === 1 && feature) {
      panels[0].options.firstElementChild.click();
    }
  }
}

function playDirect(item, restored) {
  startVideo(item, message => setPlayerState('error', message, button('重试', () => playDirect(item), 'primary')), restored);
}

function openDirect(title, url, resume, restored) {
  showPlayer(title, undefined, resume);
  const item = resume || { id: url, title, picture: '', url, episode: '正片' };
  playerSession = { item: { id: item.id, title, url: item.url, picture: item.picture, episode: item.episode } };
  playDirect(item, restored);
}

function rememberKey(item) {
  return JSON.stringify(item.sourceId ? [item.sourceId, item.id] : [item.url]);
}

function sameEpisode(left, right) {
  return left.episode === right.episode &&
    (left.lineName && right.lineName ? left.lineName === right.lineName : left.line === right.line);
}

function saveProgress(force = false) {
  if (!playback?.ready || !Number.isFinite(video.currentTime)) return;
  if (!force && Date.now() - lastSaved < 3000) return;
  lastSaved = Date.now();
  if (playerSession) {
    playerSession.position = video.currentTime;
    playerSession.paused = video.paused;
    writePlayerSession();
  }
  if (video.currentTime <= 0) return;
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
  updatePrebuffer(false);
  prebuffer.hidden = true;
  updatePlayerTools();
  resetPlayerControls();
  current.controller.abort();
  if (current.ready) video.pause();
  else unloadVideo();
  current.onFailure(message);
}

function requestPlay(current, attempt) {
  video.play().catch(error => {
    if (playback !== current || current.attempt !== attempt || current.failed) return;
    if (error.name === 'NotAllowedError') {
      clearTimeout(current.timer);
      current.deadline = undefined;
      setPlayerState('action', '点击播放以继续。', button('播放', () => {
        setPlayerState('loading', '正在加载视频…');
        current.timer = setTimeout(() => playbackFailed(current, '视频加载超时。可以重试或更换线路。'), 22000);
        requestPlay(current, attempt);
      }, 'primary'));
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
  setPlayerState('loading', '正在获取夸克登录二维码…');
  const { response, result } = await postFlower('/flower/qr/start', selection, signal);
  if (!response.ok) throw new Error(result.message || '获取二维码失败，请重试。');
  if (result.status === 'ready') return;
  signal.throwIfAborted();
  const image = document.createElement('img');
  image.src = result.image;
  image.alt = '夸克登录二维码';
  image.className = 'quark-login-qr';
  setPlayerState('auth', '用夸克 App 扫码并确认。首次播放会把所选视频转存到 Wexfnw。', image);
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

async function startVideo(item, onFailure, restored) {
  resetVideo();
  const url = httpUrl(item.url);
  if (!url) {
    onFailure('这个播放地址不可用。');
    return;
  }
  const saved = history.find(entry => rememberKey(entry) === rememberKey(item) &&
    (!item.sourceId || sameEpisode(entry, item)));
  const resume = restored?.position ?? (saved && (saved.duration <= 0 || saved.position < saved.duration - 2) ? saved.position : 0);
  if (playerSession) {
    playerSession.episode = { episode: item.episode, lineName: item.lineName, line: item.line };
    playerSession.position = resume;
    playerSession.paused = restored?.paused === true;
    writePlayerSession();
  }
  const controller = new AbortController();
  const signal = AbortSignal.any([playerRequest.signal, controller.signal]);
  const cloud = url.origin === location.origin && url.pathname.startsWith('/media/huajuan/');
  const current = playback = {
    item, resume, onFailure, controller, signal, cloud, pausedOnLoad: restored?.paused === true,
    ready: false, failed: false, attempt: 0, streams: []
  };
  lastSaved = 0;
  try {
    let stream = { url };
    if (cloud && url.pathname.startsWith('/media/huajuan/flower-media/')) {
      setPlayerState('loading', '正在检查夸克网盘。首次播放会转存所选视频…');
      const selection = { path: url.pathname };
      let prepared = await postFlower('/flower/prepare', selection, signal, 90000);
      if (prepared.response.status === 401 && prepared.result.code === 'quark_login') {
        await waitForQuarkLogin(selection, signal);
        signal.throwIfAborted();
        setPlayerState('loading', '夸克已登录，正在准备播放…');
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
  updatePlayerTools();
  setPlayerState('loading', fallback && stream.label ? '正在切换到' + stream.label + '…' : '正在加载视频…');
  current.deadline ??= Date.now() + 60000;
  const wait = stream.original && current.streams.length ? 20000 : current.cloud ? 38000 : 22000;
  current.timer = setTimeout(() => {
    if (isCurrent()) playbackFailed(current, '视频加载超时。可以重试或更换线路。');
  }, Math.min(wait, current.deadline - Date.now()));
  try {
    if (current.pausedOnLoad) video.preload = 'auto';
    const isHls = stream.playlist ?? (/\.m3u8(?:$|[/?])/i.test(url.pathname) || await isStreamPlaylist(url, current.signal));
    if (!isCurrent()) return;
    if (isHls) {
      const nativeHls = video.canPlayType('application/vnd.apple.mpegurl');
      // Native HLS is the fallback on browsers without standard Media Source, including iOS.
      const Hls = window.MediaSource || !nativeHls ? (await import('./hls.js')).default : null;
      if (!isCurrent()) return;
      if (Hls?.isSupported()) {
        hls = new Hls({ enableWorker: false, preferManagedMediaSource: false, startPosition: current.resume || -1 });
        hls.on(Hls.Events.ERROR, (_, error) => {
          if (isCurrent() && error.fatal) playbackFailed(current, '这条视频线路加载失败。可以重试或更换线路。');
        });
        hls.on(Hls.Events.BUFFER_APPENDED, () => {
          if (isCurrent()) showBufferedSeconds();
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
    if (!current.pausedOnLoad) requestPlay(current, attempt);
  } catch (error) {
    if (isCurrent()) playbackFailed(current, error.message);
  }
}

video.addEventListener('loadedmetadata', () => {
  if (!playback?.stream || playback.failed) return;
  playback.ready = true;
  video.controls = true;
  byId('speed-picker').hidden = false;
  prebuffer.hidden = !Number.isFinite(video.duration) || video.duration <= 0 || hls?.latestLevelDetails?.live === true;
  updatePlayerTools();
  if (playback.resume > 0) video.currentTime = Math.min(playback.resume, video.duration || Infinity);
  video.defaultPlaybackRate = video.playbackRate = preferredRate;
  if (playback.pausedOnLoad) {
    clearTimeout(playback.timer);
    playback.timer = playback.deadline = undefined;
    setPlayerState('playing', '');
  }
});
video.addEventListener('loadeddata', () => {
  if (playback?.ready && !playback.failed) playerStage.classList.add('has-frame');
});
video.addEventListener('playing', () => {
  if (!playback?.ready || playback.failed || video.paused) return;
  clearTimeout(playback.timer);
  playback.timer = playback.deadline = undefined;
  playback.played = true;
  playerStage.classList.add('has-frame');
  setPlayerState('playing', '');
});
video.addEventListener('play', () => {
  if (!playback || playback.failed) return;
  playback.pausedOnLoad = false;
  updatePrebuffer(false);
  saveProgress(true);
});
video.addEventListener('waiting', () => {
  const current = playback;
  if (!current?.played || current.failed || video.paused) return;
  setPlayerState('buffering', '正在缓冲…');
  if (current.stream.original && !current.timer) {
    current.timer = setTimeout(() => playbackFailed(current, '原画持续缓冲。可以重试或更换线路。'), 18000);
  }
});
video.addEventListener('pause', () => {
  if (video.paused) saveProgress(true);
  if (!playback?.played || playback.failed || !video.paused) return;
  clearTimeout(playback.timer);
  playback.timer = undefined;
  if (playerStage.dataset.state === 'buffering') setPlayerState('playing', '');
});
video.addEventListener('error', () => {
  if (playback && video.error) playbackFailed(playback, '视频无法播放。可以重试或更换线路。');
});
video.addEventListener('timeupdate', () => saveProgress());
video.addEventListener('progress', showBufferedSeconds);
video.addEventListener('seeked', () => {
  showBufferedSeconds();
  saveProgress(true);
});
video.addEventListener('ended', () => saveProgress(true));
window.addEventListener('pagehide', () => saveProgress(true));
document.addEventListener('visibilitychange', () => { if (document.hidden) saveProgress(true); });
speed.addEventListener('change', () => {
  const rate = Number(speed.value);
  resetPlayerControls();
  preferredRate = rate;
  save('speed', preferredRate);
  video.defaultPlaybackRate = rate;
  video.playbackRate = rate;
});
prebuffer.addEventListener('click', () => {
  const current = playback;
  if (!current?.ready || current.failed) return;
  if (current.prebuffering || video.ended) {
    requestPlay(current, current.attempt);
    return;
  }
  resetPlayerControls();
  clearTimeout(current.timer);
  current.timer = current.deadline = undefined;
  video.preload = 'auto';
  video.pause();
  updatePrebuffer(true);
  saveProgress(true);
});
video.addEventListener('ratechange', () => {
  if (!playback?.ready) return;
  const rate = String(video.playbackRate);
  speed.querySelector('[data-current]')?.remove();
  if (![...speed.options].some(option => option.value === rate)) {
    const option = new Option(video.playbackRate.toLocaleString(undefined, { maximumFractionDigits: 2 }) + '×', rate);
    option.dataset.current = '';
    option.disabled = true;
    speed.add(option);
  }
  speed.value = rate;
});
playerArt.addEventListener('load', () => { playerArt.hidden = !playerArt.naturalWidth; });
playerArt.addEventListener('error', () => { playerArt.hidden = true; });

playerDialog.addEventListener('close', () => {
  if (playerDialog.open) return;
  playerRequest?.abort();
  resetVideo();
  playerSession = undefined;
  writePlayerSession();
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
categoryToggle.addEventListener('click', () => {
  categoriesExpanded = !categoriesExpanded;
  updateCategoryDisclosure();
});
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

const restoredPlayer = readPlayerSession();
await loadSources();
if (!playerDialog.open && restoredPlayer?.item?.title) {
  const { item, sourceId } = restoredPlayer;
  const source = sources().find(entry => entry.id === sourceId);
  if (source) void openTitle(source, item, { restored: restoredPlayer });
  else if (!sourceId && httpUrl(item.url)) openDirect(item.title, item.url, item, restoredPlayer);
  else {
    showPlayer(item.title);
    setPlayerState('error', '暂时无法恢复该片源。请在片库搜索同名影片。');
    playerSession = restoredPlayer;
    writePlayerSession();
  }
}

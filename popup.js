const extensionVersion = chrome.runtime.getManifest?.().version;
if (extensionVersion) document.querySelector('.header-sub').textContent = 'v' + extensionVersion;

let allResults = [];
let textResultsByPanel = { scan: [], url: [] };
let currentPanel = 'scan';
let scanPollTimer = null;
let recoverScan = false;
let scanVersion = 0;
let searchVersion = 0;
let searchLoading = false;
// Filtering keeps the original objects, including separate rows with the same ASIN.
const uncheckedSearchRows = new Set();
let lastScanRenderKey = '';
let lastScanStart;
// Image state
let imgData = { mainImages: [], aplusImages: [], asin: '' };
let selectedMainIdxs = new Set();
let selectedAplusIdxs = new Set();
let currentSubTab = 'main';
// Search results state
let openSearchTabs = [];
let selectedSearchTabIds = new Set();
let hasInitializedSearchTabs = false;
let searchRawItems = [];
let searchVisibleItems = [];
let searchExtractMode = 'both'; // 'both' | 'title' | 'asin'
let searchIncludeSponsored = true;
let searchDedupeAsin = true;
let searchLastMeta = { tabs: [], error: null };

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

let noticeTimer = null;
function showNotice(message) {
  const bar = document.getElementById('popup-notice');
  const text = document.getElementById('popup-notice-text');
  if (!bar || !text) return;
  text.textContent = String(message || '操作失败，请重试');
  bar.classList.add('visible');
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(clearNotice, 6000);
}
function clearNotice() {
  const bar = document.getElementById('popup-notice');
  if (bar) bar.classList.remove('visible');
  if (noticeTimer) { clearTimeout(noticeTimer); noticeTimer = null; }
}
const noticeCloseBtn = document.getElementById('popup-notice-close');
if (noticeCloseBtn) noticeCloseBtn.addEventListener('click', clearNotice);

async function sendBackgroundMessage(message) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (error) {
    if (!/Receiving end does not exist/i.test(error.message || '')) throw error;
    await new Promise(resolve => setTimeout(resolve, 150));
    try {
      return await chrome.runtime.sendMessage(message);
    } catch (retryError) {
      if (/Receiving end does not exist/i.test(retryError.message || '')) {
        throw new Error('后台服务未启动，请在 chrome://extensions 中重新加载此扩展后重试');
      }
      throw retryError;
    }
  }
}

// ── Top tab switching ─────────────────────────────────────────────
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    clearNotice();
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    currentPanel = btn.dataset.tab;
    allResults = textResultsByPanel[currentPanel] || [];
    document.getElementById(`panel-${currentPanel}`).classList.add('active');
    if (currentPanel === 'search') {
      refreshOpenSearchTabs();
    }
    updateBottomBar();
  });
});

restoreOpenTabsScanState();
restoreSearchScanState();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes['amazonExtractor.openTabsScan']) {
    applyOpenTabsScanState(changes['amazonExtractor.openTabsScan'].newValue);
  }
});

// ── Image sub-tabs ────────────────────────────────────────────────
document.querySelectorAll('.sub-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.sub-tab').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.img-section').forEach(s => s.classList.remove('active'));
    btn.classList.add('active');
    currentSubTab = btn.dataset.sub;
    document.getElementById(`section-${currentSubTab}`).classList.add('active');
    updateImgBottomBar();
  });
});

// ── Scan open tabs (text) ─────────────────────────────────────────
document.getElementById('btn-scan').addEventListener('click', () => scanOpenTabs('text'));
document.getElementById('btn-scan-asin').addEventListener('click', () => scanOpenTabs('asin'));

async function scanOpenTabs(mode) {
  clearNotice();
  setLoading('scan', true);
  ++scanVersion;
  if (recoverScan) {
    try {
      const state = await sendBackgroundMessage({ action: 'getOpenTabsScanState' });
      if (!state?.status) throw new Error();
      applyOpenTabsScanState(state);
    } catch (_) {
      if (recoverScan) offerScanRecovery();
    }
    return;
  }
  clearResults('scan');
  lastScanRenderKey = '';
  document.getElementById('empty-scan').style.display = 'none';
  try {
    const version = scanVersion;
    const state = await sendBackgroundMessage({ action: 'startOpenTabsScan', mode });
    // A URL-only scan may have already finished via storage.onChanged.
    if (version !== scanVersion) return;
    if (state && state.error && !state.status) {
      applyOpenTabsScanState({ status: 'error', error: state.error, results: [] });
      return;
    }
    applyOpenTabsScanState(state);
  } catch (e) {
    stopScanPolling();
    setLoading('scan', false);
    showNotice('提取失败：' + e.message);
  }
}

// ── URL extraction (text) ─────────────────────────────────────────
const asinSite = document.getElementById('asin-site');
const imageSite = document.getElementById('img-site');
for (const pattern of chrome.runtime.getManifest?.().host_permissions || []) {
  const domain = pattern.match(/^\*:\/\/\*\.(amazon\.[a-z.]+)\/\*$/)?.[1];
  if (domain && domain !== 'amazon.com') {
    for (const select of [asinSite, imageSite]) select.add(new Option(domain, domain));
  }
}

function parseProductInput(raw, domain = 'amazon.com') {
  const input = raw.replace(/(^|[\s,;，；、])ASIN\s*[:：]\s*/gi, '$1');
  // A tracking query can contain commas. Split there only before another product.
  const separator = /[\s，；、]+|[,;](?=https?:\/\/|(?:www\.)?amazon\.|[a-z0-9]{10}(?:[,;\s，；、]|$))/i;
  const parts = input.split(separator).flatMap(item => item.includes('?') ? [item] : item.split(/[,;]/));
  return parts.filter(Boolean).map(value => {
    if (/^[a-z0-9]{10}$/i.test(value)) return `https://www.${domain}/dp/${value.toUpperCase()}`;
    if (/^(?:www\.)?amazon\.[a-z.]+\//i.test(value)) return 'https://' + value;
    return value;
  });
}

document.getElementById('btn-extract-url').addEventListener('click', () => extractInput('text'));
document.getElementById('btn-url-asin').addEventListener('click', () => extractInput('asin'));

async function extractInput(mode) {
  clearNotice();
  const raw = document.getElementById('url-input').value.trim();
  const urls = parseProductInput(raw, asinSite.value);
  if (!urls.length) { showNotice('请输入亚马逊商品链接或 ASIN'); return; }

  setLoading('url', true);
  clearResults('url');

  const pw = document.getElementById('progress-url');
  const pt = document.getElementById('progress-text-url');
  const pf = document.getElementById('progress-fill-url');
  pw.style.display = 'block';

  if (mode === 'asin') {
    try {
      const rows = await sendBackgroundMessage({ action: 'extractFromUrls', urls, mode });
      if (!Array.isArray(rows)) throw Error(rows?.error || '后台返回结果为空');
      pt.textContent = `去重后共 ${rows.filter(r => r.asin).length} 个 ASIN`;
      pf.style.width = '100%';
      renderResults('url', rows);
    } catch (e) {
      pw.style.display = 'none';
      showNotice('提取失败：' + e.message);
    } finally {
      setLoading('url', false);
    }
    return;
  }

  const results = [];
  for (let i = 0; i < urls.length; i++) {
    pt.textContent = `正在提取 ${i + 1}/${urls.length}，请保持弹窗打开`;
    pf.style.width = `${Math.round((i / urls.length) * 100)}%`;
    try {
      const res = await sendBackgroundMessage({ action: 'extractFromUrls', urls: [urls[i]], mode: 'text' });
      if (Array.isArray(res) && res[0]) results.push(res[0]);
      else results.push({ url: urls[i], error: (res && res.error) || '后台返回结果为空', title: '', bullets: [] });
    } catch (e) {
      results.push({ url: urls[i], error: e.message, title: '', bullets: [] });
    }
    pf.style.width = `${Math.round(((i + 1) / urls.length) * 100)}%`;
  }
  try {
    pt.textContent = `${scanSummary(results)}，共 ${results.length} 条`;
    renderResults('url', results);
  } finally {
    setLoading('url', false);
  }
}

// ── Images: both sources feed the same per-product image grids ──────────────
const imageInput = document.getElementById('img-input');
const imagePicker = document.getElementById('img-product');
const imageStatus = document.getElementById('img-status');
const imageResults = [];
document.getElementById('btn-scan-images').addEventListener('click', () => extractImages(false));
document.getElementById('btn-input-images').addEventListener('click', () => extractImages(true));
imagePicker.addEventListener('change', () => {
  imgData.selection = { main: new Set(selectedMainIdxs), aplus: new Set(selectedAplusIdxs), tab: currentSubTab };
  showImageProduct(imageResults[imagePicker.selectedIndex]);
});

async function extractImages(fromInput) {
  clearNotice();
  const urls = fromInput ? [...new Set(parseProductInput(imageInput.value.trim(), imageSite.value)
    .map(url => url.replace(/^detail\.1688\.com\//i, 'https://detail.1688.com/')))] : [null];
  if (!urls.length) {
    showNotice('请粘贴商品链接或输入 10 位 ASIN');
    imageInput.focus();
    return;
  }
  setImgLoading(true, fromInput);
  imageResults.length = 0;
  imagePicker.replaceChildren();
  imagePicker.hidden = true;
  imageStatus.textContent = '';
  resetImageGrids();
  try {
    const isOffer = url => /^https?:\/\/detail\.1688\.com\/offer\/\d+\.html\/?(?:[?#]|$)/i.test(url);
    // Optional host access must be requested during the button's user gesture.
    let offerError = '';
    if (urls.some(isOffer)) {
      try {
        const allowed = await chrome.permissions.request({ origins: ['https://detail.1688.com/*'] });
        if (!allowed) offerError = '未授权 1688 详情页访问，可打开商品后使用「提取当前页图片」';
      } catch (e) {
        offerError = '无法申请 1688 详情页权限：' + e.message;
      }
    }
    let displayed = false;
    const blockedSites = new Set();
    for (const [index, url] of urls.entries()) {
      if (fromInput) document.getElementById('btn-input-images').textContent =
        `提取中 ${index + 1}/${urls.length} · 请保持打开`;
      let data;
      try {
        const host = url?.match(/^https?:\/\/(?:www\.)?([^/]+)/i)?.[1].toLowerCase();
        if (host && blockedSites.has(host)) throw Error('该站点需要验证，已跳过本次请求');
        if (isOffer(url) && offerError) throw Error(offerError);
        data = await sendBackgroundMessage(fromInput
          ? { action: 'extractImagesFromUrl', url }
          : { action: 'extractImagesFromActiveTab' });
        if (host && data?.blocked) blockedSites.add(host);
        if (!data || data.error) throw Error(data?.error || '后台返回结果为空');
      } catch (e) {
        data = { error: e.message };
      }
      const mainImages = data.mainImages || [];
      const aplusImages = data.detailImages || data.aplusImages || [];
      const site = (data.url || url || '').match(/^https?:\/\/(?:www\.)?([^/]+)/i)?.[1];
      const label = data.offerId ? `1688 · ${data.offerId}`
        : data.asin ? `${site || 'Amazon'} · ${data.asin}` : truncate(url, 40) || '当前页';
      const summary = data.error ? '提取失败' : `${mainImages.length + aplusImages.length} 张` +
        (data.videos?.length ? ` · ${data.videos.length} 段视频` : '');
      imageResults.push({ ...data, mainImages, aplusImages, label });
      imagePicker.add(new Option(`${index + 1}. ${label} · ${summary}`, String(index)));
      // Show the first usable gallery immediately. Later completions must not
      // reset the user's selected product or checkboxes.
      if (!displayed && (!data.error || index === urls.length - 1)) {
        imagePicker.selectedIndex = data.error ? 0 : index;
        imagePicker.hidden = urls.length < 2;
        showImageProduct(imageResults[imagePicker.selectedIndex]);
        displayed = true;
      }
    }
    const failed = imageResults.filter(item => item.error).length;
    if (failed && imageResults.length > 1) showNotice(`${failed} 件提取失败，可切换商品查看原因`);
  } catch (e) { showNotice('提取失败：' + e.message); }
  finally { setImgLoading(false); }
}

function showImageProduct(data) {
  imgData = data;
  imageStatus.textContent = data.error || (imagePicker.hidden ? data.label : '');
  document.getElementById('main-name').textContent = data.offerId ? '主图 / 规格图' : '主图 / 副图';
  document.getElementById('aplus-name').textContent = data.offerId ? '详情图' : 'A+ 图片';
  document.getElementById('main-hint').textContent = data.error ? '请检查商品链接或 ASIN 后重试' : '未找到商品主图';
  document.getElementById('aplus-hint').textContent = data.offerId
    ? '未找到详情图，请展开商品详情后重新提取' : '未找到 A+ 图片';
  renderImageGrid('main', data.mainImages, data.selection?.main);
  renderImageGrid('aplus', data.aplusImages, data.selection?.aplus);
  renderVideos(data);
  const tab = data.selection?.tab || (data.mainImages.length || data.error ? 'main' : data.aplusImages.length ? 'aplus' : 'video');
  document.querySelector(`.sub-tab[data-sub="${tab}"]`).click();
}

function renderVideos(data) {
  const videos = data.videos || [];
  const list = document.getElementById('video-list');
  document.querySelector('[data-sub="video"]').hidden = !!data.offerId;
  document.getElementById('video-count').textContent = videos.length ? `(${videos.length})` : '';
  list.replaceChildren();
  list.scrollTop = 0;
  if (!videos.length) {
    const message = document.createElement('div');
    message.className = 'img-empty';
    message.textContent = data.asin ? '本页未提供可提取的主图、A+ 或评论视频' : '提取后可查看 Amazon 商品视频';
    list.append(message);
    return;
  }
  const groups = { gallery: '主图 / 副图', aplus: 'A+ / 商品介绍', review: '买家评论' };
  function action(label, fn) {
    const button = document.createElement('button');
    button.className = 'btn-sm';
    button.textContent = label;
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        button.textContent = await fn(button);
        setTimeout(() => { button.textContent = label; button.disabled = false; }, 1500);
      } catch (e) {
        button.textContent = label;
        button.disabled = false;
        showNotice(e.message);
      }
    });
    return button;
  }
  const copy = async urls => {
    if (!await copyText(urls.join('\n'))) throw Error('复制失败，请检查剪贴板权限');
    return '已复制';
  };
  const tools = document.createElement('div');
  tools.className = 'video-tools';
  const hint = document.createElement('span');
  hint.className = 'video-hint';
  hint.textContent = videos.some(v => v.format === 'm3u8')
    ? 'M3U8 可保存为 TS，下载时请保持弹窗打开。' : '仅显示本页提供的视频。';
  tools.append(hint, action('复制全部链接', () => copy(videos.map(v => v.url))));
  list.append(tools);
  for (const [source, name] of Object.entries(groups)) {
    const group = videos.filter(video => video.source === source);
    if (!group.length) continue;
    const heading = document.createElement('h3');
    heading.className = 'video-group';
    heading.textContent = `${name} · ${group.length}`;
    list.append(heading);
    group.forEach((video, index) => {
      const row = document.createElement('div');
      row.className = 'video-item';
      if (video.poster) {
        const poster = document.createElement('img');
        poster.alt = '';
        poster.loading = 'lazy';
        poster.referrerPolicy = 'no-referrer';
        poster.src = video.poster;
        poster.addEventListener('error', () => poster.remove());
        row.append(poster);
      }
      const info = document.createElement('div');
      const title = document.createElement('p');
      title.textContent = title.title = video.title || `${name}视频 ${index + 1}`;
      const details = document.createElement('small');
      details.textContent = [video.format.toUpperCase(), video.duration].filter(Boolean).join(' · ');
      info.append(title, details);
      row.append(info, action('复制链接', () => copy([video.url])));
      if (video.format === 'm3u8') {
        row.append(action('下载 TS', async button => {
          button.textContent = '准备中';
          const blob = await loadHlsVideo(video.url, (done, total) => {
            button.textContent = `${done}/${total}`;
          });
          const url = URL.createObjectURL(blob);
          try {
            const filename = `Amazon_${data.asin}/video_${source}_${String(index + 1).padStart(2, '0')}.ts`;
            const id = await chrome.downloads.download({url, filename, saveAs: false});
            if (!Number.isInteger(id) || id < 0) throw Error('无法启动视频下载');
            return '已发起';
          } finally {
            setTimeout(() => URL.revokeObjectURL(url), 60000);
          }
        }));
      } else {
        row.append(action('下载', async () => {
          const reply = await sendBackgroundMessage({
            action: 'downloadVideo', asin: data.asin, source, index: index + 1, url: video.url
          });
          if (!reply?.downloaded) throw Error(reply?.error || '无法启动视频下载');
          return '已发起';
        }));
      }
      list.append(row);
    });
  }
}

function renderImageGrid(type, urls, previous) {
  const grid = document.getElementById(`grid-${type}`);
  const empty = document.getElementById(`empty-${type}`);
  const labelWrap = document.getElementById(`${type}-label`);
  const labelText = document.getElementById(`${type}-label-text`);
  const selectedSet = type === 'main' ? selectedMainIdxs : selectedAplusIdxs;

  grid.innerHTML = '';
  grid.parentElement.scrollTop = 0;
  selectedSet.clear();
  document.getElementById(`${type}-count`).textContent = urls.length ? `(${urls.length})` : '';

  if (!urls.length) {
    empty.style.display = 'block';
    labelWrap.style.display = 'none';
    updateImgBottomBar();
    return;
  }

  empty.style.display = 'none';
  labelWrap.style.display = 'flex';
  labelText.textContent = `${document.getElementById(`${type}-name`).textContent} 共 ${urls.length} 张`;

  urls.forEach((url, idx) => {
    const tile = document.createElement('div');
    const checked = !previous || previous.has(idx);
    tile.className = checked ? 'img-tile selected' : 'img-tile';
    tile.dataset.idx = idx;
    tile.dataset.url = url;
    if (checked) selectedSet.add(idx);

    tile.innerHTML = `
      <img src="${escapeHtml(url)}" loading="lazy">
      <div class="tile-check">${checked ? '✓' : ''}</div>
      <div class="tile-idx">${idx + 1}</div>
    `;
    const imgEl = tile.querySelector('img');
    if (imgEl) {
      imgEl.addEventListener('error', () => { tile.style.opacity = '0.3'; });
    }

    tile.addEventListener('click', () => {
      if (selectedSet.has(idx)) {
        selectedSet.delete(idx);
        tile.classList.remove('selected');
        tile.querySelector('.tile-check').textContent = '';
      } else {
        selectedSet.add(idx);
        tile.classList.add('selected');
        tile.querySelector('.tile-check').textContent = '✓';
      }
      updateImgBottomBar();
    });

    grid.appendChild(tile);
  });

  updateImgBottomBar();
}

async function restoreOpenTabsScanState() {
  const version = scanVersion;
  try {
    const state = await sendBackgroundMessage({ action: 'getOpenTabsScanState' });
    if (version === scanVersion) applyOpenTabsScanState(state);
  } catch (_) {}
}

function applyOpenTabsScanState(state) {
  if (!state) return;
  ++scanVersion;
  recoverScan = false;
  if (state.error && !state.status) {
    state = { ...state, status: 'error', results: Array.isArray(state.results) ? state.results : [] };
  }

  const results = Array.isArray(state.results) ? state.results : [];
  const progress = document.getElementById('progress-scan');
  const text = document.getElementById('progress-text-scan');
  const fill = document.getElementById('progress-fill-scan');
  const empty = document.getElementById('empty-scan');
  const renderKey = `${state.startedAt}|${state.status || ''}|${state.completed || 0}|${state.total || 0}|${results.length}|${state.updatedAt || ''}|${state.error || ''}`;

  if (results.length && renderKey !== lastScanRenderKey) {
    renderResults('scan', results, state.startedAt === lastScanStart);
    empty.style.display = 'none';
  }
  if (!results.length && textResultsByPanel.scan.length) clearResults('scan');
  lastScanStart = state.startedAt;
  lastScanRenderKey = renderKey;

  if (state.status === 'running') {
    startScanPolling();
    setLoading('scan', true);
    progress.style.display = 'block';
    const total = state.total || 0;
    const completed = state.completed || results.length;
    const skippedText = state.skippedUnavailable ? `，已跳过 ${state.skippedUnavailable} 个休眠/未就绪页` : '';
    text.textContent = total ? `后台扫描中 ${completed}/${total}${skippedText}...` : `正在查找已打开的商品页${skippedText}...`;
    fill.style.width = total ? `${Math.round((completed / total) * 100)}%` : '10%';
    return;
  }

  stopScanPolling();
  setLoading('scan', false);

  if (state.status === 'done') {
    const skippedText = state.skippedUnavailable ? `，跳过 ${state.skippedUnavailable} 个休眠/未就绪页` : '';
    progress.style.display = state.total || state.skippedUnavailable ? 'block' : 'none';
    text.textContent = `${scanSummary(results)}，共 ${state.total || results.length} 条${skippedText}`;
    fill.style.width = '100%';
    if (!results.length) empty.style.display = 'flex';
  } else if (state.status === 'error') {
    progress.style.display = 'block';
    text.textContent = `扫描失败：${state.error || '未知错误'}`;
    fill.style.width = '100%';
  } else if (!results.length) {
    progress.style.display = 'none';
  }
}

function offerScanRecovery() {
  stopScanPolling();
  recoverScan = true;
  setLoading('scan', false);
  document.getElementById('btn-scan-asin').disabled = true;
  document.getElementById('scan-label').textContent = '重新获取扫描进度';
  document.getElementById('progress-text-scan').textContent = '暂时无法获取进度，后台扫描可能仍在运行。';
}

function startScanPolling() {
  if (scanPollTimer) return;
  let pending = false, failures = 0;
  const timer = setInterval(async () => {
    if (pending || timer !== scanPollTimer) return;
    const version = scanVersion;
    pending = true;
    try {
      const state = await sendBackgroundMessage({ action: 'getOpenTabsScanState' });
      if (!state?.status) throw new Error('未收到扫描状态');
      failures = 0;
      if (timer === scanPollTimer && version === scanVersion) applyOpenTabsScanState(state);
    } catch (_) {
      if (version !== scanVersion) failures = 0;
      else if (timer === scanPollTimer && ++failures >= 3) offerScanRecovery();
    } finally {
      pending = false;
    }
  }, 700);
  scanPollTimer = timer;
}

function stopScanPolling() {
  if (!scanPollTimer) return;
  clearInterval(scanPollTimer);
  scanPollTimer = null;
}

function resetImageGrids() {
  renderVideos({});
  document.getElementById('main-name').textContent = '主图 / 副图';
  document.getElementById('aplus-name').textContent = 'A+ / 详情图';
  ['main', 'aplus'].forEach(type => {
    document.getElementById(`${type}-hint`).textContent = '点击上方按钮提取图片';
    document.getElementById(`grid-${type}`).innerHTML = '';
    document.getElementById(`empty-${type}`).style.display = 'block';
    document.getElementById(`${type}-label`).style.display = 'none';
    document.getElementById(`${type}-count`).textContent = '';
  });
  selectedMainIdxs.clear();
  selectedAplusIdxs.clear();
  imgData = { mainImages: [], aplusImages: [], asin: '' };
  updateImgBottomBar();
}

// Select all / deselect buttons
['main', 'aplus'].forEach(type => {
  const selectedSet = type === 'main' ? selectedMainIdxs : selectedAplusIdxs;
  document.getElementById(`${type}-select-all`).addEventListener('click', () => {
    document.querySelectorAll(`#grid-${type} .img-tile`).forEach(tile => {
      const idx = parseInt(tile.dataset.idx);
      selectedSet.add(idx);
      tile.classList.add('selected');
      tile.querySelector('.tile-check').textContent = '✓';
    });
    updateImgBottomBar();
  });
  document.getElementById(`${type}-deselect`).addEventListener('click', () => {
    document.querySelectorAll(`#grid-${type} .img-tile`).forEach(tile => {
      const idx = parseInt(tile.dataset.idx);
      selectedSet.delete(idx);
      tile.classList.remove('selected');
      tile.querySelector('.tile-check').textContent = '';
    });
    updateImgBottomBar();
  });
});

// ── Download images ───────────────────────────────────────────────
document.getElementById('btn-download-imgs').addEventListener('click', async () => {
  clearNotice();
  const { urls, prefix } = getSelectedImageUrls();
  if (!urls.length) { showNotice('请先选择图片'); return; }

  const btn = document.getElementById('btn-download-imgs');
  btn.disabled = true;
  btn.textContent = `⬇ 下载中 (${urls.length})...`;

  try {
    const res = await sendBackgroundMessage({
      action: 'downloadImages',
      urls,
      asin: imgData.asin || '',
      offerId: imgData.offerId,
      prefix
    });
    if (res.error) throw Error(res.error);
    btn.textContent = res.failed ? `已发起 ${res.downloaded}/${res.attempted}，失败 ${res.failed}` : `✓ 已发起 ${res.downloaded} 个下载`;
    setTimeout(() => {
      btn.disabled = false;
      btn.innerHTML = '⬇ 下载选中图片';
    }, 2500);
  } catch (e) {
    showNotice('下载失败：' + e.message);
    btn.disabled = false;
    btn.innerHTML = '⬇ 下载选中图片';
  }
});

// ── Copy image URLs ───────────────────────────────────────────────
document.getElementById('btn-copy-img-url').addEventListener('click', async () => {
  clearNotice();
  const { urls } = getSelectedImageUrls();
  if (!urls.length) { showNotice('请先选择图片'); return; }
  if (!await copyText(urls.join('\n'))) {
    showNotice('复制失败，请检查剪贴板权限后重试');
    return;
  }
  const btn = document.getElementById('btn-copy-img-url');
  btn.textContent = '✓ 已复制';
  setTimeout(() => { btn.textContent = '复制链接'; }, 2000);
});

function getSelectedImageUrls() {
  if (currentSubTab === 'video') return { urls: [] };
  const isMain = currentSubTab === 'main';
  const selectedSet = isMain ? selectedMainIdxs : selectedAplusIdxs;
  const allUrls = isMain ? imgData.mainImages : imgData.aplusImages;
  const prefix = isMain ? 'main' : (imgData.offerId ? 'detail' : 'aplus');
  const urls = Array.from(selectedSet).sort((a, b) => a - b).map(i => allUrls[i]).filter(Boolean);
  return { urls, prefix };
}

function updateImgBottomBar() {
  const bar = document.getElementById('img-bottom-bar');
  const countEl = document.getElementById('img-sel-count');
  const content = document.querySelector('.content');
  const selectedSet = currentSubTab === 'main' ? selectedMainIdxs : selectedAplusIdxs;
  const n = currentSubTab === 'video' ? 0 : selectedSet.size;
  if (n > 0 && currentPanel === 'images') {
    bar.classList.add('visible');
    content.classList.add('has-bottom-bar');
    countEl.textContent = `已选 ${n} 张`;
  } else {
    bar.classList.remove('visible');
    if (currentPanel === 'images') content.classList.remove('has-bottom-bar');
  }
}

// ── Text results rendering ────────────────────────────────────────
function getItemHighlights(item) {
  return Array.isArray(item.itemHighlights)
    ? item.itemHighlights.filter(value => typeof value === 'string' && value.trim())
    : [];
}

function renderResults(panel, results, preserve = false) {
  // Parallel tabs finish out of order. A row index or ASIN alone is not unique.
  const key = item => item.tabId ?? item.url ?? item.asin;
  const previous = new Map();
  if (preserve) {
    document.querySelectorAll('#results-scan .product-card').forEach((card, idx) => {
      previous.set(key(textResultsByPanel.scan[idx]), card);
    });
  }
  results = (results || []).map(item => Array.isArray(item.bullets) ? item : { ...item, bullets: [] });
  textResultsByPanel[panel] = results;
  if (currentPanel === panel) allResults = textResultsByPanel[panel];

  const wrap = document.getElementById(`results-${panel}`);
  wrap.innerHTML = '';
  wrap.style.display = 'flex';

  const hasResult = item => !item.error && (item.asinOnly ? item.asin : item.title);
  const successCount = results.filter(hasResult).length;
  const header = document.createElement('div');
  header.className = 'results-header';
  header.innerHTML = `
    <span class="results-count">共 ${results.length} 条 · ${successCount} 成功</span>
    <div class="results-actions">
      <button class="btn-sm" id="sel-all-${panel}">全选</button>
      <button class="btn-sm" id="desel-${panel}">取消</button>
    </div>
  `;
  wrap.appendChild(header);

  header.querySelector(`#sel-all-${panel}`).addEventListener('click', () => {
    wrap.querySelectorAll('.card-checkbox').forEach(cb => { if (!cb.disabled) cb.checked = true; });
    wrap.querySelectorAll('.product-card:not(.error-card)').forEach(c => c.classList.add('selected'));
    updateBottomBar();
  });
  header.querySelector(`#desel-${panel}`).addEventListener('click', () => {
    wrap.querySelectorAll('.card-checkbox').forEach(cb => cb.checked = false);
    wrap.querySelectorAll('.product-card').forEach(c => c.classList.remove('selected'));
    updateBottomBar();
  });

  results.forEach((item, idx) => {
    // Completed rows never change during the same scan. Keep their details and checkboxes.
    const existing = previous.get(key(item));
    if (existing) {
      previous.delete(key(item));
      existing.querySelector('.card-checkbox').dataset.idx = idx;
      wrap.appendChild(existing);
      return;
    }
    const card = document.createElement('div');
    card.className = 'product-card' + (item.error ? ' error-card' : '');
    const hasData = hasResult(item);
    const highlights = getItemHighlights(item);
    const hasDetails = item.bullets.length || highlights.length;
    card.innerHTML = `
      <div class="card-header">
        <input type="checkbox" class="card-checkbox" ${hasData ? 'checked' : 'disabled'} data-idx="${idx}">
        <div class="card-title">${
          item.error
            ? `<span style="color:#6b7585;font-size:11px;">${escapeHtml(truncate(item.url, 50))}</span>`
            : item.asinOnly ? escapeHtml(item.asin) : `Item Name: ${escapeHtml(item.itemName || item.title)}`
        }</div>
        ${item.asin && !item.asinOnly ? `<span class="card-asin">${escapeHtml(item.asin)}</span>` : ''}
        ${hasData && hasDetails ? `<button class="toggle-btn">详情 ▾</button>` : ''}
      </div>
      ${item.error ? `<div class="card-error">⚠ ${escapeHtml(item.error)}</div>` : ''}
      ${hasData && hasDetails ? `
        <div class="card-bullets">
          ${highlights.length ? `<div class="detail-label">Item Highlights</div>${highlights.map(b => `<p class="item-highlight">${escapeHtml(b)}</p>`).join('')}` : ''}
          <div class="detail-label">五点描述</div>
          ${item.bullets.slice(0, 8).map(b => `<div class="bullet-item"><span>${escapeHtml(b)}</span></div>`).join('')}
        </div>` : ''}
    `;
    if (hasData) card.classList.add('selected');

    const toggleBtn = card.querySelector('.toggle-btn');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', e => {
        e.stopPropagation();
        const bw = card.querySelector('.card-bullets');
        const open = bw.classList.toggle('open');
        toggleBtn.textContent = open ? '详情 ▴' : '详情 ▾';
        if (open) {
          requestAnimationFrame(() => {
            bw.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          });
        }
      });
    }
    const cb = card.querySelector('.card-checkbox');
    if (cb) {
      cb.addEventListener('change', () => {
        card.classList.toggle('selected', cb.checked);
        updateBottomBar();
      });
      card.querySelector('.card-header').addEventListener('click', e => {
        if (cb.disabled || e.target === cb || (toggleBtn && toggleBtn.contains(e.target))) return;
        cb.checked = !cb.checked;
        card.classList.toggle('selected', cb.checked);
        updateBottomBar();
      });
    }
    wrap.appendChild(card);
  });
  const spacer = document.createElement('div');
  spacer.className = 'results-tail-spacer';
  wrap.appendChild(spacer);
  updateBottomBar();
}

// ── Copy text ─────────────────────────────────────────────────────
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    try {
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      return document.execCommand('copy') === true;
    } catch {
      return false;
    } finally {
      ta.remove();
    }
  }
}

document.getElementById('copy-btn').addEventListener('click', async () => {
  clearNotice();
  const format = document.getElementById('format-select').value;
  const items = getSelectedTextItems();
  if (!items.length) { showNotice('请至少选择一条商品'); return; }

  const text = formatOutput(items, format);
  if (format === 'asin_only' && !text) { showNotice('所选商品没有可复制的 ASIN'); return; }
  if (!text.trim()) return;
  if (!await copyText(text)) {
    showNotice('复制失败，请检查剪贴板权限后重试');
    return;
  }
  const btn = document.getElementById('copy-btn');
  const label = document.getElementById('copy-label');
  btn.classList.add('copied');
  const count = format === 'asin_only' ? text.split('\n').length : items.length;
  label.textContent = `✓ 已复制 (${count})`;
  setTimeout(() => { btn.classList.remove('copied'); updateBottomBar(); }, 2000);
});

function formatOutput(items, format) {
  if (format === 'asin_only') {
    const asins = items.map(item => String(item.asin || '').trim().toUpperCase());
    return [...new Set(asins.filter(asin => /^[A-Z0-9]{10}$/.test(asin)))].join('\n');
  }
  if (format === 'json') {
    return JSON.stringify(items.map(i => {
      const highlights = getItemHighlights(i);
      return {
        asin: i.asin || '', url: i.url || '', itemName: i.itemName || i.title || '',
        ...(highlights.length ? { itemHighlights: highlights } : {}), bullets: i.bullets
      };
    }), null, 2);
  }
  if (format === 'simple') {
    return items.map((item, i) => {
      const highlights = getItemHighlights(item);
      const lines = [`[产品${i+1}]`, `Item Name: ${item.itemName || item.title}`];
      if (highlights.length) lines.push('', 'Item Highlights:', '', highlights.join('\n\n'));
      lines.push('', '五点描述:', '');
      item.bullets.forEach((b, j) => lines.push(`${j+1}. ${b}`));
      return lines.join('\n');
    }).join('\n\n---\n\n');
  }
  if (format === 'title_highlights') {
    return items.map((item, i) => {
      const sections = [
        `## 产品${i+1}${item.asin ? ` [ASIN: ${item.asin}]` : ''}`,
        `**Item Name:** ${item.itemName || item.title}`
      ];
      const highlights = getItemHighlights(item);
      if (highlights.length) sections.push('**Item Highlights:**', ...highlights);
      return sections.join('\n\n');
    }).join('\n\n');
  }
  if (format === 'title_only') {
    return items.map((item, i) => `${i+1}. ${item.itemName || item.title}`).join('\n');
  }
  if (format === 'highlights_only') {
    return items.map(item => getItemHighlights(item).join('\n')).filter(Boolean).join('\n\n');
  }
  if (format === 'bullets_only') {
    return items.map((item, i) => {
      const lines = [`[产品${i+1}]${item.asin ? ' '+item.asin : ''}`];
      item.bullets.forEach((b, j) => lines.push(`${j+1}. ${b}`));
      return lines.join('\n');
    }).join('\n\n---\n\n');
  }
  // structured
  const header = `以下是 ${items.length} 款竞品的标题和卖点，请分析并参考：\n\n`;
  return header + items.map((item, i) => {
    const bullets = item.bullets.length
      ? item.bullets.map((b, j) => `${j+1}. ${b}`).join('\n')
      : '（五点描述未获取）';
    const highlights = getItemHighlights(item).join('\n\n');
    const highlightSection = highlights ? `\n\n**Item Highlights:**\n\n${highlights}` : '';
    return `## 产品${i+1}${item.asin ? ` [ASIN: ${item.asin}]` : ''}\n\n**Item Name:** ${item.itemName || item.title}${highlightSection}\n\n**五点描述：**\n\n${bullets}`;
  }).join('\n\n');
}

// ── Helpers ───────────────────────────────────────────────────────
function getSelectedTextItems() {
  const wrap = document.getElementById(`results-${currentPanel}`);
  if (!wrap) return [];
  const panelResults = textResultsByPanel[currentPanel] || [];
  return Array.from(wrap.querySelectorAll('.card-checkbox:checked'))
    .map(cb => panelResults[parseInt(cb.dataset.idx)]).filter(Boolean);
}

function updateBottomBar() {
  const bar = document.getElementById('bottom-bar');
  const imgBar = document.getElementById('img-bottom-bar');
  const searchBar = document.getElementById('search-bottom-bar');
  const content = document.querySelector('.content');
  if (currentPanel === 'images') {
    bar.classList.remove('visible');
    if (searchBar) searchBar.classList.remove('visible');
    updateImgBottomBar();
    return;
  }
  if (currentPanel === 'search') {
    bar.classList.remove('visible');
    imgBar.classList.remove('visible');
    updateSearchBottomBar();
    return;
  }
  imgBar.classList.remove('visible');
  if (searchBar) searchBar.classList.remove('visible');
  const items = getSelectedTextItems();
  const format = document.getElementById('format-select');
  const asinOnly = Boolean(textResultsByPanel[currentPanel]?.[0]?.asinOnly);
  if (asinOnly && !format.disabled) {
    format.dataset.previous = format.value;
    format.value = 'asin_only';
    format.disabled = true;
  } else if (!asinOnly && format.disabled) {
    format.disabled = false;
    format.value = format.dataset.previous || 'structured';
  }
  const label = document.getElementById('copy-label');
  if (items.length > 0) {
    bar.classList.add('visible');
    content.classList.add('has-bottom-bar');
    label.textContent = `📋 复制 (${items.length})`;
  } else {
    bar.classList.remove('visible');
    content.classList.remove('has-bottom-bar');
  }
}

// ── Search results panel ──────────────────────────────────────────

const SEARCH_DEFAULT_FORMAT_BY_MODE = {
  both: 'title_asin_tsv',
  title: 'title_only',
  asin: 'asin_only_lines'
};

document.querySelectorAll('#search-mode-pills .mode-pill').forEach(btn => {
  btn.addEventListener('click', () => {
    setSearchExtractMode(btn.dataset.searchMode || 'both');
  });
});

function setSearchExtractMode(mode) {
  if (!['both', 'title', 'asin'].includes(mode)) mode = 'both';
  searchExtractMode = mode;
  document.querySelectorAll('#search-mode-pills .mode-pill').forEach(b => {
    b.classList.toggle('active', b.dataset.searchMode === mode);
  });
  const formatSelect = document.getElementById('search-format-select');
  if (formatSelect && SEARCH_DEFAULT_FORMAT_BY_MODE[mode]) {
    formatSelect.value = SEARCH_DEFAULT_FORMAT_BY_MODE[mode];
  }
  if (searchRawItems.length) {
    renderSearchResults();
  } else {
    updateSearchBottomBar();
  }
}

document.getElementById('search-include-sponsored').addEventListener('change', e => {
  searchIncludeSponsored = e.target.checked;
  if (searchRawItems.length) renderSearchResults();
});

document.getElementById('search-dedupe-asin').addEventListener('change', e => {
  searchDedupeAsin = e.target.checked;
  if (searchRawItems.length) renderSearchResults();
});

document.getElementById('search-tabs-refresh').addEventListener('click', () => {
  refreshOpenSearchTabs();
});

document.getElementById('search-tabs-all').addEventListener('click', () => {
  openSearchTabs.forEach(tab => {
    if (tab.ready) selectedSearchTabIds.add(tab.id);
  });
  hasInitializedSearchTabs = true;
  renderSearchTabList();
});

document.getElementById('search-tabs-none').addEventListener('click', () => {
  selectedSearchTabIds.clear();
  hasInitializedSearchTabs = true;
  renderSearchTabList();
});

document.getElementById('btn-scan-search').addEventListener('click', async () => {
  clearNotice();
  const tabIds = openSearchTabs
    .filter(tab => tab.ready && selectedSearchTabIds.has(tab.id))
    .map(tab => tab.id);
  if (!tabIds.length) {
    showNotice('请先勾选至少一个已就绪的亚马逊搜索结果标签页');
    return;
  }

  if (searchLoading) return;
  const version = ++searchVersion;
  setSearchLoading(true);
  searchRawItems = [];
  searchVisibleItems = [];
  uncheckedSearchRows.clear();
  const results = document.getElementById('results-search');
  results.replaceChildren();
  results.style.display = 'none';
  updateSearchBottomBar();
  const progress = document.getElementById('progress-search');
  const progressText = document.getElementById('progress-text-search');
  const progressFill = document.getElementById('progress-fill-search');
  const empty = document.getElementById('empty-search');
  empty.style.display = 'none';
  progress.style.display = 'block';
  progressText.textContent = `正在扫描 ${tabIds.length} 个搜索结果页...`;
  progressFill.style.width = '35%';

  try {
    const state = await sendBackgroundMessage({ action: 'scanSearchTabs', tabIds });
    if (version !== searchVersion) return;
    if (!state || !['done', 'error'].includes(state.status)) throw Error('未收到有效扫描结果');
    applySearchScanState(state);
  } catch (e) {
    if (version !== searchVersion) return;
    progressText.textContent = `扫描失败：${e.message}`;
    progressFill.style.width = '100%';
    showNotice('提取失败：' + e.message);
  } finally {
    if (version === searchVersion) setSearchLoading(false);
  }
});

document.getElementById('search-copy-btn').addEventListener('click', async () => {
  clearNotice();
  const format = document.getElementById('search-format-select').value;
  const items = getSelectedSearchItems();
  if (!items.length) { showNotice('请至少选择一条搜索结果'); return; }

  const text = formatSearchOutput(items, format);
  if (!text.trim()) return;
  if (!await copyText(text)) {
    showNotice('复制失败，请检查剪贴板权限后重试');
    return;
  }
  const btn = document.getElementById('search-copy-btn');
  const label = document.getElementById('search-copy-label');
  btn.classList.add('copied');
  label.textContent = `✓ 已复制 (${items.length})`;
  setTimeout(() => {
    btn.classList.remove('copied');
    updateSearchBottomBar();
  }, 2000);
});

async function refreshOpenSearchTabs() {
  try {
    const res = await sendBackgroundMessage({ action: 'listOpenSearchTabs' });
    const tabs = Array.isArray(res && res.tabs) ? res.tabs : [];
    const availableIds = new Set(tabs.filter(t => t.ready).map(t => t.id));

    if (!hasInitializedSearchTabs) {
      selectedSearchTabIds.clear();
      const activeReady = tabs.find(t => t.active && t.ready);
      const readyTabs = tabs.filter(t => t.ready);
      if (activeReady) {
        selectedSearchTabIds.add(activeReady.id);
      } else if (readyTabs.length === 1) {
        selectedSearchTabIds.add(readyTabs[0].id);
      }
      hasInitializedSearchTabs = true;
    } else {
      for (const id of Array.from(selectedSearchTabIds)) {
        if (!availableIds.has(id)) selectedSearchTabIds.delete(id);
      }
    }

    openSearchTabs = tabs;
    renderSearchTabList();
  } catch (_) {}
}

function renderSearchTabList() {
  const list = document.getElementById('search-tabs-list');
  const summary = document.getElementById('search-tabs-summary');
  const scanBtn = document.getElementById('btn-scan-search');
  if (!list || !summary) return;

  const readyCount = openSearchTabs.filter(t => t.ready).length;
  const checkedCount = openSearchTabs.filter(t => t.ready && selectedSearchTabIds.has(t.id)).length;
  summary.textContent = `已开搜索页 (${openSearchTabs.length}) · 已选 ${checkedCount}`;

  if (!openSearchTabs.length) {
    list.innerHTML = '<div class="search-tabs-empty">未检测到已打开的亚马逊搜索结果页（如 amazon.com/s?k=...）</div>';
    if (scanBtn) scanBtn.disabled = true;
    return;
  }

  list.innerHTML = '';
  openSearchTabs.forEach(tab => {
    const row = document.createElement('label');
    row.className = 'search-tab-row' + (tab.ready ? '' : ' disabled');
    const isChecked = tab.ready && selectedSearchTabIds.has(tab.id);
    const labelText = tab.query || truncate(tab.title || tab.url, 36);
    const statusTag = tab.ready
      ? `${tab.host || 'amazon'}${tab.page > 1 ? ` · P${tab.page}` : ''}`
      : (tab.discarded || tab.frozen ? '休眠' : '加载中');

    row.innerHTML = `
      <input type="checkbox" class="search-tab-checkbox" value="${tab.id}" ${isChecked ? 'checked' : ''} ${tab.ready ? '' : 'disabled'}>
      ${tab.active ? '<span class="search-tab-badge">当前</span>' : ''}
      <span class="search-tab-name" title="${escapeHtml(tab.url)}">${escapeHtml(labelText)}</span>
      <span class="search-tab-meta">${escapeHtml(statusTag)}</span>
    `;

    const cb = row.querySelector('input');
    cb.addEventListener('change', () => {
      if (cb.checked) selectedSearchTabIds.add(tab.id);
      else selectedSearchTabIds.delete(tab.id);
      const nextChecked = openSearchTabs.filter(t => t.ready && selectedSearchTabIds.has(t.id)).length;
      summary.textContent = `已开搜索页 (${openSearchTabs.length}) · 已选 ${nextChecked}`;
      if (scanBtn) scanBtn.disabled = searchLoading || nextChecked === 0;
    });

    list.appendChild(row);
  });

  if (scanBtn) scanBtn.disabled = searchLoading || readyCount === 0 || checkedCount === 0;
}

async function restoreSearchScanState() {
  const version = searchVersion;
  try {
    const state = await sendBackgroundMessage({ action: 'getSearchScanState' });
    if (!searchLoading && version === searchVersion && state && state.status && state.status !== 'idle') {
      applySearchScanState(state);
    }
  } catch (_) {}
}

function scanSummary(tabs) {
  const partial = tabs.filter(tab => tab.error && tab.count);
  if (partial.length) return '部分结果已跳过：' + [...new Set(tabs.filter(t => t.error).map(t => t.error))].join('；');
  const failed = tabs.filter(tab => tab.error).length;
  return failed ? '扫描结束，成功 ' + (tabs.length - failed) + ' 页，失败 ' + failed + ' 页' : '✓ 完成';
}

function applySearchScanState(state) {
  if (!state) return;
  uncheckedSearchRows.clear();
  searchRawItems = Array.isArray(state.items) ? state.items : [];
  searchLastMeta = {
    tabs: Array.isArray(state.tabs) ? state.tabs : [],
    error: state.error || null
  };

  const progress = document.getElementById('progress-search');
  const progressText = document.getElementById('progress-text-search');
  const progressFill = document.getElementById('progress-fill-search');
  const empty = document.getElementById('empty-search');
  const emptyText = document.getElementById('empty-search-text');

  if (state.status === 'error' && !searchRawItems.length) {
    progress.style.display = 'block';
    progressText.textContent = `${searchLastMeta.tabs.some(t => t.error) ? scanSummary(searchLastMeta.tabs) : '扫描失败'}：${state.error || '未知错误'}`;
    progressFill.style.width = '100%';
    document.getElementById('results-search').style.display = 'none';
    emptyText.textContent = state.error || '未提取到搜索结果';
    empty.style.display = 'flex';
    searchVisibleItems = [];
    updateSearchBottomBar();
    return;
  }

  if (searchRawItems.length) {
    const queries = Array.from(new Set(searchLastMeta.tabs.map(t => t.query).filter(Boolean)));
    const querySuffix = queries.length ? `（${truncate(queries.join(' / '), 34)}）` : '';
    const spCount = searchRawItems.filter(i => i.isSponsored).length;
    progress.style.display = 'block';
    progressText.textContent = `${scanSummary(searchLastMeta.tabs)}，共扫到 ${searchRawItems.length} 条${spCount ? `（含 ${spCount} 条广告）` : ''}${querySuffix}`;
    progressFill.style.width = '100%';
    renderSearchResults();
  } else if (state.status === 'done') {
    progress.style.display = 'block';
    progressText.textContent = '✓ 扫描完成，共 0 条';
    progressFill.style.width = '100%';
    document.getElementById('results-search').style.display = 'none';
    emptyText.textContent = '未检测到搜索结果商品';
    empty.style.display = 'flex';
    searchVisibleItems = [];
    updateSearchBottomBar();
  }
}

function filterSearchItems(rawItems, options = {}) {
  const {
    includeSponsored = true,
    dedupeAsin = true,
    mode = 'both'
  } = options;
  const list = Array.isArray(rawItems) ? rawItems : [];
  const afterSponsored = includeSponsored ? list : list.filter(item => !item.isSponsored);
  const afterMode = afterSponsored.filter(item => {
    if (mode === 'asin') return Boolean(item && item.asin);
    if (mode === 'title') return Boolean(item && item.title);
    return Boolean(item && (item.asin || item.title));
  });
  if (!dedupeAsin) return afterMode;

  const seenAsins = new Set();
  return afterMode.filter(item => {
    const asin = (item && item.asin ? String(item.asin).trim().toUpperCase() : '');
    if (!asin) return true;
    if (seenAsins.has(asin)) return false;
    seenAsins.add(asin);
    return true;
  });
}

function renderSearchResults() {
  const wrap = document.getElementById('results-search');
  const empty = document.getElementById('empty-search');
  const emptyText = document.getElementById('empty-search-text');

  searchVisibleItems = filterSearchItems(searchRawItems, {
    includeSponsored: searchIncludeSponsored,
    dedupeAsin: searchDedupeAsin,
    mode: searchExtractMode
  });

  wrap.innerHTML = '';
  if (!searchVisibleItems.length) {
    wrap.style.display = 'none';
    emptyText.textContent = searchRawItems.length
      ? '当前筛选/模式下无符合条件的商品'
      : '未检测到搜索结果商品';
    empty.style.display = 'flex';
    updateSearchBottomBar();
    return;
  }

  empty.style.display = 'none';
  wrap.style.display = 'flex';

  const header = document.createElement('div');
  header.className = 'results-header';
  const filteredNote = searchVisibleItems.length !== searchRawItems.length
    ? ` / 共扫 ${searchRawItems.length} 条`
    : '';
  header.innerHTML = `
    <span class="results-count">显示 ${searchVisibleItems.length} 条${filteredNote}</span>
    <div class="results-actions">
      <button class="btn-sm" id="sel-all-search">全选</button>
      <button class="btn-sm" id="desel-search">取消</button>
    </div>
  `;
  wrap.appendChild(header);

  header.querySelector('#sel-all-search').addEventListener('click', () => {
    searchVisibleItems.forEach(item => uncheckedSearchRows.delete(item));
    wrap.querySelectorAll('.search-item-checkbox').forEach(cb => { cb.checked = true; });
    wrap.querySelectorAll('.search-card').forEach(c => c.classList.add('selected'));
    updateSearchBottomBar();
  });
  header.querySelector('#desel-search').addEventListener('click', () => {
    searchVisibleItems.forEach(item => uncheckedSearchRows.add(item));
    wrap.querySelectorAll('.search-item-checkbox').forEach(cb => { cb.checked = false; });
    wrap.querySelectorAll('.search-card').forEach(c => c.classList.remove('selected'));
    updateSearchBottomBar();
  });

  searchVisibleItems.forEach((item, idx) => {
    const card = document.createElement('div');
    card.className = 'search-card selected';
    const highlights = getItemHighlights(item);
    const spHtml = item.isSponsored ? '<span class="sp-badge">SP</span>' : '';
    const asinHtml = item.asin ? `<span class="search-asin-pill">${escapeHtml(item.asin)}</span>` : '';

    let bodyHtml = '';
    if (searchExtractMode === 'asin') {
      bodyHtml = `
        <div class="search-meta-line">${asinHtml}${spHtml}</div>
        ${item.title ? `<div class="search-title-muted">${escapeHtml(item.title)}</div>` : ''}
      `;
    } else if (searchExtractMode === 'title') {
      bodyHtml = `
        ${spHtml ? `<div class="search-meta-line">${spHtml}</div>` : ''}
        <div class="search-title-text">${escapeHtml(item.title)}</div>
        ${highlights.length ? `<div class="search-sub-highlight">${escapeHtml(highlights.join(' · '))}</div>` : ''}
      `;
    } else {
      bodyHtml = `
        <div class="search-meta-line">${asinHtml}${spHtml}</div>
        ${item.title ? `<div class="search-title-text">${escapeHtml(item.title)}</div>` : ''}
        ${highlights.length ? `<div class="search-sub-highlight">${escapeHtml(highlights.join(' · '))}</div>` : ''}
      `;
    }

    card.innerHTML = `
      <div class="search-card-header">
        <input type="checkbox" class="card-checkbox search-item-checkbox" checked data-idx="${idx}">
        <span class="search-rank">#${idx + 1}</span>
        <div class="search-body">${bodyHtml}</div>
      </div>
    `;

    const cb = card.querySelector('.search-item-checkbox');
    cb.checked = !uncheckedSearchRows.has(item);
    card.classList.toggle('selected', cb.checked);
    cb.addEventListener('change', () => {
      if (cb.checked) uncheckedSearchRows.delete(item);
      else uncheckedSearchRows.add(item);
      card.classList.toggle('selected', cb.checked);
      updateSearchBottomBar();
    });
    card.querySelector('.search-card-header').addEventListener('click', e => {
      if (e.target === cb) return;
      cb.checked = !cb.checked;
      cb.dispatchEvent(new Event('change'));
    });

    wrap.appendChild(card);
  });

  const spacer = document.createElement('div');
  spacer.className = 'results-tail-spacer';
  wrap.appendChild(spacer);
  updateSearchBottomBar();
}

function getSelectedSearchItems() {
  const wrap = document.getElementById('results-search');
  if (!wrap) return [];
  return Array.from(wrap.querySelectorAll('.search-item-checkbox:checked'))
    .map(cb => searchVisibleItems[parseInt(cb.dataset.idx, 10)])
    .filter(Boolean);
}

function formatSearchOutput(items, format) {
  const list = Array.isArray(items) ? items : [];
  if (format === 'json') {
    return JSON.stringify(list.map(i => {
      const highlights = getItemHighlights(i);
      return {
        position: i.position || 0,
        asin: i.asin || '',
        title: i.title || '',
        ...(highlights.length ? { itemHighlights: highlights } : {}),
        sponsored: Boolean(i.isSponsored),
        url: i.url || ''
      };
    }), null, 2);
  }
  if (format === 'title_asin_tsv') {
    return list.map(i => `${i.asin || ''}\t${i.title || ''}`).join('\n');
  }
  if (format === 'title_asin_list') {
    return list
      .map((i, idx) => `${idx + 1}. ${i.asin ? `[${i.asin}] ` : ''}${i.title || ''}`.trim())
      .join('\n');
  }
  if (format === 'title_only') {
    return list.map(i => i.title || '').filter(Boolean).join('\n');
  }
  if (format === 'title_only_numbered') {
    return list
      .map(i => i.title || '')
      .filter(Boolean)
      .map((title, idx) => `${idx + 1}. ${title}`)
      .join('\n');
  }
  if (format === 'asin_only_lines') {
    return list.map(i => i.asin || '').filter(Boolean).join('\n');
  }
  if (format === 'asin_only_comma') {
    return list.map(i => i.asin || '').filter(Boolean).join(',');
  }
  return list.map(i => `${i.asin || ''}\t${i.title || ''}`).join('\n');
}

function updateSearchBottomBar() {
  const bar = document.getElementById('search-bottom-bar');
  const content = document.querySelector('.content');
  const label = document.getElementById('search-copy-label');
  if (!bar || !label) return;
  const items = getSelectedSearchItems();
  if (currentPanel === 'search' && items.length > 0) {
    bar.classList.add('visible');
    content.classList.add('has-bottom-bar');
    label.textContent = `📋 复制 (${items.length})`;
  } else {
    bar.classList.remove('visible');
    if (currentPanel === 'search') content.classList.remove('has-bottom-bar');
  }
}

function setSearchLoading(loading) {
  document.getElementById('spinner-search').style.display = loading ? 'block' : 'none';
  searchLoading = loading;
  document.getElementById('btn-scan-search').disabled = loading ||
    !openSearchTabs.some(t => t.ready && selectedSearchTabIds.has(t.id));
  document.getElementById('search-scan-label').textContent = loading ? '扫描中...' : '🔎 扫描选中搜索页';
}

function setLoading(panel, loading) {
  const isUrl = panel === 'url';
  const spinnerId = isUrl ? 'spinner-url' : 'spinner-scan';
  const btnId = isUrl ? 'btn-extract-url' : 'btn-scan';
  const labelId = isUrl ? 'url-label' : 'scan-label';
  document.getElementById(spinnerId).style.display = loading ? 'block' : 'none';
  document.getElementById(btnId).disabled = loading;
  document.getElementById(isUrl ? 'btn-url-asin' : 'btn-scan-asin').disabled = loading;
  if (isUrl) asinSite.disabled = loading;
  document.getElementById(labelId).textContent = loading
    ? '提取中...'
    : (isUrl ? '⚡ 开始提取' : '🔍 扫描已开标签页');
}

function setImgLoading(loading, fromInput = false) {
  document.getElementById('spinner-img').style.display = loading && !fromInput ? 'block' : 'none';
  document.getElementById('btn-scan-images').disabled = loading;
  document.getElementById('btn-input-images').disabled = loading;
  imageSite.disabled = imageInput.disabled = loading;
  document.getElementById('img-label').textContent = loading && !fromInput ? '提取中...' : '提取当前页';
  document.getElementById('btn-input-images').textContent = loading && fromInput ? '提取中...' : '按链接 / ASIN 提取';
}

function clearResults(panel) {
  const wrap = document.getElementById(`results-${panel}`);
  wrap.innerHTML = '';
  wrap.style.display = 'none';
  textResultsByPanel[panel] = [];
  if (currentPanel === panel) allResults = [];
  updateBottomBar();
}

function truncate(str, max) {
  return str && str.length > max ? str.slice(0, max) + '...' : str;
}

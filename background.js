// background.js — service worker

const OPEN_TABS_SCAN_KEY = 'amazonExtractor.openTabsScan';
const SEARCH_SCAN_KEY = 'amazonExtractor.searchScan';
const TAB_EXTRACTION_TIMEOUT_MS = 10000;
let openTabsScanPromise = null;
let scanStateWriteChain = Promise.resolve();
const tabInjectionLocks = new Map();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  let task;
  if (msg.action === "startOpenTabsScan") {
    task = startOpenTabsScan();
  } else if (msg.action === "getOpenTabsScanState") {
    task = getOpenTabsScanState();
  } else if (msg.action === "listOpenSearchTabs") {
    task = listOpenSearchTabs();
  } else if (msg.action === "scanSearchTabs") {
    task = scanSearchTabs(msg.tabIds);
  } else if (msg.action === "getSearchScanState") {
    task = getSearchScanState();
  } else if (msg.action === "extractFromUrls") {
    task = extractFromUrls(msg.urls, msg.mode || 'text');
  } else if (msg.action === "extractFromOpenTabs") {
    task = extractFromOpenTabs(msg.mode || 'text');
  } else if (msg.action === "extractImagesFromActiveTab") {
    task = extractImagesFromActiveTab();
  } else if (msg.action === "downloadImages") {
    task = downloadImages(msg.urls, msg.asin, msg.prefix);
  } else {
    return false;
  }

  Promise.resolve(task).then(sendResponse).catch(error => {
    console.error(`Message handler failed (${msg.action}):`, error);
    sendResponse({ error: error && error.message ? error.message : String(error) });
  });
  return true;
});

let scanStarting = null;
function startOpenTabsScan() {
  if (scanStarting) return scanStarting;
  if (openTabsScanPromise) return getOpenTabsScanState();
  scanStarting = initializeScan().finally(() => { scanStarting = null; });
  return scanStarting;
}

async function initializeScan() {
  const initial = {
    status: 'running',
    type: 'open_tabs',
    total: 0,
    completed: 0,
    skippedUnavailable: 0,
    results: [],
    startedAt: Date.now(),
    updatedAt: Date.now(),
    error: null
  };
  await setOpenTabsScanState(initial);

  openTabsScanPromise = runOpenTabsScanJob()
    .catch(async e => {
      const failed = {
        ...(await getOpenTabsScanState()),
        status: 'error',
        error: e.message,
        updatedAt: Date.now()
      };
      await setOpenTabsScanState(failed);
    })
    .finally(() => { openTabsScanPromise = null; });

  return initial;
}

async function getOpenTabsScanState() {
  if (scanStarting) return scanStarting;
  const data = await chrome.storage.local.get(OPEN_TABS_SCAN_KEY);
  const state = data[OPEN_TABS_SCAN_KEY];
  // A service-worker restart destroys the in-memory job promise. Do not leave
  // the popup permanently attached to a persisted "running" state.
  if (state && state.status === 'running' && !openTabsScanPromise && !scanStarting) {
    const interrupted = {
      ...state,
      status: 'error',
      error: '上次扫描已中断，请重新扫描',
      updatedAt: Date.now()
    };
    await setOpenTabsScanState(interrupted);
    return interrupted;
  }
  return state || {
    status: 'idle',
    type: 'open_tabs',
    total: 0,
    completed: 0,
    skippedUnavailable: 0,
    results: [],
    error: null
  };
}

function setOpenTabsScanState(state) {
  const write = scanStateWriteChain.then(() =>
    chrome.storage.local.set({ [OPEN_TABS_SCAN_KEY]: state })
  );
  scanStateWriteChain = write.catch(() => {});
  return write;
}

async function runOpenTabsScanJob() {
  const tabs = await chrome.tabs.query({});
  const amazonProductTabs = tabs.filter(tab => tab.url && isAmazonProductUrl(tab.url));
  const amazonTabs = amazonProductTabs.filter(isTabReadyForScan);
  const skippedUnavailable = amazonProductTabs.length - amazonTabs.length;
  const results = new Array(amazonTabs.length);
  const startedAt = Date.now();

  await setOpenTabsScanState({
    status: amazonTabs.length ? 'running' : 'done',
    type: 'open_tabs',
    total: amazonTabs.length,
    completed: 0,
    skippedUnavailable,
    results: [],
    startedAt,
    updatedAt: Date.now(),
    error: null
  });

  if (!amazonTabs.length) return [];

  // Discarded, frozen and still-loading tabs are intentionally excluded. Scanning
  // must never wake a page or wait indefinitely for a tab that is not ready.
  await runWithConcurrency(amazonTabs, 3, async (tab, index) => {
    const data = await withTimeout(
      job => extractOpenTabTextFast(tab, job),
      TAB_EXTRACTION_TIMEOUT_MS,
      `提取超时（${TAB_EXTRACTION_TIMEOUT_MS / 1000} 秒），已跳过`
    );
    results[index] = normalizeOpenTabResult(data, tab);
    const compactResults = results.filter(Boolean);
    await setOpenTabsScanState({
      status: compactResults.length === amazonTabs.length ? 'done' : 'running',
      type: 'open_tabs',
      total: amazonTabs.length,
      completed: compactResults.length,
      skippedUnavailable,
      results: compactResults,
      startedAt,
      updatedAt: Date.now(),
      error: null
    });
  });

  // The last progress update already persisted the complete result.
  return results;
}

// ── Search results: manual tab discovery & scan ──────────────────────────────
async function listOpenSearchTabs() {
  const [tabs, activeTabs] = await Promise.all([
    chrome.tabs.query({}),
    chrome.tabs.query({ active: true, lastFocusedWindow: true })
  ]);
  const activeTabId = activeTabs && activeTabs[0] ? activeTabs[0].id : null;
  const searchTabs = tabs
    .filter(tab => tab.url && isAmazonSearchUrl(tab.url))
    .map(tab => describeSearchTab(tab, activeTabId))
    .sort((a, b) => Number(b.active) - Number(a.active));
  return { tabs: searchTabs };
}

async function getSearchScanState() {
  const data = await chrome.storage.local.get(SEARCH_SCAN_KEY);
  return data[SEARCH_SCAN_KEY] || {
    status: 'idle',
    tabs: [],
    items: [],
    error: null,
    updatedAt: null
  };
}

let searchGeneration = 0;
let searchWrite = Promise.resolve();

async function scanSearchTabs(tabIds) {
  const requestedIds = Array.isArray(tabIds)
    ? Array.from(new Set(tabIds.map(id => Number(id)).filter(Number.isInteger)))
    : [];
  if (!requestedIds.length) {
    return {
      status: 'error',
      tabs: [],
      items: [],
      error: '请至少选择一个亚马逊搜索结果标签页',
      updatedAt: Date.now()
    };
  }

  const generation = ++searchGeneration;
  const perTabResults = new Array(requestedIds.length);
  await runWithConcurrency(requestedIds, 3, async (tabId, index) => {
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (_) {
      perTabResults[index] = {
        tabId,
        url: '',
        query: '',
        page: 1,
        host: '',
        items: [],
        error: '标签页已关闭或不可访问'
      };
      return;
    }

    const meta = describeSearchTab(tab, null);
    if (!isAmazonSearchUrl(tab.url)) {
      perTabResults[index] = {
        tabId: tab.id,
        url: tab.url || '',
        query: meta.query,
        page: meta.page,
        host: meta.host,
        items: [],
        error: '该标签页已离开亚马逊搜索结果页'
      };
      return;
    }

    if (!isTabReadyForScan(tab)) {
      perTabResults[index] = {
        tabId: tab.id,
        url: tab.url || '',
        query: meta.query,
        page: meta.page,
        host: meta.host,
        items: [],
        error: tab.discarded || tab.frozen ? '休眠或冻结标签页已跳过' : '标签页尚未加载完成，已跳过'
      };
      return;
    }

    const data = await withTimeout(
      job => injectAndExtract(tab.id, 'search', job),
      TAB_EXTRACTION_TIMEOUT_MS,
      `提取超时（${TAB_EXTRACTION_TIMEOUT_MS / 1000} 秒），已跳过`
    );

    if (data?.items?.length && data.url?.split('#')[0] !== tab.url.split('#')[0]) {
      perTabResults[index] = {
        tabId: tab.id, url: tab.url, query: meta.query, page: meta.page, host: meta.host,
        items: [], error: '扫描期间页面已变化，请刷新搜索页列表后重试'
      };
      return;
    }
    const rawItems = Array.isArray(data && data.items) ? data.items : [];
    const normalizedItems = rawItems.map(item => ({
      position: item.position || 0,
      asin: item.asin || '',
      title: item.title || '',
      itemHighlights: Array.isArray(item.itemHighlights) ? item.itemHighlights : [],
      isSponsored: Boolean(item.isSponsored),
      url: item.url || '',
      sourceTabId: tab.id,
      sourceQuery: (data && data.query) || meta.query || '',
      sourcePage: (data && data.page) || meta.page || 1,
      sourceHost: meta.host || '',
      sourceUrl: (data && data.url) || tab.url || ''
    }));

    perTabResults[index] = {
      tabId: tab.id,
      url: (data && data.url) || tab.url || '',
      query: (data && data.query) || meta.query || '',
      page: (data && data.page) || meta.page || 1,
      host: meta.host || '',
      count: normalizedItems.length,
      items: normalizedItems,
      error: (data && data.error) || null
    };
  });

  const tabsSummary = perTabResults.filter(Boolean);
  const allItems = tabsSummary.flatMap(entry => entry.items || []);
  const tabErrors = tabsSummary.filter(entry => entry.error).map(entry => entry.error);
  const state = {
    status: allItems.length ? 'done' : (tabErrors.length ? 'error' : 'done'),
    tabs: tabsSummary.map(({ items, ...summary }) => summary),
    items: allItems,
    error: allItems.length ? null : (tabErrors[0] || '未检测到搜索结果商品'),
    updatedAt: Date.now()
  };

  const write = searchWrite.then(async () => {
    if (generation === searchGeneration) {
      await chrome.storage.local.set({ [SEARCH_SCAN_KEY]: state });
    }
  });
  searchWrite = write.catch(() => {});
  await write;
  return state;
}

function describeSearchTab(tab, activeTabId) {
  let query = '';
  let page = 1;
  let host = '';
  try {
    const u = new URL(tab.url);
    host = u.hostname.replace(/^www\./i, '');
    query = (u.searchParams.get('k') || u.searchParams.get('field-keywords') || '').trim();
    page = parseInt(u.searchParams.get('page'), 10) || 1;
  } catch (_) {}
  return {
    id: tab.id,
    url: tab.url || '',
    title: tab.title || '',
    host,
    query,
    page,
    active: tab.id === activeTabId,
    ready: isTabReadyForScan(tab),
    status: tab.status || '',
    discarded: Boolean(tab.discarded),
    frozen: Boolean(tab.frozen)
  };
}

// ── Text: scan open tabs ─────────────────────────────────────────────────────
async function extractFromOpenTabs(mode = 'text') {
  try {
    const tabs = await chrome.tabs.query({});
    const amazonTabs = tabs.filter(
      tab => tab.url && isAmazonProductUrl(tab.url) && isTabReadyForScan(tab)
    );
    const results = new Array(amazonTabs.length);
    await runWithConcurrency(amazonTabs, 3, async (tab, index) => {
      const data = mode === 'text'
        ? await extractOpenTabTextFast(tab)
        : await injectAndExtract(tab.id, mode, null, { url: tab.url });
      results[index] = normalizeOpenTabResult(data, tab);
    });
    return results.filter(Boolean);
  } catch (e) {
    console.error("extractFromOpenTabs error:", e);
  }
  return [];
}

// ── Text: extract from URL list ──────────────────────────────────────────────
async function extractFromUrls(urls, mode = 'text') {
  const results = [];
  for (const url of urls) {
    if (!isAmazonProductUrl(url)) {
      results.push({ url, error: "非亚马逊商品链接，已跳过", title: "", bullets: [] });
      continue;
    }
    let tab = null;
    try {
      tab = await chrome.tabs.create({ url, active: false });
      await waitForTabLoad(tab.id);
      const data = mode === 'text'
        ? await extractOpenTabTextFast({ id: tab.id, url })
        : await injectAndExtract(tab.id, mode, null, { url });
      results.push({ url, title: '', bullets: [], ...data, source: 'url_input' });
    } catch (e) {
      results.push({ url, error: e.message, title: "", bullets: [] });
    } finally {
      if (tab) { try { await chrome.tabs.remove(tab.id); } catch (_) {} }
    }
  }
  return results;
}

// ── Images: extract from the currently active/focused tab ───────────────────
async function extractImagesFromActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab) return { error: '未找到活动标签页', mainImages: [], aplusImages: [] };
    if (!isAmazonProductUrl(tab.url)) {
      return { error: '当前标签页不是亚马逊商品页面', mainImages: [], aplusImages: [] };
    }
    const current = await ensureTabReady(tab.id);
    if (!sameProductUrl(tab.url, current.url)) throw Error(PAGE_CHANGED);
    const product = { url: tab.url };
    // A+ content is lazy-loaded; scroll to trigger it, then restore scroll position.
    let savedScroll = null;
    try {
      const [pos] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const prev = { x: window.scrollX, y: window.scrollY };
          window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' });
          return prev;
        }
      });
      product.documentId = pos?.documentId;
      savedScroll = pos && pos.result ? pos.result : null;
      await sleep(1200);
      const data = await withTimeout(
        job => injectAndExtract(tab.id, 'images', job, product),
        TAB_EXTRACTION_TIMEOUT_MS,
        `提取超时（${TAB_EXTRACTION_TIMEOUT_MS / 1000} 秒），请重试`
      );
      return data;
    } finally {
      if (savedScroll) {
        try {
          await chrome.scripting.executeScript({
            target: scriptTarget(tab.id, product.documentId),
            func: (x, y) => window.scrollTo({ left: x, top: y, behavior: 'instant' }),
            args: [savedScroll.x, savedScroll.y]
          });
        } catch (_) {}
      }
    }
  } catch (e) {
    return { error: e.message, mainImages: [], aplusImages: [] };
  }
}

// ── Download images to disk ──────────────────────────────────────────────────
function inferImageExtension(url) {
  try {
    const pathname = new URL(url, 'https://m.media-amazon.com').pathname;
    const match = pathname.match(/\.([a-z0-9]{2,5})$/i);
    if (match) return match[1].toLowerCase();
  } catch (_) {}
  return 'jpg';
}

async function downloadImages(urls, asin, prefix) {
  const folder = asin ? `Amazon_${asin}` : 'Amazon_images';
  let attempted = 0, downloaded = 0;
  for (const url of urls) {
    attempted++;
    try {
      const ext = inferImageExtension(url);
      const filename = `${folder}/${prefix}_${String(attempted).padStart(2, '0')}.${ext}`;
      const id = await chrome.downloads.download({ url, filename, saveAs: false });
      if (!Number.isInteger(id) || id < 0) throw Error("Missing download ID");
      downloaded++;
      await sleep(200); // slight throttle
    } catch (e) {
      console.error('Download error:', e, url);
    }
  }
  return { attempted, downloaded, failed: attempted - downloaded };
}

// ── Core injection ───────────────────────────────────────────────────────────
function withTabLock(tabId, fn) {
  const prev = tabInjectionLocks.get(tabId) || Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = next.finally(() => {
    if (tabInjectionLocks.get(tabId) === cleanup) tabInjectionLocks.delete(tabId);
  });
  tabInjectionLocks.set(tabId, cleanup);
  return next;
}

const PAGE_CHANGED = '扫描期间商品页已变化，请重新提取';
function scriptTarget(tabId, documentId) {
  return documentId ? { tabId, documentIds: [documentId] } : { tabId };
}

async function injectAndExtract(tabId, mode = 'text', job, product) {
  return withTabLock(tabId, async () => {
    try {
      const current = await ensureTabReady(tabId);
      if (product?.url && !sameProductUrl(product.url, current.url)) return { error: PAGE_CHANGED };
      if (expired(job)) return;
      // Inject mode flag first
      const injection = await chrome.scripting.executeScript({
        target: scriptTarget(tabId, product?.documentId),
        func: (m) => { window.__amazonExtractMode = m; },
        args: [mode]
      });
      if (expired(job)) return;
      const documentId = injection?.[0]?.documentId ?? product?.documentId;
      if (product) product.documentId = documentId;
      const res = await chrome.scripting.executeScript({
        target: scriptTarget(tabId, documentId),
        files: ['content.js']
      });
      const data = res?.[0]?.result;
      if (product?.url && data?.url && !sameProductUrl(product.url, data.url))
        return { error: PAGE_CHANGED };
      if (res?.[0]) return data || { error: '提取结果为空' };
      return { error: '注入失败' };
    } catch (e) {
      return { error: `注入错误: ${e.message}` };
    }
  });
}

// ── Helpers ──────────────────────────────────────────────────────────────────
async function extractOpenTabTextFast(tab, job) {
  const product = { url: tab.url };
  const data = await injectAndExtract(tab.id, 'text', job, product);
  if (expired(job) || !needsTextRetry(data)) return data;
  await prepareTextPage(tab.id, job?.deadline, product.documentId);
  if (expired(job)) return data;
  await sleep(350);
  if (expired(job)) return data;
  const retry = await injectAndExtract(tab.id, 'text', job, product);
  if (data?.asin && retry?.asin && data.asin !== retry.asin) return { error: PAGE_CHANGED };
  return retry;
}

function needsTextRetry(data) {
  if (!data) return true;
  if (data.error && !data.asin) return false;
  if (data.itemName && data.itemHighlights && data.itemHighlights.length) return false;
  if (data.error && !data.title && (!data.bullets || data.bullets.length === 0)) return true;
  return !data.bullets || data.bullets.length === 0;
}

function normalizeOpenTabResult(data, tab) {
  const result = data || { error: '提取结果为空' };
  return {
    ...result,
    url: result.url || tab.url || '',
    title: result.itemName || result.title || '',
    itemName: result.itemName || result.title || '',
    itemHighlights: Array.isArray(result.itemHighlights) ? result.itemHighlights : [],
    bullets: Array.isArray(result.bullets) ? result.bullets : [],
    source: 'open_tab',
    tabId: tab.id,
    tabTitle: tab.title || ''
  };
}

async function ensureTabReady(tabId) {
  const tab = await chrome.tabs.get(tabId);

  if (tab.discarded || tab.frozen) {
    throw new Error('休眠或冻结标签页已跳过');
  }
  if (tab.status !== 'complete') {
    throw new Error('标签页尚未加载完成，已跳过');
  }
  return tab;
}

function isTabReadyForScan(tab) {
  return Boolean(tab && !tab.discarded && !tab.frozen && tab.status === 'complete');
}

function expired(job) {
  return job && (job.cancelled || Date.now() >= job.deadline);
}

async function withTimeout(run, timeoutMs, message) {
  const job = { deadline: Date.now() + timeoutMs, cancelled: false };
  const failure = { error: message, title: '', bullets: [] };
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => {
      job.cancelled = true;
      resolve(failure);
    }, timeoutMs);
  });
  try {
    const result = await Promise.race([run(job), timeout]);
    return expired(job) ? failure : result;
  } finally {
    clearTimeout(timer);
  }
}

async function runWithConcurrency(items, limit, worker) {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      await worker(items[index], index);
    }
  });
  await Promise.all(runners);
}

async function prepareTextPage(tabId, deadline = Number.MAX_SAFE_INTEGER, documentId) {
  try {
    await chrome.scripting.executeScript({
      target: scriptTarget(tabId, documentId),
      args: [deadline],
      func: async (until) => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const aboutItemRe = /about this item|info zu diesem artikel|à propos de cet article|a propos de cet article|acerca de este producto|sobre este art[ií]culo|informazioni su questo articolo|informazioni su questo prodotto|over dit item|om denna artikel|o tym produkcie|حول هذا المنتج|इस आइटम के बारे में|この商品について|关于此商品|關於此商品/i;
        const findAboutHeading = () => Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, legend, span, div'))
          .find(el => {
            const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
            return text.length <= 120 && aboutItemRe.test(text);
          });
        const root = document.querySelector(
          '#feature-bullets, #feature-bullets_feature_div, #featurebullets_feature_div, ' +
          '#feature-bullets-btf, [data-feature-name="featurebullets"], ' +
          '[data-csa-c-content-id*="feature-bullets"], [data-csa-c-content-id*="featurebullets"]'
        );
        const target = root || findAboutHeading();

        if (target) {
          if (Date.now() >= until) return;
          target.scrollIntoView({ block: 'center', inline: 'nearest' });
          await sleep(400);
          return;
        }

        const maxY = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight) - window.innerHeight;
        for (const ratio of [0.2, 0.4, 0.6]) {
          if (Date.now() >= until) return;
          window.scrollTo({ top: Math.max(0, maxY * ratio), behavior: 'instant' });
          await sleep(250);
          if (document.querySelector('#feature-bullets, #featurebullets_feature_div, [data-feature-name="featurebullets"]') || findAboutHeading()) {
            break;
          }
        }
      }
    });
  } catch (_) {}
}

async function waitForTabLoad(tabId, timeout = 15000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (chrome.tabs.onRemoved) chrome.tabs.onRemoved.removeListener(onRemoved);
      resolve();
    };
    const timer = setTimeout(done, timeout);
    function onUpdated(id, changeInfo) {
      if (id === tabId && changeInfo.status === 'complete') done();
    }
    function onRemoved(id) {
      if (id === tabId) done();
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
    if (chrome.tabs.onRemoved) chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tabId)
      .then(tab => {
        if (!tab || (tab.status === 'complete' && !tab.discarded)) done();
      })
      .catch(done);
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// Compare the marketplace and URL product, not the selected child of a parent page.
function productKey(url) {
  try {
    const u = new URL(url);
    const asin = u.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:\/|$)/i)?.[1];
    if (asin && isAmazonHostname(u.hostname) && /^https?:$/.test(u.protocol))
      return u.hostname.replace(/^www\./, '') + '/' + asin.toUpperCase();
  } catch {}
  return '';
}

function isAmazonProductUrl(url) {
  return !!productKey(url);
}

function sameProductUrl(before, after) {
  const key = productKey(before);
  return !!key && (before === after || key === productKey(after));
}

function isAmazonSearchUrl(url) {
  try {
    const u = new URL(url);
    return (
      isAmazonHostname(u.hostname) &&
      (/^\/s(?:\/|$)/i.test(u.pathname) || /^\/gp\/search(?:\/|$)/i.test(u.pathname))
    );
  } catch { return false; }
}

const AMAZON_MARKETPLACE_HOSTS = new Set([
  'amazon.com', 'amazon.de', 'amazon.co.uk', 'amazon.co.jp', 'amazon.fr',
  'amazon.it', 'amazon.es', 'amazon.ca', 'amazon.com.mx', 'amazon.com.au',
  'amazon.nl', 'amazon.se', 'amazon.pl', 'amazon.sg', 'amazon.ae', 'amazon.in',
  'amazon.com.be', 'amazon.com.br', 'amazon.com.tr', 'amazon.co.za', 'amazon.eg',
  'amazon.ie', 'amazon.sa'
]);

function isAmazonHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return Array.from(AMAZON_MARKETPLACE_HOSTS).some(
    marketplace => host === marketplace || host.endsWith(`.${marketplace}`)
  );
}

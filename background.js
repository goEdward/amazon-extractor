// background.js — service worker

const OPEN_TABS_SCAN_KEY = 'amazonExtractor.openTabsScan';
const TAB_EXTRACTION_TIMEOUT_MS = 10000;
let openTabsScanPromise = null;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  let task;
  if (msg.action === "startOpenTabsScan") {
    task = startOpenTabsScan();
  } else if (msg.action === "getOpenTabsScanState") {
    task = getOpenTabsScanState();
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

async function startOpenTabsScan() {
  const current = await getOpenTabsScanState();
  if (current && current.status === 'running' && openTabsScanPromise) {
    return current;
  }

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
  const data = await chrome.storage.local.get(OPEN_TABS_SCAN_KEY);
  const state = data[OPEN_TABS_SCAN_KEY];
  // A service-worker restart destroys the in-memory job promise. Do not leave
  // the popup permanently attached to a persisted "running" state.
  if (state && state.status === 'running' && !openTabsScanPromise) {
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

async function setOpenTabsScanState(state) {
  await chrome.storage.local.set({ [OPEN_TABS_SCAN_KEY]: state });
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
      extractOpenTabTextFast(tab),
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

  const finalResults = results.filter(Boolean);
  await setOpenTabsScanState({
    status: 'done',
    type: 'open_tabs',
    total: amazonTabs.length,
    completed: finalResults.length,
    skippedUnavailable,
    results: finalResults,
    startedAt,
    updatedAt: Date.now(),
    error: null
  });
  return finalResults;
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
        : await injectAndExtract(tab.id, mode);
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
      if (mode === 'text') {
        const firstPass = await injectAndExtract(tab.id, mode);
        if (!needsTextRetry(firstPass)) {
          results.push({ ...firstPass, source: "url_input" });
          continue;
        }
        await prepareTextPage(tab.id);
        await sleep(350);
      }
      const data = await injectAndExtract(tab.id, mode);
      results.push({ ...data, source: "url_input" });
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
    await ensureTabReady(tab.id);
    // A+ content is lazy-loaded; scroll to trigger it, then extract
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })
    });
    await sleep(1200);
    const data = await injectAndExtract(tab.id, 'images');
    return data;
  } catch (e) {
    return { error: e.message, mainImages: [], aplusImages: [] };
  }
}

// ── Download images to disk ──────────────────────────────────────────────────
async function downloadImages(urls, asin, prefix) {
  const folder = asin ? `Amazon_${asin}` : 'Amazon_images';
  let count = 0;
  for (const url of urls) {
    try {
      const ext = url.split('.').pop().split('?')[0] || 'jpg';
      const filename = `${folder}/${prefix}_${String(++count).padStart(2, '0')}.${ext}`;
      await chrome.downloads.download({ url, filename, saveAs: false });
      await sleep(200); // slight throttle
    } catch (e) {
      console.error('Download error:', e, url);
    }
  }
  return { downloaded: count };
}

// ── Core injection ───────────────────────────────────────────────────────────
async function injectAndExtract(tabId, mode = 'text') {
  try {
    await ensureTabReady(tabId);
    // Inject mode flag first
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (m) => { window.__amazonExtractMode = m; },
      args: [mode]
    });
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });
    if (res && res[0]) return res[0].result || { error: '提取结果为空' };
    return { error: '注入失败' };
  } catch (e) {
    return { error: `注入错误: ${e.message}` };
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────
async function extractOpenTabTextFast(tab) {
  let data = await injectAndExtract(tab.id, 'text');
  if (!needsTextRetry(data)) return data;

  await prepareTextPage(tab.id);
  await sleep(350);
  data = await injectAndExtract(tab.id, 'text');
  return data;
}

function needsTextRetry(data) {
  if (!data) return true;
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

function withTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve({ error: message, title: '', bullets: [] }), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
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

async function prepareTextPage(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: async () => {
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
          target.scrollIntoView({ block: 'center', inline: 'nearest' });
          await sleep(400);
          return;
        }

        const maxY = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight) - window.innerHeight;
        for (const ratio of [0.2, 0.4, 0.6]) {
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
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete' && !tab.discarded) return;
  } catch (_) {
    return;
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, timeout);
    function listener(id, changeInfo) {
      if (id === tabId && changeInfo.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function isAmazonProductUrl(url) {
  try {
    const u = new URL(url);
    return (
      isAmazonHostname(u.hostname) &&
      /\/(?:dp|gp\/product)\/[A-Z0-9]{10}(?:[/?]|$)/i.test(u.pathname)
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

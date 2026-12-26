const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..');

function extractSearch(html, url = 'https://amazon.com/s?k=christmas+decorations') {
  const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
    get() { return this.textContent; }
  });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetParent', {
    get() { return this.style.display === 'none' ? null : this.parentElement; }
  });
  dom.window.__amazonExtractMode = 'search';
  const result = JSON.parse(JSON.stringify(dom.window.eval(fs.readFileSync(path.join(root, 'content.js'), 'utf8'))));
  dom.window.close();
  return result;
}

function loadBackgroundWithMockChrome(mockTabs, extractedByTabId = {}) {
  const storageData = {};
  const injectedCalls = [];
  const chrome = {
    runtime: {
      onMessage: { addListener() {} }
    },
    storage: {
      local: {
        async get(key) {
          return { [key]: storageData[key] };
        },
        async set(obj) {
          Object.assign(storageData, obj);
        }
      }
    },
    tabs: {
      async query(queryInfo = {}) {
        if (queryInfo.active) {
          return mockTabs.filter(t => t.active);
        }
        return mockTabs;
      },
      async get(tabId) {
        const found = mockTabs.find(t => t.id === tabId);
        if (!found) throw new Error('Tab not found');
        return found;
      }
    },
    scripting: {
      async executeScript({ target, func, args, files }) {
        if (func) {
          injectedCalls.push({ tabId: target.tabId, mode: args && args[0] });
          return [{ result: null }];
        }
        if (files && files.includes('content.js')) {
          return [{ result: extractedByTabId[target.tabId] || { error: 'no mock' } }];
        }
        return [{ result: null }];
      }
    }
  };

  const context = vm.createContext({
    chrome,
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Set,
    Array,
    Number,
    Boolean,
    String,
    Date
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'background.js'), 'utf8'), context);
  return { context, injectedCalls, storageData };
}

test('extracts 2026 search results with differentiators, sponsored ads, and ignores badge/brand h2 and non-result widgets', () => {
  const html = `
    <div class="s-main-slot">
      <!-- Non-result widget with data-asin should be ignored -->
      <div class="s-widget" data-asin="B000WIDGET"><h2>Carousel Widget</h2></div>

      <!-- Sponsored card (2026 layout) -->
      <div data-component-type="s-search-result" data-asin="B0CJ92K2MJ">
        <div data-cy="title-recipe">
          <div class="a-row a-spacing-micro"><span>Sponsored</span></div>
          <a href="/sspa/click?url=%2FSuccwoah%2Fdp%2FB0CJ92K2MJ%2Fref%3Dsr_1_1">
            <h2 aria-label="Sponsored Ad - 100 Pcs Felt Christmas Stockings Bulk 8 Inch">
              <span>100 Pcs Felt Christmas Stockings Bulk 8 Inch</span>
            </h2>
          </a>
        </div>
      </div>

      <!-- Organic card with 2026 title-differentiators + sustainability h2 trap -->
      <div data-component-type="s-search-result" data-asin="B07HHBQJGJ">
        <div data-cy="title-recipe">
          <div class="a-row a-size-base a-color-secondary"><h2>LUDILO</h2></div>
          <a href="/LUDILO-Christmas-Snowflakes/dp/B07HHBQJGJ/ref=sr_1_5">
            <h2 aria-label="LUDILO 135Pcs Christmas Decorations Window Clings">
              <span>LUDILO 135Pcs Christmas Decorations Window Clings</span>
            </h2>
          </a>
          <div class="a-row">
            <span class="title-differentiators">Static Window Stickers for Christmas Window Decorations</span>
          </div>
        </div>
        <h2 class="a-spacing-none a-size-medium a-text-bold">Global Recycled Standard</h2>
      </div>

      <!-- Legacy layout card (h2 > a > span) -->
      <div data-component-type="s-search-result" data-asin="B0D9W8WHXW">
        <div class="s-title-instructions-style">
          <h2>
            <a href="/GoGnome-Snowman/dp/B0D9W8WHXW/ref=sr_1_6">
              <span>Duo 5'' Resin Snowman Figurines</span>
            </a>
          </h2>
        </div>
      </div>

      <!-- Hidden card should be skipped -->
      <div data-component-type="s-search-result" data-asin="B000HIDDEN" style="display:none">
        <div data-cy="title-recipe"><a href="/dp/B000HIDDEN"><h2>Hidden Item</h2></a></div>
      </div>
    </div>
  `;

  const result = extractSearch(html, 'https://amazon.com/s?k=christmas+decorations&page=2');
  assert.equal(result.error, null);
  assert.equal(result.query, 'christmas decorations');
  assert.equal(result.page, 2);
  assert.equal(result.items.length, 3);

  assert.deepEqual(result.items[0], {
    position: 1,
    asin: 'B0CJ92K2MJ',
    title: '100 Pcs Felt Christmas Stockings Bulk 8 Inch',
    itemHighlights: [],
    isSponsored: true,
    url: 'https://amazon.com/dp/B0CJ92K2MJ'
  });

  assert.deepEqual(result.items[1], {
    position: 2,
    asin: 'B07HHBQJGJ',
    title: 'LUDILO 135Pcs Christmas Decorations Window Clings',
    itemHighlights: ['Static Window Stickers for Christmas Window Decorations'],
    isSponsored: false,
    url: 'https://amazon.com/dp/B07HHBQJGJ'
  });

  assert.deepEqual(result.items[2], {
    position: 3,
    asin: 'B0D9W8WHXW',
    title: "Duo 5'' Resin Snowman Figurines",
    itemHighlights: [],
    isSponsored: false,
    url: 'https://amazon.com/dp/B0D9W8WHXW'
  });
});

test('URL classification separates search pages from product pages and default scan ignores search pages', async () => {
  const mockTabs = [
    { id: 1, url: 'https://www.amazon.com/dp/B0CG96MMXQ', title: 'Product Page', status: 'complete', active: false },
    { id: 2, url: 'https://amazon.com/s?k=christmas+decorations', title: 'Amazon.com : christmas decorations', status: 'complete', active: true },
    { id: 3, url: 'https://www.amazon.de/s?k=weihnachtsdeko&page=2', title: 'Amazon.de : weihnachtsdeko', status: 'complete', discarded: true, active: false },
    { id: 4, url: 'https://evil-amazon.com/s?k=christmas+decorations', title: 'Fake', status: 'complete', active: false }
  ];

  const { context, injectedCalls } = loadBackgroundWithMockChrome(mockTabs, {
    1: { asin: 'B0CG96MMXQ', itemName: 'Climbing Santa', itemHighlights: ['Climbs rope'], bullets: ['Bullet 1'] },
    2: {
      url: 'https://amazon.com/s?k=christmas+decorations',
      query: 'christmas decorations',
      page: 1,
      items: [{ position: 1, asin: 'B07HHBQJGJ', title: 'Window Clings', itemHighlights: [], isSponsored: false, url: 'https://amazon.com/dp/B07HHBQJGJ' }]
    }
  });

  assert.equal(context.isAmazonProductUrl('https://amazon.com/s?k=christmas+decorations'), false);
  assert.equal(context.isAmazonProductUrl('https://www.amazon.com/dp/B0CG96MMXQ'), true);
  assert.equal(context.isAmazonSearchUrl('https://amazon.com/s?k=christmas+decorations'), true);
  assert.equal(context.isAmazonSearchUrl('https://www.amazon.de/s/ref=sr_pg_2?k=test'), true);
  assert.equal(context.isAmazonSearchUrl('https://www.amazon.co.jp/gp/search?k=test'), true);
  assert.equal(context.isAmazonSearchUrl('https://www.amazon.com/dp/B0CG96MMXQ'), false);
  assert.equal(context.isAmazonSearchUrl('https://evil-amazon.com/s?k=test'), false);

  // Default open-tabs product scan MUST NOT touch search tabs
  const productResults = await context.runOpenTabsScanJob();
  assert.equal(productResults.length, 1);
  assert.equal(productResults[0].asin, 'B0CG96MMXQ');
  assert.deepEqual(injectedCalls, [{ tabId: 1, mode: 'text' }]);

  // Listing open search tabs puts active first and marks discarded tab not ready
  const listed = await context.listOpenSearchTabs();
  assert.equal(listed.tabs.length, 2);
  assert.equal(listed.tabs[0].id, 2);
  assert.equal(listed.tabs[0].active, true);
  assert.equal(listed.tabs[0].ready, true);
  assert.equal(listed.tabs[0].query, 'christmas decorations');
  assert.equal(listed.tabs[1].id, 3);
  assert.equal(listed.tabs[1].ready, false);

  // Manual search scan scans ONLY the explicitly selected tab IDs
  const scanState = await context.scanSearchTabs([2, 3]);
  assert.equal(scanState.status, 'done');
  assert.equal(scanState.items.length, 1);
  assert.equal(scanState.items[0].asin, 'B07HHBQJGJ');
  assert.equal(scanState.tabs[1].error, '休眠或冻结标签页已跳过');
  assert.deepEqual(injectedCalls, [{ tabId: 1, mode: 'text' }, { tabId: 2, mode: 'search' }]);
});

test('popup search panel filters sponsored before deduping, switches modes, escapes HTML, and formats all copy options', async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'popup.html'), 'utf8'), { runScripts: 'outside-only' });
  dom.window.chrome = {
    runtime: {
      sendMessage: async (msg) => {
        if (msg.action === 'listOpenSearchTabs') return { tabs: [] };
        return { status: 'idle' };
      }
    },
    storage: { onChanged: { addListener() {} } }
  };
  dom.window.eval(fs.readFileSync(path.join(root, 'popup.js'), 'utf8'));

  try {
    const rawItems = [
      { position: 1, asin: 'B0DUPLICATE', title: 'Sponsored Copy <img src=x>', itemHighlights: [], isSponsored: true, url: 'https://amazon.com/dp/B0DUPLICATE' },
      { position: 2, asin: 'B0ORGANIC01', title: 'Organic Tree', itemHighlights: ['Pre-lit 6ft'], isSponsored: false, url: 'https://amazon.com/dp/B0ORGANIC01' },
      { position: 3, asin: 'B0DUPLICATE', title: 'Organic Copy of Dup', itemHighlights: [], isSponsored: false, url: 'https://amazon.com/dp/B0DUPLICATE' },
      { position: 4, asin: '', title: 'Title Without Asin', itemHighlights: [], isSponsored: false, url: '' }
    ];

    // With sponsored included + dedupe on: keeps first occurrence of B0DUPLICATE
    const bothAll = dom.window.filterSearchItems(rawItems, { includeSponsored: true, dedupeAsin: true, mode: 'both' });
    assert.deepEqual(bothAll.map(i => i.title), ['Sponsored Copy <img src=x>', 'Organic Tree', 'Title Without Asin']);

    // With sponsored excluded + dedupe on: preserves the organic occurrence of B0DUPLICATE
    const organicOnly = dom.window.filterSearchItems(rawItems, { includeSponsored: false, dedupeAsin: true, mode: 'both' });
    assert.deepEqual(organicOnly.map(i => [i.asin, i.title]), [
      ['B0ORGANIC01', 'Organic Tree'],
      ['B0DUPLICATE', 'Organic Copy of Dup'],
      ['', 'Title Without Asin']
    ]);

    // ASIN-only mode excludes items without ASIN
    const asinOnly = dom.window.filterSearchItems(rawItems, { includeSponsored: false, dedupeAsin: true, mode: 'asin' });
    assert.deepEqual(asinOnly.map(i => i.asin), ['B0ORGANIC01', 'B0DUPLICATE']);

    // Formatting checks
    assert.equal(
      dom.window.formatSearchOutput(asinOnly, 'title_asin_tsv'),
      'B0ORGANIC01\tOrganic Tree\nB0DUPLICATE\tOrganic Copy of Dup'
    );
    assert.equal(
      dom.window.formatSearchOutput(asinOnly, 'title_asin_list'),
      '1. [B0ORGANIC01] Organic Tree\n2. [B0DUPLICATE] Organic Copy of Dup'
    );
    assert.equal(
      dom.window.formatSearchOutput(asinOnly, 'title_only'),
      'Organic Tree\nOrganic Copy of Dup'
    );
    assert.equal(
      dom.window.formatSearchOutput(asinOnly, 'title_only_numbered'),
      '1. Organic Tree\n2. Organic Copy of Dup'
    );
    assert.equal(
      dom.window.formatSearchOutput(asinOnly, 'asin_only_lines'),
      'B0ORGANIC01\nB0DUPLICATE'
    );
    assert.equal(
      dom.window.formatSearchOutput(asinOnly, 'asin_only_comma'),
      'B0ORGANIC01,B0DUPLICATE'
    );
    const parsedJson = JSON.parse(dom.window.formatSearchOutput(asinOnly, 'json'));
    assert.equal(parsedJson[0].asin, 'B0ORGANIC01');
    assert.deepEqual(parsedJson[0].itemHighlights, ['Pre-lit 6ft']);
    assert.equal(Object.hasOwn(parsedJson[1], 'itemHighlights'), false);

    // Switching mode syncs format dropdown and renders escaped HTML
    dom.window.applySearchScanState({ status: 'done', tabs: [{ query: 'christmas decorations' }], items: rawItems });
    assert.equal(dom.window.document.querySelector('#results-search img'), null);

    dom.window.setSearchExtractMode('asin');
    assert.equal(dom.window.document.getElementById('search-format-select').value, 'asin_only_lines');
    dom.window.setSearchExtractMode('title');
    assert.equal(dom.window.document.getElementById('search-format-select').value, 'title_only');
    dom.window.setSearchExtractMode('both');
    assert.equal(dom.window.document.getElementById('search-format-select').value, 'title_asin_tsv');

    await Promise.resolve();
  } finally {
    dom.window.close();
  }
});

test("partial scans report both counts and clipboard fallback checks the result", async () => {
  const {window:w} = new JSDOM(fs.readFileSync('popup.html','utf8'), {runScripts:'outside-only'});
  w.chrome = {runtime:{sendMessage:async()=>({status:'idle',tabs:[]})},storage:{onChanged:{addListener(){}}}};
  w.eval(fs.readFileSync('popup.js','utf8'));
  w.applySearchScanState({status:'done', tabs:[{}, {error:'closed'}], items:[{title:'sample',asin:'B000000001'}]});
  assert.match(w.document.querySelector('#progress-text-search').textContent, /成功 1 页，失败 1 页/);
  const count = w.document.querySelectorAll('textarea').length;
  for (const ok of [false,true]) {
    w.document.execCommand = () => ok;
    assert.equal(await w.copyText('sample'), ok);
  }
  w.document.execCommand = () => {throw Error('denied');};
  assert.equal(await w.copyText('sample'), false);
  assert.equal(w.document.querySelectorAll('textarea').length, count);
  w.close();
});

test('slow first search cannot overwrite the latest stored scan', async () => {
  const {context} = loadBackgroundWithMockChrome([]);
  let finish;
  context.chrome.tabs.get = id => id === 1 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({id});
  const first = context.scanSearchTabs([1]);
  const latest = await context.scanSearchTabs([2]);
  finish({id:1});
  assert.notDeepEqual((await first).tabs, latest.tabs);
  assert.deepEqual(await context.getSearchScanState(), latest);
});

test('popup retains individual selections, retries polling and resumes without another start', async () => {
  const {window:w} = new JSDOM(fs.readFileSync('popup.html','utf8'), {runScripts:'outside-only'});
  let poll, starts = 0, fail = false;
  w.setInterval = fn => { poll = fn; return 1; };
  w.clearInterval = () => { poll = null; };
  w.chrome = {runtime:{sendMessage:async msg => {
    if (msg.action === 'startOpenTabsScan') { starts++; return {status:'running'}; }
    if (fail) throw Error('offline');
    return {status:'idle', tabs:[]};
  }}, storage:{onChanged:{addListener(){}}}};
  try {
    w.eval(fs.readFileSync('popup.js','utf8'));
    await new Promise(setImmediate);
    const get = selector => w.document.querySelector(selector);
    const state = {status:'done',tabs:[],items:[{asin:'A',title:'one'}, {asin:'B',title:'two'}]};
    w.applySearchScanState(state);
    get('.search-item-checkbox').click();
    get('#search-include-sponsored').click();
    w.setSearchExtractMode('asin');
    assert.equal(get('.search-item-checkbox').checked, false);
    get('#sel-all-search').click();
    w.setSearchExtractMode('title');
    assert.equal(get('.search-item-checkbox').checked, true);
    get('#desel-search').click();
    w.setSearchExtractMode('both');
    assert.equal(get('.search-item-checkbox').checked, false);
    w.applySearchScanState(state);
    assert.equal(get('.search-item-checkbox').checked, true);
    get('#btn-scan').click();
    await new Promise(setImmediate);
    fail = true;
    await poll();
    assert.ok(poll);
    await poll();
    await poll();
    assert.equal(poll, null);
    assert.equal(get('#btn-scan').disabled, false);
    fail = false;
    get('#btn-scan').click();
    await new Promise(setImmediate);
    assert.equal(starts, 1);
    assert.equal(get('#btn-scan').disabled, false);
  } finally { w.close(); }
});

test('search uses the visible title link, rejects mismatched identities and ignores hidden ads', () => {
  const result = extractSearch(
    '<div data-component-type="s-search-result"><div data-cy="title-recipe">' +
    '<a hidden href="/sspa/click?url=%2Fdp%2FB000000001"><h2>Old</h2></a>' +
    '<a href="/dp/B000000002"><h2>Current</h2></a></div></div>' +
    '<div data-component-type="s-search-result" data-asin="B000000003">' +
    '<h2><a href="/dp/B000000004">Conflicting</a></h2></div>');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].asin, 'B000000002');
  assert.equal(result.items[0].title, 'Current');
  assert.equal(result.items[0].isSponsored, false);
  assert.match(result.error, /冲突/);
});

test('the content script runs in the document where the mode was selected', async () => {
  const {context} = loadBackgroundWithMockChrome([{id: 1, status: 'complete'}]);
  let target;
  context.chrome.scripting.executeScript = async args => {
    if (args.func) return [{documentId: 'selected'}];
    target = args.target;
    return [{result: {items: []}}];
  };
  await context.injectAndExtract(1, 'search');
  assert.equal(target.tabId, 1);
  assert.deepEqual([...target.documentIds], ['selected']);
});

test('navigation during search cannot relabel another marketplace', async () => {
  const {context} = loadBackgroundWithMockChrome(
    [{id: 1, status: 'complete', url: 'https://amazon.com/s?k=jar'}],
    {1: {url: 'https://amazon.de/s?k=glas', items: [{title: 'Other'}]}});
  const state = await context.scanSearchTabs([1]);
  assert.equal(state.items.length, 0);
  assert.match(state.tabs[0].error, /页面已变化/);
});

test('pending scans stay locked through selection changes and errors cannot copy old items', async () => {
  const {window:w} = new JSDOM(fs.readFileSync('popup.html','utf8'), {runScripts:'outside-only'});
  let calls = 0, fail;
  w.chrome = {runtime: {sendMessage: async ({action}) => {
    if (action === 'listOpenSearchTabs') return {tabs:[1,2].map(id => ({id,active:id === 1,ready:true,url:'https://amazon.com/s?k=jar'}))};
    if (action === 'scanSearchTabs') {
      calls++;
      if (calls === 1) return new Promise((_, reject) => { fail = reject; });
      return {status:'done', tabs:[], items:[{title:'New',asin:'B000000002'}]};
    }
    return {status:'idle'};
  }}, storage:{onChanged:{addListener(){}}}};
  try {
    w.eval(fs.readFileSync('popup.js','utf8'));
    await w.refreshOpenSearchTabs();
    w.applySearchScanState({status:'done',tabs:[],items:[{title:'Old',asin:'B000000001'}]});
    assert.equal(w.getSelectedSearchItems().length, 1);
    const button = w.document.getElementById('btn-scan-search');
    button.click();
    w.document.querySelectorAll('.search-tab-checkbox')[1].click();
    w.document.getElementById('search-tabs-all').click();
    assert.equal(button.disabled, true);
    button.click();
    assert.equal(calls, 1);
    assert.equal(w.getSelectedSearchItems().length, 0);
    fail(Error('offline'));
    await new Promise(setImmediate);
    assert.equal(w.getSelectedSearchItems().length, 0);
    assert.equal(button.disabled, false);
    button.click();
    await new Promise(setImmediate);
    assert.equal(w.getSelectedSearchItems()[0].title, 'New');
  } finally { w.close(); }
});

test('product scan rejects navigation before injection, in flight and on retry', async () => {
  const tab = {id: 8, url: 'https://amazon.com/dp/B000000001', status: 'complete'};
  const other = 'https://amazon.com/dp/B000000002';
  const {context:c, injectedCalls} = loadBackgroundWithMockChrome([tab], {
    8: {url:other, asin:'B000000002',title:'wrong',bullets:['text']}
  });
  const ready = c.chrome.tabs.get;
  c.chrome.tabs.get = async () => ({...tab, url:other});
  assert.match((await c.runOpenTabsScanJob())[0].error, /变化/);
  assert.equal(injectedCalls.length, 0);
  c.chrome.tabs.get = ready;
  assert.match((await c.runOpenTabsScanJob())[0].error, /变化/);
  c.sleep = async () => {};
  let child = 'B000000003';
  c.chrome.scripting.executeScript = async ({files}) => files
    ? [{result:{url:tab.url,asin:child,title:'T',bullets:[]}}] : [{documentId:'doc'}];
  c.prepareTextPage = async () => { child = 'B000000004'; };
  assert.match((await c.runOpenTabsScanJob())[0].error, /变化/);
  assert.equal((await c.runOpenTabsScanJob())[0].asin, child);
});

test('open tab progress preserves separate choices for duplicate ASINs and tolerates failed URL rows', async () => {
  const {window:w} = new JSDOM(fs.readFileSync('popup.html','utf8'), {runScripts:'outside-only'});
  w.chrome = {runtime:{sendMessage:async () => ({status:'idle'})}, storage:{onChanged:{addListener(){}}}};
  try {
    w.eval(fs.readFileSync('popup.js','utf8'));
    await new Promise(setImmediate);
    const a = {title:'A',asin:'B000000001',tabId:1,bullets:[]}, b = {...a,tabId:2};
    w.applyOpenTabsScanState({status:'running',startedAt:1,total:2,results:[a]});
    const first = w.document.querySelector('.card-checkbox');
    first.click();
    w.applyOpenTabsScanState({status:'done',startedAt:1,total:2,results:[b,a]});
    assert.deepEqual(Array.from(w.getSelectedTextItems(), r => r.tabId), [2]);
    assert.equal(w.document.querySelectorAll('.card-checkbox')[1], first);
    assert.equal(first.dataset.idx, '1');
    w.applyOpenTabsScanState({status:'done',startedAt:2,total:2,results:[b,a]});
    assert.equal(w.getSelectedTextItems().length, 2);
    w.renderResults('url', [a,{error:'注入失败'},b]);
    assert.equal(w.document.querySelectorAll('#results-url .card-checkbox:checked').length, 2);
  } finally { w.close(); }
});

test('one injection failure in a URL batch leaves other rows selectable and unlocks the button', async () => {
  const urls = [1,2,3].map(n => 'https://amazon.com/dp/B00000000' + n);
  const tabs = urls.map((url,i) => ({id:i+1, url, status:'complete'}));
  const {context:c} = loadBackgroundWithMockChrome(tabs);
  const closed = [];
  const event = {addListener(){},removeListener(){}};
  Object.assign(c.chrome.tabs, {
    create:async ({url}) => tabs.find(t => t.url === url),
    remove:async id => closed.push(id), onUpdated:event, onRemoved:event
  });
  c.chrome.scripting.executeScript = async ({target:{tabId},files}) => {
    if (tabId === 2) throw Error('injection unavailable');
    const url = urls[tabId-1];
    return files ? [{result:{url,asin:url.slice(-10),title:'item '+tabId,bullets:['text']}}] : [{documentId:'doc'}];
  };
  const {window:w} = new JSDOM(fs.readFileSync('popup.html','utf8'), {runScripts:'outside-only'});
  w.chrome = {runtime:{sendMessage:async m => m.action === 'extractFromUrls'
    ? c.extractFromUrls(m.urls) : {status:'idle'}},storage:{onChanged:event}};
  try {
    w.eval(fs.readFileSync('popup.js','utf8'));
    const doc = w.document;
    doc.querySelector('[data-tab=url]').click();
    doc.querySelector('#url-input').value = urls.join('\n');
    const button = doc.querySelector('#btn-extract-url');
    button.click();
    await new Promise(setImmediate);
    assert.deepEqual(closed, [1,2,3]);
    assert.match(doc.querySelector('.card-error').textContent, /injection unavailable/);
    assert.deepEqual(Array.from(w.getSelectedTextItems(), r => r.title), ['item 1','item 3']);
    assert.equal(button.disabled, false);
  } finally { w.close(); }
});

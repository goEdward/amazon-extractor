const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const read = name => fs.readFileSync(name, 'utf8');
const tick = () => new Promise(setImmediate);
const offer = 'https://detail.1688.com/offer/1095639201035.html';
const cdn = 'https://cbu01.alicdn.com/img/ibank/';

function worker(apis = {}) {
  let listener;
  const context = {
    URL, setTimeout, clearTimeout,
    chrome: { runtime: { onMessage: { addListener(fn) { listener = fn; } } }, ...apis }
  };
  vm.runInNewContext(read('background.js'), context);
  return msg => new Promise(resolve => listener(msg, {}, resolve));
}

async function popup(t, sendMessage, onChange = () => {}) {
  const { window } = new JSDOM(read('popup.html'), { runScripts: 'outside-only' });
  t.after(() => window.close());
  const copied = [];
  window.navigator.clipboard = { writeText: async text => copied.push(text) };
  window.chrome = {
    runtime: { sendMessage, getManifest: () => JSON.parse(read('manifest.json')) },
    storage: { onChanged: { addListener: onChange } }
  };
  window.eval(read('popup.js'));
  await tick();
  const get = selector => window.document.querySelector(selector);
  const click = async selector => { get(selector).click(); await tick(); };
  return { window, get, click, copied };
}

test('ASIN button reads only tab URLs, dedupes in order and copies checked rows', async t => {
  let changed, reads = 0;
  const saved = {};
  const send = worker({
    tabs: {
      query: async () => [
        { url: 'https://www.amazon.de/thing/dp/b0hjw7p99j?ref=1', discarded: true },
        { url: 'https://amazon.com/gp/product/B0G3WSZCZT/ref=test', frozen: true },
        { url: 'https://www.amazon.com/dp/B0HJW7P99J', status: 'complete' },
        { url: 'https://www.amazon.com/s?k=B0G3WSZCZT' },
        { url: 'https://amazon.com.invalid/dp/B000000001' }, { url: offer }, {}
      ],
      get: async () => { reads++; }, create: async () => { reads++; }
    },
    scripting: { executeScript: async () => { reads++; } },
    storage: { local: {
      get: async () => saved,
      set: async state => {
        Object.assign(saved, state);
        const [key] = Object.keys(state);
        changed({ [key]: { newValue: state[key] } }, 'local');
      }
    } }
  });
  const { get, click, copied } = await popup(t, send, fn => { changed = fn; });
  await click('#btn-scan-asin');
  assert.equal(reads, 0);
  assert.equal(get('#btn-scan').disabled, false);
  assert.equal(get('#format-select').value, 'asin_only');
  assert.equal(get('#results-scan .card-title').textContent.trim(), 'B0HJW7P99J');
  await click('#copy-btn');
  await click('#results-scan .card-checkbox');
  await click('#copy-btn');
  assert.deepEqual(copied, ['B0HJW7P99J\nB0G3WSZCZT', 'B0G3WSZCZT']);
  await click('[data-tab=url]');
  assert.equal(get('#format-select').value, 'structured');
  assert.equal(get('#format-select').disabled, false);
});

test('mixed input respects the ASIN site and original links, skips bad rows and exports ASIN from full results', async t => {
  const opened = [];
  const send = worker();
  const { get, click, copied } = await popup(t, msg => {
    if (msg.action !== 'extractFromUrls' || msg.mode !== 'text') return send(msg);
    opened.push(...msg.urls);
    return [{ asin: msg.urls[0].split('/').pop(), title: 'sample', bullets: [] }];
  });
  await click('[data-tab=url]');
  assert.equal(get('#asin-site').value, 'amazon.com');
  get('#asin-site').value = 'amazon.co.jp';
  get('#url-input').value = 'ASIN：b0hjw7p99j，B0G3WSZCZT  B0HJW7P99J\nhttps://amazon.de/dp/0123456789?x=1,2\ninvalid';
  await click('#btn-url-asin');
  assert.equal(get('#results-url .error-card .card-checkbox').disabled, true);
  await click('#copy-btn');
  assert.equal(copied[0], 'B0HJW7P99J\nB0G3WSZCZT\n0123456789');
  assert.equal(opened.length, 0);
  get('#url-input').value = 'b0hjw7p99j,https://amazon.de/dp/B0G3WSZCZT\nB0HJW7P99J';
  await click('#btn-extract-url');
  assert.deepEqual(opened, [
    'https://www.amazon.co.jp/dp/B0HJW7P99J', 'https://amazon.de/dp/B0G3WSZCZT',
    'https://www.amazon.co.jp/dp/B0HJW7P99J'
  ]);
  assert.equal(get('#format-select').disabled, false);
  get('#format-select').value = 'asin_only';
  await click('#copy-btn');
  assert.equal(copied[1], 'B0HJW7P99J\nB0G3WSZCZT');
});

test('1688 active page through popup to download uses deduplicated originals, shadow DOM and separate filenames', async t => {
  const { window } = new JSDOM(`
    <div id="gallery"><ul class="od-picture-gallery-list"><li style="background-image:url(${cdn}a.jpg_b.jpg)"></li></ul>
      <img class="preview-img" src="${cdn}a.jpg_.webp">
      <img class="preview-img" src="${cdn}b.png_400x400.jpg?resize=1">
      <img src="${cdn}icon.jpg"></div>
    <div id="skuSelection"><div class="sku-filter-button"><img src="${cdn}a.jpg_sum.jpg">
      <img src="${cdn}c.jpg_sum.jpg"></div></div>
    <div id="description"><div class="html-description"></div></div>
    <img src="${cdn}recommendation.jpg">`, { url: offer + '?skuId=123', runScripts: 'outside-only' });
  t.after(() => window.close());
  const root = window.document.querySelector('.html-description').attachShadow({ mode: 'open' });
  root.innerHTML = `<img data-lazyload="${cdn}d.jpg" src="data:,"><img src="${cdn}d.jpg">
    <img src="https://notalicdn.com/other.jpg"><img src="${cdn}badge.svg">`;
  const downloads = [];
  const tab = { id: 42, url: offer, status: 'complete' };
  const send = worker({
    storage: { local: { get: async () => ({}) } },
    tabs: { query: async () => [tab], get: async () => tab },
    scripting: { executeScript: async ({ target, files }) => {
      assert.equal(target.tabId, 42);
      assert.equal(files[0], 'images-1688.js');
      return [{ result: await window.eval(read(files[0])) }];
    } },
    downloads: { download: async options => downloads.push(options) }
  });
  const { get, click, copied } = await popup(t, send);
  await click('[data-tab=images]');
  await click('#btn-scan-images');
  assert.equal(get('#main-count').textContent, '(3)');
  assert.equal(get('#aplus-name').textContent, '详情图');
  await click('#grid-main .img-tile');
  await click('#btn-copy-img-url');
  assert.equal(copied[0], cdn + 'b.png\n' + cdn + 'c.jpg');
  await click('[data-sub=aplus]');
  await click('#btn-copy-img-url');
  assert.equal(copied[1], cdn + 'd.jpg');
  await click('#btn-download-imgs');
  assert.equal(downloads[0].filename, '1688_1095639201035/detail_01.jpg');
  assert.equal(downloads[0].url, cdn + 'd.jpg');
  assert.equal(downloads[0].saveAs, false);
  await send({ action: 'downloadImages', urls: [cdn + 'a.jpg'], offerId: '1095639201035', prefix: 'main' });
  assert.equal(downloads[1].filename, '1688_1095639201035/main_01.jpg');
});

test('1688 refuses unrelated hosts and changed offer identities', async () => {
  let url = offer.replace('1688.com', '1688.com.invalid'), injections = 0;
  const send = worker({
    tabs: { query: async () => [{ id: 1, url }], get: async () => ({ url, status: 'complete' }) },
    scripting: { executeScript: async () => {
      injections++;
      return [{ result: { offerId: '1095639201035', url: 'https://detail.1688.com/offer/555.html' } }];
    } }
  });
  const extract = () => send({ action: 'extractImagesFromActiveTab' });
  assert.match((await extract()).error, /详情页/);
  assert.equal(injections, 0);
  url = offer;
  assert.match((await extract()).error, /变化/);
  assert.equal(injections, 1);
});

test('image input mixes links and ASINs, isolates failed products and restores checked pictures', async t => {
  const urls = [];
  const messages = [];
  const send = async msg => {
    if (msg.action === 'downloadImages') {
      messages.push(msg);
      return { downloaded: msg.urls.length };
    }
    if (msg.action !== 'extractImagesFromUrl') return { status: 'idle' };
    urls.push(msg.url);
    if (msg.url === 'bad') throw Error('无效链接');
    if (msg.url === offer) return { offerId: '1095639201035', mainImages: [cdn+'one.jpg'], detailImages: [cdn+'long.jpg'] };
    return { asin: 'B0G3WSZCZT', mainImages: [cdn+'a.jpg', cdn+'b.jpg'], aplusImages: [cdn+'aplus.jpg'] };
  };
  const { window, get, click, copied } = await popup(t, send);
  let requests = 0;
  window.chrome.permissions = { request: async grant => {
    requests++;
    assert.deepEqual([...grant.origins], ['https://detail.1688.com/*']);
    return true;
  } };
  await click('[data-tab=images]');
  await click('#btn-input-images');
  assert.equal(urls.length, 0);
  assert.equal(get('#img-site').value, 'amazon.com');
  get('#img-site').value = 'amazon.co.jp';
  get('#img-input').value = 'bad\nb0g3wszczt，B0G3WSZCZT\n'+offer+'\nhttps://www.amazon.de/dp/B0G3WSZCZT';
  await click('#btn-input-images');
  assert.deepEqual(urls, ['bad', 'https://www.amazon.co.jp/dp/B0G3WSZCZT', offer, 'https://www.amazon.de/dp/B0G3WSZCZT']);
  assert.equal(requests, 1);
  const picker = get('#img-product');
  const pick = index => {
    picker.selectedIndex = index;
    picker.dispatchEvent(new window.Event('change'));
  };
  assert.equal(picker.hidden, false);
  assert.equal(picker.selectedIndex, 1);
  assert.match(picker.options[1].text, /amazon\.co\.jp · B0G3WSZCZT/);
  assert.match(picker.options[3].text, /amazon\.de · B0G3WSZCZT/);
  await click('#grid-main .img-tile');
  await click('#btn-copy-img-url');
  pick(2);
  assert.equal(get('#aplus-name').textContent, '详情图');
  await click('[data-sub=aplus]');
  await click('#btn-copy-img-url');
  pick(0);
  assert.match(get('#img-status').textContent, /无效链接/);
  assert.equal(get('#img-bottom-bar').classList.contains('visible'), false);
  pick(1);
  await click('#btn-copy-img-url');
  assert.deepEqual(copied, [cdn+'b.jpg', cdn+'long.jpg', cdn+'b.jpg']);
  pick(2);
  await click('#btn-download-imgs');
  assert.equal(messages[0].offerId, '1095639201035');
  assert.equal(messages[0].prefix, 'detail');
  assert.deepEqual([...messages[0].urls], [cdn+'long.jpg']);
});

test('video-only result opens the video list and routes direct downloads to the product folder', async t => {
  const downloads = [];
  const asin = 'B0GQL923ZG';
  const url = 'https://m.media-amazon.com/images/S/item.mp4';
  const send = worker({ downloads: { download: async opts => downloads.push(opts) } });
  const { get, click, copied } = await popup(t, msg => msg.action === 'extractImagesFromUrl'
    ? { asin, videos: [{source:'review', format:'mp4', url}] } : send(msg));
  await click('[data-tab=images]');
  get('#img-input').value = asin;
  await click('#btn-input-images');
  assert.ok(get('[data-sub=video]').classList.contains('active'));
  assert.equal(get('.video-group').textContent, '买家评论 · 1');
  await click('.video-item button');
  await click('.video-tools button');
  assert.deepEqual(copied, [url, url]);
  await click('.video-item button:last-child');
  assert.equal(downloads[0].filename, 'Amazon_B0GQL923ZG/video_review_01.mp4');
  assert.equal(downloads[0].url, url);
  const unsafe = await send({action:'downloadVideo', asin, source:'review', index:1, url:url.replace('.com/', '.com.invalid/')});
  assert.match(unsafe.error, /不支持/);
  assert.equal(downloads.length, 1);
});

test('a checkpoint closes the temporary tab and skips only the affected marketplace', async t => {
  const opened = [], closed = [];
  const send = worker({ tabs: {
    create: async ({url}) => ({id:opened.push(url)}),
    get: async id => ({url:new URL('/checkpoint/continue', opened[id-1]).href}),
    remove: async id => closed.push(id)
  } });
  const {get, click} = await popup(t, send);
  await click('[data-tab=images]');
  get('#img-input').value = 'B0GQL923ZG B0G3WSZCZT https://www.amazon.co.uk/dp/B08HMWZBXC';
  await click('#btn-input-images');
  assert.deepEqual(opened, ['https://www.amazon.com/dp/B0GQL923ZG','https://www.amazon.co.uk/dp/B08HMWZBXC']);
  assert.deepEqual(closed,[1,2]);
  assert.match(get('#img-status').textContent, /验证/);
  assert.equal(get('#img-product').options.length, 3);
});

test('declining the 1688 grant leaves Amazon image extraction available', async t => {
  const urls = [];
  const {window, get, click} = await popup(t, async msg => {
    if (msg.action !== 'extractImagesFromUrl') return {status: 'idle'};
    urls.push(msg.url);
    return {asin:'B0G3WSZCZT',mainImages:[cdn+'b.jpg']};
  });
  window.chrome.permissions = {request: async () => false};
  await click('[data-tab=images]');
  get('#img-input').value = offer + ' B0G3WSZCZT';
  await click('#btn-input-images');
  assert.deepEqual(urls, ['https://www.amazon.com/dp/B0G3WSZCZT']);
  assert.equal(get('#img-product').selectedIndex, 1);
  assert.equal(get('#btn-scan-images').disabled, false);
  assert.equal(get('#btn-input-images').disabled, false);
});

test('image URLs open only supported products in background tabs, load A+ and close on success, redirect or failure', async () => {
  const opened = [], closed = [], scripts = [];
  const event = {addListener(){}, removeListener(){}};
  const send = worker({
    tabs: {
      onUpdated: event, onRemoved: event,
      create: async ({url,active}) => {
        assert.equal(active,false);
        opened.push(url);
        return {id: opened.length};
      },
      get: async id => ({id, status:'loading', url: id === 3 ? offer : opened[id - 1]}),
      remove: async id => { closed.push(id); }
    },
    scripting: {executeScript: async ({target, files, args, injectImmediately}) => {
      assert.equal(injectImmediately, true);
      const id = target.tabId;
      scripts.push([id,files?.[0] || args?.[0] || 'scroll']);
      if (id === 4) throw Error('injection failed');
      if (files?.[0] === 'images-1688.js') return [{result: {url:offer, offerId:'1095639201035',detailImages:[cdn+'detail.jpg']}}];
      if (files?.[0] === 'content.js') {
        assert.equal(target.documentIds[0],'doc1');
        return [{result: {url:opened[id-1],asin:'B0G3WSZCZT',mainImages:[cdn+'main.jpg'],aplusImages:[cdn+'a.jpg']}}];
      }
      return [{documentId:'doc'+id,result:{x:0,y:10}}];
    }}
  });
  const extract = url => send({ action:'extractImagesFromUrl', url });
  assert.match((await extract('https://amazon.com.invalid/dp/B0G3WSZCZT')).error,/ASIN/);
  assert.match((await extract('https://detail.1688.com/offer/not-valid.html')).error,/ASIN/);
  assert.equal(opened.length,0);
  const amazon = await extract('https://amazon.co.uk/product/gp/product/b0g3wszczt?ref=123');
  assert.equal(amazon.aplusImages[0], cdn+'a.jpg');
  assert.equal((await extract(offer+'?sku=123')).detailImages[0],cdn+'detail.jpg');
  assert.match((await extract('https://www.amazon.de/dp/B0G3WSZCZT')).error,/变化/);
  assert.match((await extract(offer)).error,/injection failed/);
  assert.deepEqual(opened,['https://www.amazon.co.uk/dp/B0G3WSZCZT',offer,'https://www.amazon.de/dp/B0G3WSZCZT',offer]);
  assert.deepEqual(closed,[1,2,3,4]);
  assert.deepEqual(scripts.filter(s=>s[0]===1),[[1,'images'],[1,'content.js']]);
  assert.ok(!scripts.some(s=>s[0]===3));
});

test('active Amazon and 1688 tabs read available galleries during loading without scrolling or waiting', async t => {
  for (const isOffer of [false, true]) {
    const url = isOffer ? offer : 'https://www.amazon.com/dp/B0G3WSZCZT';
    const base = isOffer ? cdn : 'https://m.media-amazon.com/images/I/';
    const html = isOffer
      ? '<div id="gallery"><img class="preview-img" src="'+base+'main.jpg"></div><div id="description"><img src="'+base+'detail.jpg"></div>'
      : '<img id="landingImage" src="'+base+'main.jpg"><div id="aplus"><img src="'+base+'detail.jpg"></div>';
    const { window } = new JSDOM(html, { url, runScripts: 'outside-only' });
    t.after(() => window.close());
    const tab = { id: 7, url, status: 'loading' };
    window.setTimeout = () => { throw Error('ready images must not wait'); };
    window.scrollTo = () => { throw Error('ready images must not scroll'); };
    const calls = [];
    const send = worker({
      tabs: { query: async () => [tab], get: async () => tab },
      scripting: { executeScript: async ({injectImmediately, files, args, target}) => {
        assert.equal(injectImmediately, true);
        assert.equal(target.tabId, 7);
        calls.push(files?.[0] || args?.[0]);
        if (!files) {
          window.__amazonExtractMode = args[0];
          return [{documentId:'current'}];
        }
        if (!isOffer) assert.equal(target.documentIds[0], 'current');
        return [{result: await window.eval(read(files[0]))}];
      }}
    });
    const extract = () => send({action:'extractImagesFromActiveTab'});
    const result = await extract();
    assert.equal(result.mainImages?.[0], base+'main.jpg', result.error);
    assert.equal((result.detailImages || result.aplusImages)[0], base+'detail.jpg');
    assert.deepEqual(calls, isOffer ? ['images-1688.js'] : ['images', 'content.js']);
    tab.frozen = true;
    assert.match((await extract()).error, /冻结/);
    tab.frozen = false;
    tab.discarded = true;
    assert.match((await extract()).error, /休眠/);
    assert.equal(calls.length, isOffer ? 1 : 2);
  }
});

test('a late Amazon gallery and lazy A+ are read as they appear and scroll position is restored', async t => {
  const base = 'https://m.media-amazon.com/images/I/';
  const {window} = new JSDOM('', {url:'https://amazon.com/dp/B0G3WSZCZT', runScripts:'outside-only'});
  t.after(() => window.close());
  window.__amazonExtractMode = 'images';
  let waits = 0, scrolls = 0, restored;
  window.scrollTo = opts => { restored = opts; };
  window.HTMLElement.prototype.scrollIntoView = () => { scrolls++; };
  window.setTimeout = resolve => {
    waits++;
    if (waits === 1) {
      window.document.body.innerHTML = '<img id="landingImage" src="'+base+'main.jpg"><div id="aplus" aria-busy="true"></div>';
    } else if (waits === 2) {
      window.document.querySelector('#aplus').innerHTML = '<img src="'+base+'detail.jpg">';
    } else throw Error('waited after the images became available');
    resolve();
  };
  const data = await window.eval(read('content.js'));
  assert.equal(data.mainImages[0], base+'main.jpg');
  assert.equal(data.aplusImages[0], base+'detail.jpg');
  assert.equal(waits, 2);
  assert.equal(scrolls, 1);
  assert.equal(restored.top, 0);
});

test('first product can be used before the rest of the batch finishes', async t => {
  let finish;
  const {get, click, copied} = await popup(t, async msg => {
    if (msg.action !== 'extractImagesFromUrl') return {status:'idle'};
    if (msg.url.endsWith('B0G3WSZCZT')) return {asin:'B0G3WSZCZT',mainImages:[cdn+'1.jpg',cdn+'2.jpg']};
    return new Promise(resolve => { finish = resolve; });
  });
  await click('[data-tab=images]');
  get('#img-input').value = 'B0G3WSZCZT B0HJW7P99J';
  await click('#btn-input-images');
  assert.equal(get('#btn-input-images').disabled, true);
  await click('#grid-main .img-tile');
  await click('#btn-copy-img-url');
  finish({asin:'B0HJW7P99J',mainImages:[cdn+'3.jpg']});
  await tick();
  assert.equal(get('#img-product').options.length, 2);
  assert.equal(get('#img-product').selectedIndex, 0);
  await click('#btn-copy-img-url');
  assert.deepEqual(copied, [cdn+'2.jpg',cdn+'2.jpg']);
});

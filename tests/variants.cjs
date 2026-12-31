const {test} = require("node:test");
const assert = require("node:assert/strict");
const {JSDOM} = require("jsdom");
const fs = require("node:fs");
const vm = require("node:vm");
test("lowercase path, active child, and conflicting selection",()=>{
 const {window:w}=new JSDOM('<span id=productTitle>Sample</span>',{url:"https://www.amazon.com/dp/b000000001",runScripts:"outside-only"});
 const read=()=>w.eval(fs.readFileSync("content.js","utf8"));
 assert.equal(read().asin,"B000000001");
 w.document.body.insertAdjacentHTML("beforeend",'<input id=ASIN value=B000000001><form id=addToCart><input type=hidden name=ASIN value=B000000002></form><div id=twister><li data-asin=B000000002 class=swatchSelect></li></div>');
 assert.equal(read().asin,"B000000002");
 w.document.querySelector("li").dataset.asin="B000000003";
 assert.match(read().error,/变体/);
 w.__amazonExtractMode="images";
 assert.match(read().error,/变体/);
 w.close();
});
test("download acknowledgement excludes failures",async()=>{
 let n=0;
 const ctx={chrome:{runtime:{onMessage:{addListener(){}}},downloads:{download:async()=>{if(++n===2)throw Error();return n;}}},setTimeout:fn=>fn()};
 vm.runInNewContext(fs.readFileSync("background.js","utf8"),ctx);
 const result=await ctx.downloadImages(["a.jpg","b.jpg","c.jpg"],"","image");
 assert.deepEqual({...result},{attempted:3,downloaded:2,failed:1});
});

test("concurrent starts share one job and late results cannot trigger a retry", async () => {
  let queries = 0, calls = 0, timeout, finish;
  const ctx = {
    chrome: {
      runtime: { onMessage: { addListener() {} } },
      storage: { local: { async get() { return {}; }, async set() {} } },
      tabs: { async query() { queries++; return []; }, async get() { return {status:"complete"}; } },
      scripting: { async executeScript({ files }) {
        calls++;
        if (files) return new Promise(resolve => { finish = resolve; });
      } }
    },
    setTimeout(fn) { timeout = fn; }, clearTimeout() {}
  };
  vm.runInNewContext(fs.readFileSync("background.js", "utf8"), ctx);
  await Promise.all([ctx.startOpenTabsScan(), ctx.startOpenTabsScan()]);
  assert.equal(queries, 1);
  const run = ctx.withTimeout(job => ctx.extractOpenTabTextFast({id:1}, job), 10000, "timeout");
  await new Promise(setImmediate);
  timeout();
  assert.equal((await run).error, "timeout");
  finish([{result:{bullets:[]}}]);
  await new Promise(setImmediate);
  assert.equal(calls, 2);
});

test("image selection drops stale inline gallery and resolves lazy A+ alongside loaded images", () => {
  const base = "https://m.media-amazon.com/images/I/";
  const {window:w} = new JSDOM('<input id=ASIN value=B000000002><img id=landingImage src="'+base+'blue.jpg">' +
    '<div id=altImages><li class=item data-asin=B000000001><img src="'+base+'red.jpg"></li></div>' +
    '<script>{"colorImages":{"initial":[{"hiRes":"'+base+'red.jpg"}]},"colorAsin":{}}</script>' +
    '<div id=aplus><img src="'+base+'one.jpg"><img src="data:," data-src="about:blank" data-a-lazy-src="'+base+'two.jpg"></div>',
    {url:"https://www.amazon.com/dp/B000000001",runScripts:"outside-only"});
  w.document.querySelector("#landingImage").dataset.aDynamicImage = JSON.stringify({[base+"red.jpg"]:[500,500]});
  w.__amazonExtractMode = "images";
  const result = w.eval(fs.readFileSync("content.js","utf8"));
  assert.deepEqual([...result.mainImages], [base+"blue.jpg"]);
  assert.deepEqual([...result.aplusImages], [base+"one.jpg",base+"two.jpg"]);
  w.close();
});

test("multi-dimension variants and unrelated add-to-cart forms do not trigger false ASIN conflict", () => {
  const { window: w } = new JSDOM(
    '<span id=productTitle>2D Jacket</span>' +
    '<ul id=feature-bullets><li>Warm fleece lining for winter wear</li></ul>' +
    '<form id=addToCart><input type=hidden name=ASIN value=B000BLACKL></form>' +
    '<div id=fbt><form action="/gp/product/handle-buy-box/add-to-cart"><input type=hidden name=ASIN value=B000ACCESS></form></div>' +
    '<div id=twister>' +
      '<div id=variation_color_name><li class=swatchSelect data-defaultasin=B000BLACKS></li></div>' +
      '<div id=variation_size_name><li class=swatchSelect data-asin=B000BLACKL></li></div>' +
    '</div>',
    { url: "https://www.amazon.com/dp/B000BLACKL", runScripts: "outside-only" }
  );
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', { get() { return this.textContent; } });
  Object.defineProperty(w.HTMLElement.prototype, 'offsetParent', { get() { return this.parentElement; } });
  const res = w.eval(fs.readFileSync("content.js", "utf8"));
  assert.equal(res.error, null);
  assert.equal(res.asin, "B000BLACKL");
  assert.equal(res.itemName, "2D Jacket");
  // Combined child ASIN after switching both Color and Size (swatches retain initial representative ASINs)
  w.history.replaceState({}, '', '/dp/B000COMBO1?th=1&psc=1');
  w.document.querySelector('#addToCart input').value = 'B000COMBO1';
  const combo = w.eval(fs.readFileSync("content.js", "utf8"));
  assert.equal(combo.error, null);
  assert.equal(combo.asin, "B000COMBO1");
  // Still detects lag if buybox ASIN matches neither dimension nor URL
  w.document.querySelector('#addToCart input').value = 'B000OLDOLD';
  assert.match(w.eval(fs.readFileSync("content.js", "utf8")).error, /变体/);
  w.close();
});

test("inline colorImages fallback resolves unswitched page and colorToAsin mapping", () => {
  const base = "https://m.media-amazon.com/images/I/";
  const { window: w } = new JSDOM(
    '<input id=ASIN value=B000000002>' +
    '<script>{"colorImages":{"Blue":[{"hiRes":"' + base + 'blue-hi.jpg"}]},"colorToAsin":{"Blue":{"asin":"B000000002"}}}</script>',
    { url: "https://www.amazon.com/dp/B000000001", runScripts: "outside-only" }
  );
  w.__amazonExtractMode = "images";
  const res = w.eval(fs.readFileSync("content.js", "utf8"));
  assert.deepEqual([...res.mainImages], [base + "blue-hi.jpg"]);
  w.close();
});

test("downloadImages infers safe extension for extensionless URLs", async () => {
  const filenames = [];
  const ctx = {
    chrome: {
      runtime: { onMessage: { addListener() {} } },
      downloads: { download: async (opts) => { filenames.push(opts.filename); return filenames.length; } }
    },
    URL,
    setTimeout: fn => fn()
  };
  vm.runInNewContext(fs.readFileSync("background.js", "utf8"), ctx);
  const res = await ctx.downloadImages(["https://m.media-amazon.com/images/I/noext?x=1", "https://m.media-amazon.com/images/I/pic.PNG"], "B000000001", "main");
  assert.deepEqual({ ...res }, { attempted: 2, downloaded: 2, failed: 0 });
  assert.deepEqual(filenames, ["Amazon_B000000001/main_01.jpg", "Amazon_B000000001/main_02.png"]);
});

test("popup image grid avoids inline onerror CSP violation and uses non-blocking notices on errors", async () => {
  const popupSrc = fs.readFileSync("popup.js", "utf8");
  assert.doesNotMatch(popupSrc, /\balert\s*\(/);
  const dom = new JSDOM(fs.readFileSync("popup.html", "utf8"), { runScripts: "outside-only" });
  dom.window.alert = () => { throw new Error("blocking alert() should not be called"); };
  dom.window.chrome = {
    runtime: {
      sendMessage: async (msg) => {
        if (msg.action === "startOpenTabsScan") throw new Error("boom");
        return { status: "idle" };
      }
    },
    storage: { onChanged: { addListener() {} } }
  };
  dom.window.eval(popupSrc);
  dom.window.renderImageGrid("main", ["https://m.media-amazon.com/images/I/test.jpg"]);
  const img = dom.window.document.querySelector("#grid-main img");
  assert.equal(img.getAttribute("onerror"), null);
  img.dispatchEvent(new dom.window.Event("error"));
  assert.equal(img.parentElement.style.opacity, "0.3");
  dom.window.document.getElementById("btn-scan").click();
  await new Promise(setImmediate);
  assert.equal(dom.window.document.getElementById("btn-scan").disabled, false);
  const notice = dom.window.document.getElementById("popup-notice");
  assert.equal(notice.classList.contains("visible"), true);
  assert.match(dom.window.document.getElementById("popup-notice-text").textContent, /boom/);
  dom.window.close();
});

test('unowned thumbnails and dynamic metadata cannot leak into a switched gallery', () => {
  const base = 'https://m.media-amazon.com/images/I/';
  const {window:w} = new JSDOM('<input id=ASIN value=B000000002><img id=landingImage src="'+base+'loading.gif">' +
    '<div id=altImages><li class=item><img src="'+base+'old.jpg"></li><li class=item data-asin=B000000002><img src="'+base+'blue.jpg"></li></div>',
    {url:'https://www.amazon.com/dp/B000000001',runScripts:'outside-only'});
  w.document.querySelector('#landingImage').dataset.aDynamicImage = JSON.stringify({[base+'old.jpg']:[500,500]});
  w.__amazonExtractMode = 'images';
  assert.deepEqual([...w.eval(fs.readFileSync('content.js','utf8')).mainImages], [base+'blue.jpg']);
  w.close();
});

test("explicit current main image takes priority over unowned stale image", () => {
  const base = "https://m.media-amazon.com/images/I/";
  const {window:w} = new JSDOM('<input id=ASIN value=B000000002><img id=landingImage src="'+base+'red.jpg">' +
    '<div id=imgTagWrapperId data-asin=B000000002><img src="'+base+'blue.jpg"></div>',
    {url:"https://www.amazon.com/dp/B000000001",runScripts:"outside-only"});
  w.__amazonExtractMode = "images";
  assert.deepEqual([...w.eval(fs.readFileSync("content.js","utf8")).mainImages], [base+"blue.jpg"]);
  w.close();
});

test("all A+ sections are merged without duplicates or unrelated product images", () => {
  const base = "https://m.media-amazon.com/images/I/";
  const {window:w} = new JSDOM(
    '<div id=aplusBrandStory_feature_div><img src="'+base+'brand.jpg"></div>' +
    '<div id=aplus><div class=aplus-v2><img src="'+base+'brand.jpg"><img data-src="'+base+'info.jpg">' +
    '<div data-asin=B000000002><img src="'+base+'other.jpg"></div></div></div>',
    {url:"https://www.amazon.com/dp/B000000001",runScripts:"outside-only"});
  w.__amazonExtractMode = "images";
  const result = w.eval(fs.readFileSync("content.js","utf8"));
  assert.deepEqual([...result.aplusImages], [base+"brand.jpg",base+"info.jpg"]);
  w.close();
});

test('wrapped initial gallery requires both the live ASIN and rendered main image', () => {
  const base = 'https://m.media-amazon.com/images/I/';
  const {window:w} = new JSDOM('<div id=twister></div><input id=ASIN value=B000000001>' +
    '<img id=landingImage src="'+base+'main._AC_SX679_.jpg"><script></script>',
    {url:'https://www.amazon.de/dp/B000000001',runScripts:'outside-only'});
  const read = (asin, main) => {
    const items = [{variant:'MAIN',hiRes:base+main+'._AC_SL1500_.jpg'},
      {variant:'PT01',hiRes:base+'detail.jpg'}, {variant:'PT02',asin:'B000000003',large:base+'other.jpg'}];
    w.document.querySelector('script').textContent =
      "'colorImages': { 'initial': A.$.parseJSON('"+JSON.stringify(items)+"') }, 'asin' : '"+asin+"'";
    w.__amazonExtractMode = 'images';
    return [...w.eval(fs.readFileSync('content.js','utf8')).mainImages];
  };
  assert.deepEqual(read('B000000001','main'), [base+'main.jpg',base+'detail.jpg']);
  assert.deepEqual(read('B000000002','main'), [base+'main.jpg']);
  assert.deepEqual(read('B000000001','stale'), [base+'main.jpg']);
  w.close();
});

test('B0G3WSZCZT secondary selection keeps all eight originals, including the folded photo', t => {
  const base = 'https://m.media-amazon.com/images/I/';
  const asin = 'B0G3WSZCZT';
  const ids = ['61sWc4y10XL', '71oaugfARfL', '71q82nKIGsL', '71zPhjBeHTL',
    '71L2EQ6tI0L', '71lZqQEjrnL', '81VCRKZTqcL', '719LWT3tG0L'];
  const items = ids.map((id, i) => ({
    variant: i ? 'PT0' + i : 'MAIN', hiRes: base + id + '._AC_SL1254_.jpg',
    large: base + 'small' + i + '._AC_.jpg', thumb: base + 'small' + i + '._AC_US100_.jpg'
  }));
  const wrapped = "'colorImages': { 'initial': A.$.parseJSON('" + JSON.stringify(items) + "') }, 'asin' : '" + asin + "'";
  const swatch = JSON.stringify({colorImages: {Yellow: [items[0]]}, colorToAsin: {Yellow: {asin}}});
  const {window:w} = new JSDOM(`
    <div id="twister"></div><input id="ASIN" value="${asin}">
    <div id="imageBlock">
      <ul>
        <li class="image item variant-MAIN" style="display:none"><img id="landingImage" src="${items[0].hiRes}"></li>
        <li class="image item variant-PT03 selected"><img data-a-image-name="mbAltImage" src="${base}${ids[3]}._AC_SX679_.jpg"></li>
      </ul>
      <ul>${items.slice(0, 7).map(item => '<li class="imageThumbnail"><img src="'+item.thumb+'"></li>').join('')}</ul>
    </div>
    <script>${swatch}</script><script id="gallery">${wrapped}</script>`,
    {url: 'https://www.amazon.com/dp/' + asin, runScripts: 'outside-only'});
  t.after(() => w.close());
  w.__amazonExtractMode = 'images';
  const read = () => [...w.eval(fs.readFileSync('content.js', 'utf8')).mainImages];
  const expected = ids.map(id => base + id + '.jpg');
  assert.deepEqual(read(), expected);
  const script = w.document.querySelector('#gallery');
  script.textContent = JSON.stringify({asin, colorImages: {initial: items}});
  assert.deepEqual(read(), expected);
  script.textContent = wrapped.replace(asin, 'B0GSR5HM34');
  assert.deepEqual(read(), expected.slice(0, 1));
  script.textContent = wrapped;
  const selected = w.document.querySelector('.selected img');
  selected.src = items[2].hiRes; // Same ASIN, but the slot and photo disagree.
  assert.deepEqual(read(), expected.slice(0, 1));
  selected.src = items[3].hiRes;
  selected.parentElement.dataset.asin = 'B0GSR5HM34';
  assert.deepEqual(read(), expected.slice(0, 1));
});

test('B0HNV9R6VG video selection retains eight originals, excluding the poster and stale variants', t => {
  const asin = 'B0HNV9R6VG';
  const base = 'https://m.media-amazon.com/images/I/';
  const ids = ['71sazerk8xL','91kihEO7TeL','81tCrSzwAHL','81G9Sd3rrLL',
    '81XDBDkdCxL','91Nkek4yyPL','9198vZ+JKjL','91f3q4fL9QL'];
  const small = ['41oc5-66uiL','51YizMoKjKL','51cuYmtcsUL','51xq5EwP3cL',
    '51sTwFuqilL','51WdibipKDL','51Dq72RG7-L','51cTdmHNIXL'];
  const items = ids.map((id, i) => ({
    variant: i ? 'PT0' + i : 'MAIN', hiRes: base + id + '._AC_SL1500_.jpg',
    thumb: base + small[i] + '._AC_US100_.jpg'
  }));
  const wrapped = "'colorImages':{'initial':A.$.parseJSON('" + JSON.stringify(items) + "')},'asin':'" + asin + "'";
  const swatch = JSON.stringify({colorImages:{Yellow:[items[0]]},colorToAsin:{Yellow:{asin}}});
  const {window:w} = new JSDOM(`
    <div id="twister"></div><input id="ASIN" value="${asin}">
    <div id="imageBlock">
      <ul id="main-image-container">
        <li class="image variant-MAIN" hidden><img id="landingImage" src="${items[0].hiRes}"></li>
        <li class="item vid-slide-height selected"><img src="${base}poster.jpg"></li>
      </ul>
      <ul id="altImages">
        ${items.slice(0,6).map(i=>'<li class="item imageThumbnail variant-'+i.variant+'"><img src="'+i.thumb+'"></li>').join('')}
        <li class="item videoThumbnail" data-asin="${asin}"><span class="a-button-selected"><img src="${base}poster.jpg"></span></li>
      </ul>
    </div>
    <script>${swatch}</script><script id="gallery">${wrapped}</script>`,
    {url:'https://www.amazon.com/dp/'+asin,runScripts:'outside-only'});
  t.after(() => w.close());
  w.__amazonExtractMode = 'images';
  const read = () => [...w.eval(fs.readFileSync('content.js','utf8')).mainImages];
  const expected = ids.map(id => base + id + '.jpg');
  const script = w.document.querySelector('#gallery');
  assert.deepEqual(read(), expected);
  script.textContent = wrapped.replace(asin, 'B0HNVHJGSZ');
  assert.deepEqual(read(), expected.slice(0,1));
  script.textContent = JSON.stringify({asin,colorImages:{initial:items}});
  assert.deepEqual(read(), expected);
  w.document.querySelector('.variant-PT03 img').src = base+'stale.jpg';
  assert.deepEqual(read(), expected.slice(0,1));
});

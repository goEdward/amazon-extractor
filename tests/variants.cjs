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

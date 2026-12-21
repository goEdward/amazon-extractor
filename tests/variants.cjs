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

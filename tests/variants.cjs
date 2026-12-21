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

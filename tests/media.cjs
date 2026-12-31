const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync('content.js', 'utf8');
const base = 'https://m.media-amazon.com/images/';
const asin = 'B0GQL923ZG';

function page(t, html) {
  const {window} = new JSDOM(html, {url:'https://www.amazon.com/dp/' + asin,runScripts:'outside-only'});
  t.after(() => window.close());
  window.__amazonExtractMode = 'images';
  return window;
}

test('ASIN input waits for the gallery after the WebP placeholder, without waiting for network completion', async t => {
  const items = ['519fkhYsAQL','81QhBmhax1L','71RVTWsH1yL','71cWdC13iLL','81g8kRkcWJL','71cpu6SA9BL','71LMgvBPtSL']
    .map((id,index) => ({variant:index?'PT0'+index:'MAIN',hiRes:base+'I/'+id+'._AC_SL1500_.jpg'}));
  const w = page(t, '<img id=landingImage src="'+base+'I/519fkhYsAQL._AC_SY300_SX300_QL70_FMwebp_.jpg"><div id=twister></div>');
  w.__amazonExtractFromInput = true;
  assert.equal(w.document.readyState,'loading');
  const pending = w.eval(script);
  const gallery = w.document.createElement('script');
  gallery.textContent = "'colorImages':{'initial':A.$.parseJSON('"+JSON.stringify(items)+"')},'asin':'"+asin+"'";
  w.document.body.appendChild(gallery);
  const result = await pending;
  assert.deepEqual([...result.mainImages],items.map(i=>i.hiRes.replace('._AC_SL1500_','')));
});

test('gallery MP4 wins over HLS, A+ escapes decode and only actual customer reviews are included', async t => {
  const url = base+'S/id/default.jobtemplate.mp4.480.mp4';
  const playlist = base+'S/review.m3u8';
  const w = page(t,'<img id=landingImage src="'+base+'I/one.jpg"><script></script><script></script>'+
    '<div id=aplus><script></script></div><div data-video-items></div><video src="'+base+'S/ads.mp4"></video>');
  const scripts = w.document.scripts;
  scripts[0].textContent = JSON.stringify({mediaAsin:asin,colorImages:{}, videos:[{url:base+'S/id/default.jobtemplate.hls.m3u8'}],videosData:null});
  scripts[1].textContent = "'colorImages':{},'asin':'"+asin+"','videos':A.$.parseJSON('"+JSON.stringify([{url}])+"')";
  scripts[2].textContent = 'initVideo({videoUrl:"https:\\/\\/m.media\\-amazon.com\\/images\\/S\\/aplus.m3u8"})';
  const review = {productAsin:asin,creatorType:'Customer',fullReviewLink:'/gp/customer-reviews/R123',videoURL:playlist};
  w.document.querySelector('[data-video-items]').dataset.videoItems = JSON.stringify([
    review,review,{...review,creatorType:'Influencer',videoURL:base+'S/sponsored.mp4'},
    {...review,videoURL:base+'S/another.mp4',relatedProductsAsins:'B000000001'},
    {...review,videoURL:'https://media-amazon.com.invalid/fake.mp4'}
  ]);
  const result = await w.eval(script);
  assert.deepEqual(Array.from(result.videos,v=>[v.source,v.url]),[
    ['gallery',url],['aplus',base+'S/aplus.m3u8'],['review',playlist]
  ]);
});

test('direct customer videos are scoped to a review and reject unrelated videos', async t => {
  const w = page(t,'<div data-hook="review"><video><source src="'+base+'S/a.mp4"></video></div>'+
    '<div data-hook="review" data-asin="B000000002"><video src="'+base+'S/no.mp4"></video></div>');
  const result=await w.eval(script);
  assert.deepEqual(Array.from(result.videos,v=>v.url),[base+'S/a.mp4']);
  assert.equal(result.error,null);
});

test('verification pages have a specific result and no product URLs', async t => {
  const w = page(t,'');
  w.history.replaceState({},'', '/checkpoint/continue');
  const result=await w.eval(script);
  assert.equal(result.blocked,true);
  assert.match(result.error,/验证/);
  assert.equal(result.url,undefined);
});

test('HLS chooses highest bandwidth and assembles packets in sequence. Unsupported playlists stop before fetching segments', async () => {
  const source = fs.readFileSync('hls.js','utf8');
  const files = {
    'master.m3u8':'#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=10\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=20\nhigh.m3u8',
    'high.m3u8':'#EXTM3U\n#EXTINF:3,\nfirst.ts\n#EXTINF:2,\nlast.ts\n#EXT-X-ENDLIST',
    'protected.m3u8':'#EXTM3U\n#EXT-X-KEY:METHOD=AES-128\n#EXTINF:3,\nfirst.ts\n#EXT-X-ENDLIST',
    'foreign.m3u8':'#EXTM3U\n#EXTINF:3,\nhttps://other.test/test.ts\n#EXT-X-ENDLIST'
  };
  const calls=[];
  const context={URL,AbortController,AbortSignal,Blob,fetch:async (u,opts)=>{
    calls.push(u.href);
    assert.equal(opts.credentials,'omit');
    const name=u.pathname.split('/').pop();
    if(files[name]) return new Response(files[name]);
    const packet=new Uint8Array(188);packet[0]=0x47;packet[1]=name==='first.ts'?1:2;
    if(packet[1]===1)await new Promise(setImmediate);
    return new Response(packet);
  }};
  vm.runInNewContext(source,context);
  const load=name=>context.loadHlsVideo(base+name,()=>{});
  const result=new Uint8Array(await (await load('master.m3u8')).arrayBuffer());
  assert.deepEqual([result.length,result[1],result[189]],[376,1,2]);
  assert.equal(calls.length,4);
  await assert.rejects(load('protected.m3u8'),/不支持/);
  await assert.rejects(load('foreign.m3u8'),/不支持/);
  assert.equal(calls.length,6);
});

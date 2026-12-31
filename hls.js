// Popup-only helper. Read unencrypted, finite MPEG-TS playlists from the
// media URL supplied by the product, with no cookies or cross-site redirects.
async function loadHlsVideo(rawUrl, progress) {
  const master = new URL(rawUrl);
  if (master.protocol !== 'https:' || master.username || master.password || master.port ||
      !/(^|\.)(media-amazon\.com|images-amazon\.com|ssl-images-amazon\.com|amazonvideo\.com)$/i.test(master.hostname)) {
    throw Error('不支持该媒体来源');
  }
  const controller = new AbortController();
  const limit = 250 * 1024 * 1024;
  const unsupported = '不支持该播放清单，请复制链接播放';
  let bytes = 0;
  async function request(url, playlist) {
    if (url.origin !== master.origin || url.username || url.password ||
        !(playlist ? /\.m3u8$/i : /\.ts$/i).test(url.pathname)) throw Error(unsupported);
    const response = await fetch(url, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]),
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer'
    });
    if (!response.ok) throw Error('视频请求失败 HTTP ' + response.status);
    if (playlist) {
      const text = (await response.text()).trim();
      if (!text.startsWith('#EXTM3U') || /^#EXT-X-(?:KEY|SESSION-KEY|MAP|BYTERANGE|DISCONTINUITY|MEDIA:)/m.test(text))
        throw Error(unsupported);
      return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    }
    const data = new Uint8Array(await response.arrayBuffer());
    bytes += data.length;
    if (bytes > limit) throw Error('视频超过 250 MB，请复制链接播放');
    if (data.length < 188 || data[0] !== 0x47 || data.length % 188) throw Error(unsupported);
    return data;
  }
  let url = master;
  let lines = await request(url, true);
  const levels = [];
  lines.forEach((line, index) => {
    if (!line.startsWith('#EXT-X-STREAM-INF:') || !lines[index + 1]) return;
    const bandwidth = Number(line.match(/\bBANDWIDTH=(\d+)/)?.[1]) || 0;
    levels.push({ url: new URL(lines[index + 1], master), bandwidth });
  });
  if (levels.length) {
    url = levels.sort((a, b) => b.bandwidth - a.bandwidth)[0].url;
    lines = await request(url, true);
  }
  if (!lines.includes('#EXT-X-ENDLIST')) throw Error(unsupported);
  const parts = lines.filter(line => !line.startsWith('#')).map(path => new URL(path, url));
  if (!parts.length || parts.length > 300 || lines.filter(l => l.startsWith('#EXTINF:')).length !== parts.length)
    throw Error(unsupported);
  const chunks = new Array(parts.length);
  let next = 0, done = 0;
  async function readNext() {
    while (next < parts.length) {
      const index = next++;
      chunks[index] = await request(parts[index], false);
      progress(++done, parts.length);
    }
  }
  try {
    await Promise.all([readNext(), readNext(), readNext()]);
    return new Blob(chunks, {type: 'video/mp2t'});
  } finally {
    controller.abort();
  }
}

// content.js — injected into Amazon product & search pages
// Supports three modes: 'text' (title+bullets), 'images' (main/alt/aplus), and 'search' (search results title/ASIN)

(function () {

  // ── Shared helpers ───────────────────────────────────────────────

  function visible(el) {
    for (; el; el = el.parentElement) {
      const style = window.getComputedStyle(el);
      if (el.matches('[hidden],.aok-hidden,.a-hidden') || style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  }

  function getAsin() {
    const path = window.location.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:\/|$)/i)?.[1].toUpperCase();
    const valid = v => /^[a-z0-9]{10}$/i.test(v || '') ? v.toUpperCase() : '';
    const boxes = new Set(), selected = new Set();
    const groups = new Map();
    for (const input of document.querySelectorAll('#addToCart input[name="ASIN" i],#buybox input[name="ASIN" i],#buyNow input[name="ASIN" i],#desktop_buybox input[name="ASIN" i],#buybox_feature_div form[action*="add-to-cart"] input[name="ASIN" i],#qualifiedBuybox form[action*="add-to-cart"] input[name="ASIN" i]')) {
      if (!input.matches(':disabled') && valid(input.value) && visible(input.parentElement)) boxes.add(valid(input.value));
    }
    for (const el of document.querySelectorAll(':is(#twister,[id^="variation_"],[id^="inline-twister"]) :is(.swatchSelect,.a-button-selected,[aria-checked=true],[aria-selected=true],option:checked)')) {
      const card = el.closest('[data-asin],[data-defaultasin]');
      const value = valid(card?.dataset.asin) || valid(card?.dataset.defaultasin);
      if (!value || !visible(card)) continue;
      selected.add(value);
      const group = card.closest('[id^="variation_"],[id^="inline-twister-row-"],#twister') || card;
      if (!groups.has(group)) groups.set(group, new Set());
      groups.get(group).add(value);
    }
    const input = [...document.querySelectorAll('#ASIN')].find(el => !el.matches(':disabled') && valid(el.value) && visible(el.parentElement));
    const current = [...boxes][0] || valid(input?.value);
    const sameGroupConflict = Array.from(groups.values()).some(set => set.size > 1);
    const multiDimAligned = groups.size > 1 && current === path;
    if (boxes.size > 1 || sameGroupConflict) return '';
    if (current && selected.size && !selected.has(current) && !multiDimAligned) return '';
    if (!current && selected.size > 1) return '';
    return current || [...selected][0] || path || '';
  }

  // Convert any Amazon image URL to highest-res version
  function toHiRes(url) {
    if (!url) return null;
    try {
      url = url.split('?')[0];
      url = url.replace(/\._[a-z0-9_,]+_\./i, '.');
      return url;
    } catch (e) {
      return url;
    }
  }

  function isValidImageUrl(url) {
    if (!url) return false;
    try {
      const u = new URL(url, window.location.href);
      const h = u.hostname.toLowerCase();
      return (h === 'm.media-amazon.com' || h.endsWith('.media-amazon.com') ||
              h === 'images-amazon.com' || h.endsWith('.images-amazon.com')) &&
             u.pathname.includes('/images/');
    } catch (_) { return false; }
  }

  function imageSource(img) {
    return ['src', 'data-src', 'data-a-lazy-src']
      .map(name => img.getAttribute(name))
      .find(src => isValidImageUrl(src) && !/\/(?:transparent[-_\w]*|pixel|spacer|blank|loading|placeholder)\./i.test(src));
  }

  function dedupe(arr) {
    const seen = new Set();
    return arr.filter(u => {
      if (!u || seen.has(u)) return false;
      seen.add(u);
      return true;
    });
  }

  function normalizeText(text) {
    return (text || '').replace(/\s+/g, ' ').trim();
  }

  function isHidden(el) {
    if (!el) return true;
    const style = window.getComputedStyle(el);
    return style.display === 'none' || style.visibility === 'hidden' || el.offsetParent === null;
  }

  const ABOUT_ITEM_RE = /about this item|info zu diesem artikel|à propos de cet article|a propos de cet article|acerca de este producto|sobre este art[ií]culo|informazioni su questo articolo|informazioni su questo prodotto|over dit item|om denna artikel|o tym produkcie|حول هذا المنتج|इस आइटम के बारे में|この商品について|关于此商品|關於此商品/i;

  // ── Text extraction ──────────────────────────────────────────────

  function belongsToProduct(el, asin) {
    const owner = el.closest('[data-asin]')?.dataset.asin?.toUpperCase();
    return (!owner || owner === asin) && visible(el);
  }

  function extractNameAndHighlights(titleEl, asin) {
    const scope = document.querySelector('#centerCol') || document.querySelector('#dp') || document;
    const fieldSelector = '[id], [data-feature-name], [data-csa-c-content-id], [itemprop]';
    const fields = Array.from(scope.querySelectorAll(fieldSelector));
    const fieldKey = value => (value || '').toLowerCase().replace(/[^a-z]/g, '').replace(/featurediv$/, '');
    const isField = (el, key) => ['id', 'data-feature-name', 'data-csa-c-content-id', 'itemprop']
      .some(attr => fieldKey(el.getAttribute(attr)) === key);
    const highlightRoots = fields.filter(el => isField(el, 'itemhighlights') && !isHidden(el));
    // Amazon renders Item Highlights below the name without a visible field label.
    const titleSection = titleEl && titleEl.closest('#titleSection');
    if (titleSection) {
      highlightRoots.push(...Array.from(titleSection.querySelectorAll('.dp-title-differentiators'))
        .filter(el => !isHidden(el)));
    }
    const labelText = el => normalizeText(el.innerText || el.textContent).replace(/[:：]$/, '').toLowerCase();
    const labels = Array.from(scope.querySelectorAll('h2, h3, h4, span, legend'))
      .filter(el => labelText(el) === 'item highlights' && !isHidden(el));
    // Only use a list directly associated with the field label, never a broad ancestor.
    for (const label of labels) {
      const next = label.nextElementSibling || (label.parentElement && label.parentElement.nextElementSibling);
      if (next && next.matches('ul, ol') && !isHidden(next)) highlightRoots.push(next);
    }
    const roots = dedupe(highlightRoots).filter(el => belongsToProduct(el, asin));
    const read = el => normalizeText(el.innerText || el.textContent);
    const itemHighlights = dedupe(roots.flatMap(root => {
      const items = Array.from(root.querySelectorAll('li'));
      if (items.length) return items.filter(el => !el.querySelector('li') &&
        !isHidden(el) && belongsToProduct(el, asin)).map(read).filter(Boolean);
      const copy = root.cloneNode(true);
      copy.querySelectorAll('h2, h3, h4, span, legend').forEach(el => {
        if (labelText(el) === 'item highlights') el.remove();
      });
      const value = normalizeText(copy.textContent);
      return value && value.toLowerCase() !== 'item highlights' ? [value] : [];
    }));
    const nameEl = fields.find(el => isField(el, 'itemname') && !isHidden(el) && belongsToProduct(el, asin)) || titleEl;
    let itemName = '';
    if (nameEl) {
      if (roots.some(root => nameEl.contains(root))) {
        const copy = nameEl.cloneNode(true);
        const originalNodes = Array.from(nameEl.querySelectorAll('*'));
        const copiedNodes = Array.from(copy.querySelectorAll('*'));
        originalNodes.forEach((el, index) => {
          if (roots.includes(el) || labels.includes(el) || isHidden(el)) copiedNodes[index].remove();
        });
        itemName = normalizeText(copy.textContent);
      } else {
        itemName = read(nameEl);
      }
    }
    return { itemName, itemHighlights, highlightRoots: roots };
  }

  function extractTextData() {
    const result = { url: window.location.href, title: '', itemName: '', itemHighlights: [], bullets: [], asin: getAsin(), error: null };
    try {
      let titleEl;
      for (const selector of ['#productTitle', 'h1.a-size-large', 'span[id*="title"]']) {
        titleEl = Array.from(document.querySelectorAll(selector)).find(el => belongsToProduct(el, result.asin));
        if (titleEl) break;
      }
      const fields = extractNameAndHighlights(titleEl, result.asin);
      result.itemName = fields.itemName;
      result.itemHighlights = fields.itemHighlights;
      result.title = result.itemName;

      const JUNK = [
        'Make sure this fits', 'make sure this fits',
        'Enter your model number', 'See more', 'Read more',
        'to make sure this fits', 'Report an issue with this product',
        'Weitere Produktdetails', 'Ein Problem mit diesem Produkt melden',
        'Mehr erfahren', 'Mehr anzeigen'
      ];
      const isBulletJunk = t => {
        const text = normalizeText(t);
        return !text || text.length < 5 || JUNK.some(j => text.toLowerCase().includes(j.toLowerCase()));
      };
      const hasAboutHeading = el => ABOUT_ITEM_RE.test(normalizeText(el && el.innerText));
      const collectBullets = root => {
        if (!root || isHidden(root)) return [];
        const items = Array.from(root.querySelectorAll('li .a-list-item, li'))
          .filter(el => !isHidden(el) && belongsToProduct(el, result.asin))
          .filter(el => !fields.highlightRoots.some(highlights => highlights.contains(el)))
          .filter(el => el.tagName.toLowerCase() !== 'li' || !el.querySelector('.a-list-item'))
          .map(el => normalizeText(el.innerText || el.textContent))
          .filter(t => !isBulletJunk(t));
        return dedupe(items).slice(0, 8);
      };
      const bestCandidate = candidates => {
        let best = null;
        for (const candidate of candidates) {
          const bullets = collectBullets(candidate.root);
          if (!bullets.length) continue;
          const score = candidate.score + Math.min(bullets.length, 5);
          if (!best || score > best.score) best = { score, bullets };
        }
        return best ? best.bullets : [];
      };

      const bulletRootSelectors = [
        '#feature-bullets',
        '#feature-bullets_feature_div',
        '#featurebullets_feature_div',
        '#feature-bullets-btf',
        '[data-feature-name="featurebullets"]',
        '[data-csa-c-content-id*="feature-bullets"]',
        '[data-csa-c-content-id*="featurebullets"]',
        '[cel_widget_id*="feature-bullets"]',
        '[cel_widget_id*="featurebullets"]'
      ];

      const candidates = [];
      bulletRootSelectors.forEach((sel, index) => {
        document.querySelectorAll(sel).forEach(root => {
          candidates.push({
            root,
            score: 100 - index + (hasAboutHeading(root) ? 25 : 0)
          });
        });
      });

      // Some layouts place "About this item" next to the list instead of on the same root.
      const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, legend, .a-size-base, .a-size-medium, .a-text-bold, span'))
        .filter(hasAboutHeading);
      for (const heading of headings) {
        const section = heading.closest('[id*="feature"], [data-feature-name], [cel_widget_id], .a-section') ||
                        heading.parentElement;
        candidates.push({ root: section, score: 90 });
        let sibling = heading.parentElement && heading.parentElement.nextElementSibling;
        for (let i = 0; sibling && i < 6; i++, sibling = sibling.nextElementSibling) {
          candidates.push({ root: sibling, score: 80 - i });
        }
      }

      result.bullets = bestCandidate(candidates);

      // Last-resort fallback only: broad selectors can match variation swatches or plugin panels.
      if (result.bullets.length === 0) {
        result.bullets = bestCandidate([
          { root: document.querySelector('#productFactsDesktop_feature_div'), score: 40 },
          { root: document.querySelector('#productFactsDesktopExpander_feature_div'), score: 40 },
          { root: document.querySelector('#itembox-desktop'), score: 30 },
          ...Array.from(document.querySelectorAll('.a-unordered-list.a-vertical.a-spacing-mini'))
            .map(root => ({ root, score: 10 }))
        ]);
      }

      if (!result.title && result.bullets.length === 0)
        result.error = '未检测到商品数据，请确认页面已完全加载';
    } catch (e) {
      result.error = e.message;
    }
    return result;
  }

  // ── Image extraction ─────────────────────────────────────────────

  // Only read media attached to the product's gallery, A+ modules and
  // customer reviews. The rest of the page contains many unrelated ads.
  function extractVideos(asin) {
    const videos = new Map();
    const clean = value => String(value || '').replace(/\\u([0-9a-f]{4})|\\x([0-9a-f]{2})/gi,
      (_, u, x) => String.fromCharCode(parseInt(u || x, 16))).replace(/\\([/\\-])/g, '$1').replace(/&amp;/g, '&');
    function mediaUrl(value) {
      try {
        const u = new URL(clean(value), location.href);
        if (u.protocol !== 'https:' || u.username || u.password || u.port ||
          !/(^|\.)(media-amazon\.com|images-amazon\.com|ssl-images-amazon\.com|amazonvideo\.com)$/i.test(u.hostname)) return '';
        return u.href;
      } catch { return ''; }
    }
    function add(source, raw, meta = {}) {
      const url = mediaUrl(raw);
      if (!url) return;
      const path = new URL(url).pathname;
      const format = path.match(/\.(mp4|m3u8|webm|mov)$/i)?.[1].toLowerCase();
      if (!format || /(?:\/|[._-])(?:preview|trailerclip)[._/-]/i.test(path)) return;
      // Amazon publishes the same asset as MP4 in the gallery and HLS in
      // the player. Prefer the direct file, without inventing a new URL.
      const key = source + ':' + path.replace(/\/default\.jobtemplate\.[^/]+$/i, '/');
      const existing = videos.get(key);
      if (existing && (existing.format !== 'm3u8' || format === 'm3u8')) return;
      videos.set(key, {
        source, url, format,
        title: normalizeText(meta.title || '').slice(0, 140),
        poster: mediaUrl(meta.slateUrl || meta.videoImageUrl || meta.poster || meta.thumb),
        duration: String(meta.durationTimestamp || meta.formattedDuration || '').slice(0, 12)
      });
    }
    function json(value) {
      try { return JSON.parse(value); } catch { return null; }
    }
    function ownerMatches(el) {
      const owner = el.closest('[data-asin]')?.dataset.asin;
      return !/^[a-z0-9]{10}$/i.test(owner || '') || owner.toUpperCase() === asin;
    }
    for (const script of document.querySelectorAll('script:not([src])')) {
      const text = script.textContent || '';
      if (!text.includes('colorImages') || !text.includes('videos')) continue;
      const wrapped = /['"]videos['"]\s*:\s*(?:A\.\$\.parseJSON|JSON\.parse)\(\s*'((?:\\.|[^'\\])*)'\s*\)/.exec(text);
      const owner = text.match(/['"]mediaAsin['"]\s*:\s*['"]([a-z0-9]{10})['"]/i)?.[1]
        || text.match(/'asin'\s*:\s*'([a-z0-9]{10})'/i)?.[1] || json(text)?.asin;
      if (String(owner).toUpperCase() !== asin) continue;
      const list = wrapped ? json(wrapped[1].replace(/\\'/g, "'"))
        : json(text.match(/"videos"\s*:\s*(\[[\s\S]*?\])\s*,\s*"(?:videosData|totalVideoCount|title)"/)?.[1]) || json(text)?.videos;
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item || (item.productAsin && item.productAsin !== asin)) continue;
        add('gallery', item.url || item.videoURL || item.videoUrl, item);
      }
    }

    const sections = {
      gallery: '#imageBlock, #main-image-container, #altImages',
      aplus: '#aplus, .aplus-v2, #aplus3P_feature_div, #aplusBrandStory_feature_div, #dpx-aplus-product-description_feature_div, [id^="btfContent"][id$="_feature_div"]',
      review: '[data-hook="review"], .review-video, [data-hook="review-video"]'
    };
    for (const [source, selector] of Object.entries(sections)) {
      for (const root of document.querySelectorAll(selector)) {
        if (!ownerMatches(root)) continue;
        for (const el of root.querySelectorAll('video, video source, [data-video-url], [data-video-src], input.video-url, .video-url')) {
          if (!ownerMatches(el)) continue;
          const player = el.closest('video');
          const meta = {poster: player?.poster, title: player?.getAttribute('aria-label')};
          for (const url of [el.getAttribute('src'), el.dataset.src, el.dataset.videoUrl, el.dataset.videoSrc, el.value]) {
            if (url) add(source, url, meta);
          }
        }
        for (const el of root.querySelectorAll('script:not([src]), [data-video-config], [data-video-player], [data-a-video]')) {
          if (!ownerMatches(el)) continue;
          const raw = el.tagName === 'SCRIPT' ? el.textContent :
            el.dataset.videoConfig || el.dataset.videoPlayer || el.dataset.aVideo;
          if (!raw) continue;
          const poster = raw.match(/["']?(?:poster|slateUrl|videoImageUrl)["']?\s*:\s*["']([^"']+)["']/i)?.[1];
          for (const match of raw.matchAll(/["']?(?:videoUrl|videoSrc|contentUrl|streamingUrl)["']?\s*:\s*["']([^"']+)["']/gi)) {
            add(source, match[1], {poster});
          }
        }
      }
    }
    // The public product-video carousel also holds customer review videos
    // separate from the visible review cards. Ignore influencer recommendations.
    for (const el of document.querySelectorAll('[data-video-items]')) {
      const items = json(el.dataset.videoItems);
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (item?.productAsin !== asin || item.creatorType !== 'Customer' ||
            !/\/customer-reviews\/[A-Z0-9]+/i.test(item.fullReviewLink || '')) continue;
        const related = String(item.relatedProductsAsins || '').split(/[\s,]+/).filter(Boolean);
        if (related.length && !related.includes(asin)) continue;
        add('review', item.videoURL || item.videoUrl, item);
      }
    }
    return Array.from(videos.values());
  }

  function extractImages() {
    const asin = getAsin();
    const result = {
      url: window.location.href,
      asin,
      mainImages: [],
      aplusImages: [],
      videos: [],
      error: null
    };

    try {
      const hiResSet = [];

      const pathAsin = window.location.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:\/|$)/i)?.[1].toUpperCase() || '';
      const variant = (asin && asin !== pathAsin) || document.querySelector('#twister, [id^="variation_"], #twister-plus-inline-twister');
      const owned = img => asin && img.closest('[data-asin]')?.dataset.asin?.toUpperCase() === asin;
      const currentImage = img => {
        const owner = img.closest('[data-asin]')?.dataset.asin?.toUpperCase();
        return (!owner || owner === asin) && visible(img);
      };
      // Prefer the rendered image when a variant switch leaves old metadata.
      const mainCandidates = Array.from(document.querySelectorAll('#landingImage, #imgTagWrapperId img'));
      const landingImg = mainCandidates.find(img => owned(img) && currentImage(img)) ||
        mainCandidates.find(currentImage);
      if (landingImg) {
        const allowMetadata = !variant || owned(landingImg);
        let src = imageSource(landingImg);
        if (!allowMetadata && src !== landingImg.getAttribute('src')) src = null;
        if (!src && allowMetadata) {
          try {
            const map = JSON.parse(landingImg.getAttribute('data-a-dynamic-image') || '{}');
            src = Object.entries(map).filter(([url]) => isValidImageUrl(url))
              .sort((a, b) => b[1][0] - a[1][0])[0]?.[0];
          } catch (_) {}
        }
        if (src) hiResSet.push(toHiRes(src));
        else if (owned(landingImg)) {
          hiResSet.push(toHiRes(landingImg.getAttribute('data-old-hires')));
        }
      }

      // Method B: Alt thumbnail images -> hi-res
      const altImgEls = document.querySelectorAll(
        '#altImages li.item img, #altImages .a-button-thumbnail img, .imageThumbnail img'
      );
      altImgEls.forEach(img => {
        if (img.closest('.videoThumbnail, .videoBlockIngress')) return;
        if (!currentImage(img) || (variant && !owned(img))) return;
        const src = imageSource(img);
        if (isValidImageUrl(src)) hiResSet.push(toHiRes(src));
      });

      function parseJsonObjectAfter(text, keyRe) {
        const m = keyRe.exec(text);
        if (!m) return null;
        let idx = m.index + m[0].length;
        while (idx < text.length && /\s/.test(text[idx])) idx++;
        if (text[idx] !== '{') return null;
        let depth = 0, inStr = false, quote = '', esc = false;
        for (let i = idx; i < text.length; i++) {
          const ch = text[i];
          if (inStr) {
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === quote) inStr = false;
          } else if (ch === '"' || ch === "'") {
            inStr = true;
            quote = ch;
          } else if (ch === '{') {
            depth++;
          } else if (ch === '}') {
            depth--;
            if (depth === 0) {
              try { return JSON.parse(text.slice(idx, i + 1)); } catch (_) { return null; }
            }
          }
        }
        return null;
      }

      // Selecting a secondary photo hides #landingImage. Match the visible slot
      // (MAIN, PT01, ...) to its own full-size image, never to a thumbnail ID.
      const selectedImg = Array.from(document.querySelectorAll(
        '#imageBlock li.image.selected img, #main-image-container li.image.selected img'
      )).find(currentImage);
      const shownImg = selectedImg || landingImg;
      const slot = shownImg?.closest('li.image')?.className.match(/\bvariant-([A-Z0-9]+)\b/)?.[1];
      const shown = toHiRes(shownImg?.getAttribute('src'));
      // A video hides all the photos. Validate its gallery against the visible
      // photo strip, whose CDN IDs can differ from the full-size image IDs.
      const videoSelected = !selectedImg && Array.from(document.querySelectorAll(
        '#main-image-container .vid-slide-height.selected, #imageBlock .videoThumbnail .a-button-selected, ' +
        '#altImages .videoThumbnail [aria-checked="true"]'
      )).some(currentImage);
      let strip;
      function matchesPhotoStrip(items) {
        strip ??= Array.from(document.querySelectorAll('#imageBlock .imageThumbnail img, #altImages .imageThumbnail img'))
          .filter(img => visible(img) && !img.closest('.videoThumbnail, .videoBlockIngress'));
        return strip.length >= 2 && strip.every((img, index) => {
          const item = items[index];
          const thumb = imageSource(img);
          if (!item || !thumb || !currentImage(img) || (item.asin && String(item.asin).toUpperCase() !== asin)) return false;
          const position = img.closest('.imageThumbnail').className.match(/\bvariant-([A-Z0-9]+)\b/)?.[1];
          return (!position || !item.variant || position === item.variant) &&
            [item.thumb, item.large, item.hiRes].some(url => isValidImageUrl(url) && toHiRes(url) === toHiRes(thumb));
        });
      }
      function matchesGallery(items) {
        if (!Array.isArray(items)) return false;
        if (videoSelected) return matchesPhotoStrip(items);
        if (!shown) return false;
        return items.some(item => item && (!item.asin || String(item.asin).toUpperCase() === asin)
          && (!slot || item.variant === slot)
          && [item.hiRes, item.large].some(url => isValidImageUrl(url) && toHiRes(url) === shown));
      }

      // Parse the gallery as data only. The swatch map may contain just one photo.
      function verifiedGallery(text, groups) {
        if ((!shown && !videoSelected) || !/['"]colorImages['"]\s*:/.test(text)) return;
        if (groups?.initial && matchesGallery(groups.initial)) {
          try {
            if (JSON.parse(text)?.asin?.toUpperCase() === asin) return groups.initial;
          } catch (_) {}
        }
        const raw = /['"]colorImages['"]\s*:\s*\{\s*['"]initial['"]\s*:\s*(?:A\.\$\.parseJSON|JSON\.parse)\(\s*'(\[[^']*\])'\s*\)/.exec(text);
        if (!raw) return;
        // An individual photo may carry its own ASIN. Only match the enclosing one.
        const owner = /['"]asin['"]\s*:\s*['"]([A-Z0-9]{10})['"]/i.exec(text.replace(raw[0], ''))?.[1];
        if (owner && owner.toUpperCase() !== asin) return;
        try {
          const items = JSON.parse(raw[1]);
          if (!owner && (asin !== pathAsin || !matchesPhotoStrip(items))) return;
          if (matchesGallery(items)) return items;
        } catch (_) {}
      }

      let fullGallery = [];
      for (const script of document.querySelectorAll('script:not([src])')) {
        const text = script.textContent || '';
        const groups = parseJsonObjectAfter(text, /['"]colorImages['"]\s*:/);
        const gallery = verifiedGallery(text, groups);
        if (gallery) {
          const photos = dedupe(gallery
            .filter(item => item && (!item.asin || String(item.asin).toUpperCase() === asin))
            .map(item => toHiRes([item.hiRes, item.large].find(isValidImageUrl))));
          if (photos.length > fullGallery.length) fullGallery = photos;
          continue;
        }
        if (!groups || typeof groups !== 'object') continue;
        let matchedKey = Array.isArray(groups[asin]) ? asin : '';
        if (!matchedKey) {
          const colorMap = parseJsonObjectAfter(text, /['"]color(?:To)?Asin['"]\s*:/);
          if (colorMap && typeof colorMap === 'object') {
            for (const [colorName, meta] of Object.entries(colorMap)) {
              const mapped = typeof meta === 'string' ? meta : (meta && meta.asin);
              if (mapped && String(mapped).toUpperCase() === asin && Array.isArray(groups[colorName])) {
                matchedKey = colorName;
                break;
              }
            }
          }
        }
        const items = matchedKey
          ? groups[matchedKey]
          : (asin && !variant && !videoSelected && asin === pathAsin && Array.isArray(groups.initial) ? groups.initial : []);
        for (const item of items) {
          if (item && item.asin && String(item.asin).toUpperCase() !== asin) continue;
          const src = [item && item.hiRes, item && item.large].find(isValidImageUrl);
          if (src) hiResSet.push(toHiRes(src));
        }
      }

      // The same photo can have different CDN IDs for the thumb and the original.
      // Keep the gallery order, including photos behind the last “N+” thumbnail.
      result.mainImages = fullGallery.length > 1 ? fullGallery :
        dedupe([...fullGallery, ...hiResSet].filter(isValidImageUrl));

      // ── A+ images ─────────────────────────────────────────────────
      const aplusUrls = [];
      const collectAplus = selector => {
        document.querySelectorAll(selector).forEach(img => {
          const owner = img.closest('[data-asin]')?.dataset.asin;
          if (/^[a-z0-9]{10}$/i.test(owner || '') && owner.toUpperCase() !== asin) return;
          const src = imageSource(img);
          if (src) aplusUrls.push(toHiRes(src));
        });
      };
      collectAplus(':is(#aplus, #aplusBrandStory_feature_div, #aplus3P_feature_div, .aplus-v2, #dpx-aplus-product-description_feature_div) img');
      if (!aplusUrls.length) collectAplus('#productDescription img, .aplus-module img');
      result.aplusImages = dedupe(aplusUrls.filter(isValidImageUrl));

      result.videos = extractVideos(asin);
      if (!result.mainImages.length && !result.aplusImages.length && !result.videos.length)
        result.error = '暂未找到商品图片，请确认当前商品图库可见后重试';

    } catch (e) {
      result.error = e.message;
    }
    return result;
  }

  // Image scripts run at document start for URL/ASIN input. Only retry a
  // missing gallery, or a real lazy A+ section. Never wait for window.load.
  function readAvailableImages() {
    const first = extractImages();
    const pendingAplus = () => document.querySelector(
      '#aplus[aria-busy="true"], #aplus_feature_div[data-a-ajax], #aplus3P_feature_div[data-a-ajax], ' +
      ':is(#aplus, .aplus-v2, #aplus3P_feature_div, #aplusBrandStory_feature_div) :is(.a-spinner-wrapper, img[data-src], img[data-a-lazy-src])'
    );
    if (first.aplusImages.length || (first.mainImages.length && !pendingAplus()) ||
        (first.videos.length && !first.mainImages.length)) return first;
    return (async () => {
      let data = first;
      const deadline = Date.now() + 6500;
      let scroll, detailDeadline = deadline;
      try {
        while (!data.aplusImages.length && Date.now() < deadline) {
          if (data.mainImages.length) {
            const pending = pendingAplus();
            if (!pending || Date.now() >= detailDeadline) break;
            if (!scroll) {
              scroll = [window.scrollX, window.scrollY];
              detailDeadline = Date.now() + 1200;
              pending.scrollIntoView?.({ block: 'center', behavior: 'instant' });
            }
          }
          await new Promise(resolve => setTimeout(resolve, 120));
          if (getAsin() !== first.asin) return { error: '扫描期间商品变体已变化，请重新提取' };
          data = extractImages();
        }
        return data;
      } finally {
        if (scroll) window.scrollTo({ left: scroll[0], top: scroll[1], behavior: 'instant' });
      }
    })();
  }

  // ── Search results extraction ────────────────────────────────────

  const SPONSORED_LABEL_RE = /^(?:sponsored|gesponsert|sponsoris[ée]|patrocinado|sponsorizzato|スポンサー)$/i;
  const SPONSORED_ARIA_PREFIX_RE = /^(?:sponsored ad|gesponserte anzeige|annonce sponsoris[ée]e|anuncio patrocinado|annuncio sponsorizzato|スポンサープロダクト)\s*[-–—:]\s*/i;

  function readVisibleText(el) {
    if (!el) return '';
    if (!el.querySelector('.a-offscreen, .s-sponsored-label-text')) {
      return normalizeText(el.innerText || el.textContent);
    }
    const copy = el.cloneNode(true);
    copy.querySelectorAll('.a-offscreen, .s-sponsored-label-text').forEach(node => node.remove());
    return normalizeText(copy.textContent);
  }

  function extractAsinFromHref(href) {
    if (!href) return '';
    const direct = href.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?#]|$)/i);
    if (direct) return direct[1].toUpperCase();
    try {
      const u = new URL(href, window.location.href);
      const nestedUrl = u.searchParams.get('url');
      if (nestedUrl) {
        const nested = nestedUrl.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?#]|$)/i);
        if (nested) return nested[1].toUpperCase();
      }
    } catch (_) {}
    return '';
  }

  // The DOM is read synchronously. Share visibility checks across the two title selectors.
  const searchVisibility = new WeakMap();
  function visibleSearchNode(el) {
    if (!searchVisibility.has(el)) {
      const link = el.closest('a');
      searchVisibility.set(el, !isHidden(el) && !el.closest('[hidden],.aok-hidden,.a-hidden') &&
        (!link || link === el || !isHidden(link)));
    }
    return searchVisibility.get(el);
  }

  function extractCardTitleAndHighlights(card) {
    const titleRecipe = Array.from(card.querySelectorAll('[data-cy="title-recipe"], .s-title-instructions-style')).find(visibleSearchNode);
    let title = '';
    let h2Aria = '';
    let titleLink = null;

    if (titleRecipe) {
      const productLinkedCandidates = Array.from(
        titleRecipe.querySelectorAll('a[href*="/dp/"] h2, h2 a[href*="/dp/"], a[href*="/gp/product/"] h2, h2 a[href*="/gp/product/"], a[href*="/sspa/click"] h2, h2 a[href*="/sspa/click"]')
      ).filter(visibleSearchNode);
      const genericLinkedCandidates = Array.from(titleRecipe.querySelectorAll('a h2, h2 a'))
        .filter(visibleSearchNode);
      const linkedCandidates = dedupe([...productLinkedCandidates, ...genericLinkedCandidates]);
      for (const el of linkedCandidates) {
        const text = readVisibleText(el);
        if (text) {
          title = text;
          titleLink = el.closest('a[href]');
          const h2 = el.tagName.toLowerCase() === 'h2' ? el : el.closest('h2');
          if (h2) h2Aria = h2.getAttribute('aria-label') || '';
          break;
        }
      }

      if (!title) {
        const headingCandidates = Array.from(titleRecipe.querySelectorAll('h2'))
          .filter(visibleSearchNode)
          .map(el => ({
            el,
            text: readVisibleText(el),
            aria: el.getAttribute('aria-label') || ''
          }))
          .filter(item => item.text);
        if (headingCandidates.length) {
          const picked = headingCandidates.reduce((best, cur) =>
            cur.text.length > best.text.length ? cur : best
          );
          title = picked.text;
          h2Aria = picked.aria;
        }
      }

      if (!title) {
        const linkCandidates = Array.from(titleRecipe.querySelectorAll('a[href*="/dp/"], a[href*="/gp/product/"], a[href*="/sspa/click"]'))
          .filter(visibleSearchNode);
        for (const el of linkCandidates) {
          const text = readVisibleText(el);
          if (text && !SPONSORED_LABEL_RE.test(text)) {
            title = text;
            titleLink = el;
            break;
          }
        }
      }
    }

    if (!title) {
      const fallbackCandidates = Array.from(
        card.querySelectorAll('a[href*="/dp/"] h2, h2 a[href*="/dp/"], a[href*="/gp/product/"] h2, h2 a[href*="/gp/product/"], a[href*="/sspa/click"] h2, h2 a[href*="/sspa/click"]')
      ).filter(visibleSearchNode);
      for (const el of fallbackCandidates) {
        const text = readVisibleText(el);
        if (text) {
          title = text;
          titleLink = el.closest('a[href]');
          const h2 = el.tagName.toLowerCase() === 'h2' ? el : el.closest('h2');
          if (h2) h2Aria = h2.getAttribute('aria-label') || '';
          break;
        }
      }
    }

    if (!title) {
      const ariaH2 = Array.from(card.querySelectorAll('h2[aria-label]')).find(visibleSearchNode);
      if (ariaH2) {
        h2Aria = ariaH2.getAttribute('aria-label') || '';
        title = normalizeText(h2Aria.replace(SPONSORED_ARIA_PREFIX_RE, ''));
      }
    }

    title = normalizeText(title.replace(SPONSORED_ARIA_PREFIX_RE, ''));

    const itemHighlights = titleRecipe
      ? dedupe(
          Array.from(titleRecipe.querySelectorAll('.title-differentiators'))
            .filter(visibleSearchNode)
            .map(el => readVisibleText(el))
            .filter(Boolean)
        )
      : [];

    return { title, itemHighlights, h2Aria, titleRecipe, titleLink };
  }

  function isSponsoredCard(card, titleRecipe, h2Aria) {
    if (card.classList.contains('AdHolder')) return true;
    const markers = card.querySelectorAll('.puis-sponsored-label-text, .s-sponsored-label-info-icon, [data-component-type="sp-sponsored-result"], [data-a-popover*="sp-info-popover"]');
    if (Array.from(markers).some(visible)) return true;
    if (h2Aria && SPONSORED_ARIA_PREFIX_RE.test(h2Aria)) return true;
    if (titleRecipe) {
      const hasSponsoredText = Array.from(titleRecipe.querySelectorAll('span, a')).some(el =>
        SPONSORED_LABEL_RE.test(normalizeText(el.innerText || el.textContent)) && visible(el)
      );
      if (hasSponsoredText) return true;
    }
    const adLinks = (titleRecipe || card).querySelectorAll('a[href*="/sspa/click"]');
    if (Array.from(adLinks).some(visible)) return true;
    return false;
  }

  function extractSearchResults() {
    let query = '';
    let page = 1;
    try {
      const params = new URLSearchParams(window.location.search);
      query = normalizeText(params.get('k') || params.get('field-keywords') || params.get('rh') || '');
      page = parseInt(params.get('page'), 10) || 1;
    } catch (_) {}

    const result = {
      url: window.location.href,
      marketplace: window.location.hostname || '',
      query,
      page,
      items: [],
      error: null
    };

    try {
      let conflicts = 0;
      let cards = Array.from(document.querySelectorAll('[data-component-type="s-search-result"]'));
      if (!cards.length) {
        cards = Array.from(document.querySelectorAll('.s-main-slot .s-result-item[data-asin], [data-asin].s-result-item'))
          .filter(card => !card.querySelector('[data-component-type="s-search-result"]'));
      }

      for (const card of cards) {
        if (isHidden(card)) continue;

        let asin = normalizeText(card.getAttribute('data-asin') || '').toUpperCase();
        if (!/^[A-Z0-9]{10}$/.test(asin)) asin = '';

        const { title, itemHighlights, h2Aria, titleLink, titleRecipe } = extractCardTitleAndHighlights(card);
        let rawHref = titleLink?.getAttribute('href') || '';
        if (!rawHref && !asin) {
          const links = Array.from((titleRecipe || card).querySelectorAll(
            'a[href*="/dp/"], a[href*="/gp/product/"], a[href*="/sspa/click"]'
          )).filter(visible);
          if (links.length === 1) rawHref = links[0].getAttribute('href') || '';
        }
        const linkedAsin = extractAsinFromHref(rawHref);
        if (asin && linkedAsin && linkedAsin !== asin) {
          conflicts++;
          continue;
        }
        asin = asin || linkedAsin;

        if (!asin && !title) continue;

        let productUrl = '';
        if (asin) {
          productUrl = `${window.location.origin}/dp/${asin}`;
        } else if (rawHref) {
          try { productUrl = new URL(rawHref, window.location.href).href; } catch (_) {}
        }

        result.items.push({
          position: result.items.length + 1,
          asin,
          title,
          itemHighlights,
          isSponsored: isSponsoredCard(card, titleRecipe, h2Aria),
          url: productUrl
        });
      }

      if (conflicts) {
        result.error = '标题链接与商品编号冲突，已跳过 ' + conflicts + ' 条';
      } else if (!result.items.length) {
        result.error = '未检测到搜索结果商品，请确认搜索结果页已完全加载';
      }
    } catch (e) {
      result.error = e.message;
    }

    return result;
  }

  // Dispatch by injected mode variable
  const mode = window.__amazonExtractMode || 'text';
  function extractCurrent() {
    if (mode === 'images' && (/^\/(?:checkpoint|errors\/validateCaptcha|ap\/signin)(?:\/|$)/i.test(location.pathname)
        || document.querySelector('form[action*="validateCaptcha"], #captchacharacters'))) {
      return { error: 'Amazon 已转到验证或登录页面，未提取商品内容', blocked: true };
    }
    if (mode !== 'search' && !getAsin()) return {
      error: '变体标识冲突或缺失，请待商品页刷新后重试', asin: '', mainImages: [], aplusImages: [], bullets: []
    };
    if (mode === 'images') return readAvailableImages();
    if (mode === 'search') return extractSearchResults();
    return extractTextData();
  }

  // A temporary tab can expose just a small first image before the parser
  // reaches the full gallery, A+ and review widgets. Don't close it on that image.
  if (mode === 'images' && window.__amazonExtractFromInput && document.readyState === 'loading') {
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer);
        document.removeEventListener('readystatechange', finish);
        resolve(document.readyState === 'loading'
          ? { error: '商品详情仍在加载，暂未取得完整图库，请重试' }
          : extractCurrent());
      };
      const timer = setTimeout(finish, 8000);
      document.addEventListener('readystatechange', finish, { once: true });
    });
  }
  return extractCurrent();

})();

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
      url = url.replace(/\._[A-Z0-9_,]+_(\.[a-zA-Z]+)$/, '$1');
      url = url.replace(/\._[A-Z0-9_,]+_\./, '.');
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

  function extractImages() {
    const asin = getAsin();
    const result = {
      url: window.location.href,
      asin,
      mainImages: [],
      aplusImages: [],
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

      // The full gallery may be a JSON string, while the swatch map has only one photo.
      // Never run page code or trust the initial gallery after a variant switch.
      function wrappedGallery(text) {
        const raw = /'colorImages'\s*:\s*\{\s*'initial'\s*:\s*A\.\$\.parseJSON\('(\[[^']*\])'\)/.exec(text);
        if (!raw || !landingImg || /'asin'\s*:\s*'([A-Z0-9]{10})'/i.exec(text)?.[1].toUpperCase() !== asin) return;
        try {
          const items = JSON.parse(raw[1]);
          const main = items.find(item => item?.variant === 'MAIN');
          const shown = toHiRes(landingImg.getAttribute('src'));
          if (shown && [main?.hiRes, main?.large].some(url => toHiRes(url) === shown)) return items;
        } catch (_) {}
      }

      for (const script of document.querySelectorAll('script:not([src])')) {
        const text = script.textContent || '';
        const gallery = wrappedGallery(text);
        const groups = gallery ? { [asin]: gallery } : parseJsonObjectAfter(text, /['"]colorImages['"]\s*:/);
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
          : (asin && !variant && asin === pathAsin && Array.isArray(groups.initial) ? groups.initial : []);
        for (const item of items) {
          if (item && item.asin && String(item.asin).toUpperCase() !== asin) continue;
          const src = [item && item.hiRes, item && item.large].find(isValidImageUrl);
          if (src) hiResSet.push(toHiRes(src));
        }
      }

      result.mainImages = dedupe(hiResSet.filter(isValidImageUrl));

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

      if (result.mainImages.length === 0 && result.aplusImages.length === 0)
        result.error = '未提取到图片，请确认页面已完全加载';

    } catch (e) {
      result.error = e.message;
    }
    return result;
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
  if (mode !== 'search' && !getAsin()) return {
    error: '变体标识冲突或缺失，请待商品页刷新后重试', asin: '', mainImages: [], aplusImages: [], bullets: []
  };
  if (mode === 'images') return extractImages();
  if (mode === 'search') return extractSearchResults();
  return extractTextData();

})();

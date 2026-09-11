// content.js — injected into Amazon product pages
// Supports two modes: 'text' (title+bullets) and 'images' (main/alt/aplus)

(function () {

  // ── Shared helpers ───────────────────────────────────────────────

  function getAsin() {
    const m = window.location.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/);
    return m ? m[1] : '';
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

  function extractNameAndHighlights(titleEl) {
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
    const roots = dedupe(highlightRoots);
    const read = el => normalizeText(el.innerText || el.textContent);
    const itemHighlights = dedupe(roots.flatMap(root => {
      const items = Array.from(root.querySelectorAll('li')).filter(el => !el.querySelector('li') && !isHidden(el));
      if (items.length) return items.map(read).filter(Boolean);
      const copy = root.cloneNode(true);
      copy.querySelectorAll('h2, h3, h4, span, legend').forEach(el => {
        if (labelText(el) === 'item highlights') el.remove();
      });
      const value = normalizeText(copy.textContent);
      return value && value.toLowerCase() !== 'item highlights' ? [value] : [];
    }));
    const nameEl = fields.find(el => isField(el, 'itemname') && !isHidden(el)) || titleEl;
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
      const titleEl = document.querySelector('#productTitle') ||
                      document.querySelector('h1.a-size-large') ||
                      document.querySelector('span[id*="title"]');
      const fields = extractNameAndHighlights(titleEl);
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

      // Method A: data-a-dynamic-image JSON map
      const landingImg = document.querySelector('#landingImage, #imgTagWrapperId img');
      if (landingImg) {
        const dynData = landingImg.getAttribute('data-a-dynamic-image');
        if (dynData) {
          try {
            const map = JSON.parse(dynData);
            const best = Object.entries(map).sort((a, b) => b[1][0] - a[1][0])[0];
            if (best) hiResSet.push(toHiRes(best[0]));
          } catch (_) {}
        }
        const oldHires = landingImg.getAttribute('data-old-hires');
        if (oldHires) hiResSet.push(toHiRes(oldHires));
      }

      // Method B: Alt thumbnail images -> hi-res
      const altImgEls = document.querySelectorAll(
        '#altImages li.item img, #altImages .a-button-thumbnail img, .imageThumbnail img'
      );
      altImgEls.forEach(img => {
        const src = img.getAttribute('src') || img.getAttribute('data-src') || '';
        if (isValidImageUrl(src)) hiResSet.push(toHiRes(src));
      });

      // Method C: Parse colorImages from inline scripts (most reliable)
      try {
        const scripts = Array.from(document.querySelectorAll('script:not([src])'));
        for (const s of scripts) {
          const text = s.textContent || '';
          if (text.includes("'colorImages'") || text.includes('"colorImages"')) {
            const match = text.match(/'colorImages'\s*:\s*(\{[\s\S]+?\})\s*,\s*'colorAsin'/);
            if (match) {
              try {
                const obj = JSON.parse(match[1]);
                const initial = obj.initial || [];
                initial.forEach(item => {
                  if (item.hiRes) hiResSet.push(toHiRes(item.hiRes));
                  else if (item.large) hiResSet.push(toHiRes(item.large));
                });
                break;
              } catch (_) {}
            }
          }
        }
      } catch (_) {}

      result.mainImages = dedupe(hiResSet.filter(isValidImageUrl));

      // ── A+ images ─────────────────────────────────────────────────
      const aplusUrls = [];
      const aplusRoot = document.querySelector(
        '#aplus, #aplusBrandStory_feature_div, #aplus3P_feature_div, .aplus-v2, #dpx-aplus-product-description_feature_div'
      );
      if (aplusRoot) {
        aplusRoot.querySelectorAll('img').forEach(img => {
          const src = img.getAttribute('src') || img.getAttribute('data-src') ||
                      img.getAttribute('data-a-lazy-src') || '';
          if (src && isValidImageUrl(src)) aplusUrls.push(toHiRes(src));
        });
      }
      // Fallback: broader A+ selectors
      if (aplusUrls.length === 0) {
        document.querySelectorAll('#productDescription img, .aplus-module img').forEach(img => {
          const src = img.getAttribute('src') || img.getAttribute('data-src') || '';
          if (src && isValidImageUrl(src)) aplusUrls.push(toHiRes(src));
        });
      }
      result.aplusImages = dedupe(aplusUrls.filter(isValidImageUrl));

      if (result.mainImages.length === 0 && result.aplusImages.length === 0)
        result.error = '未提取到图片，请确认页面已完全加载';

    } catch (e) {
      result.error = e.message;
    }
    return result;
  }

  // Dispatch by injected mode variable
  const mode = window.__amazonExtractMode || 'text';
  if (mode === 'images') return extractImages();
  return extractTextData();

})();

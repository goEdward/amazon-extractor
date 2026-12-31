// The active offer uses activeTab. A temporary tab requires the optional detail host grant.
(async function () {
  const offerId = location.pathname.match(/^\/offer\/(\d+)\.html\/?$/)?.[1];
  if (location.hostname !== 'detail.1688.com' || !offerId) {
    return { error: '商品页面已变化，请重新提取' };
  }

  function originalImage(raw) {
    if (!raw) return '';
    try {
      const url = new URL(raw, location.href);
      if (!/^https?:$/.test(url.protocol) || !/(^|\.)alicdn\.com$/i.test(url.hostname)
          || url.username || url.password || url.port) return '';
      // Gallery, previews and SKU swatches often share one original, with
      // different resizing suffixes (.jpg_b.jpg, .jpg_sum.jpg, .jpg_.webp).
      const path = url.pathname.replace(/(\.(?:jpe?g|png|gif|webp|avif))_[^/]*\.(?:jpe?g|png|webp|avif)$/i, '$1');
      if (!/\.(?:jpe?g|png|gif|webp|avif)$/i.test(path)) return '';
      return 'https://' + url.hostname + path;
    } catch { return ''; }
  }

  function collect(root, selector, images) {
    for (const el of root.querySelectorAll(selector)) {
      const background = el.style.backgroundImage.match(/url\(["']?([^"')]+)["']?\)/i)?.[1];
      for (const src of [el.dataset.original, el.dataset.lazyload, el.dataset.src,
                         el.dataset.img, background, el.currentSrc, el.getAttribute('src')]) {
        const url = originalImage(src);
        if (!url) continue;
        images.add(url);
        break;
      }
    }
  }

  function readOffer() {
    const main = new Set();
    const detail = new Set();
    collect(document, '.od-picture-gallery-list li, #gallery .preview-img, #gallery .image-item img, #dt-tab img, #dt-pic img', main);
    collect(document, '#skuSelection .label-image-wrap img, #skuSelection .sku-filter-button img, .obj-sku [data-img], .obj-sku img', main);
    for (const el of document.querySelectorAll('.html-description, #description, #desc-lazyload-container, #desc-lazyload')) {
      collect(el.shadowRoot || el, 'img', detail);
    }
    return { url: location.href, offerId, mainImages: [...main], detailImages: [...detail] };
  }

  // A ready gallery needs no delay. On a new tab, the description's shadow
  // root may appear after the gallery, so wait only while it is pending.
  let data = readOffer();
  const deadline = Date.now() + 6500;
  let detailDeadline;
  while (Date.now() < deadline) {
    if (data.mainImages.length) {
      if (data.detailImages.length) break;
      if (document.readyState !== 'loading' && !document.querySelector('#description, .html-description, #desc-lazyload-container, #desc-lazyload')) break;
      detailDeadline ??= Date.now() + 2000;
      if (Date.now() >= detailDeadline) break;
    } else if (data.detailImages.length && document.readyState !== 'loading') break;
    await new Promise(resolve => setTimeout(resolve, 120));
    data = readOffer();
  }
  if (!data.mainImages.length && !data.detailImages.length) {
    data.error = '未找到 1688 商品图片，请确认商品页已加载并展开商品详情后重试';
  }
  return data;
})();

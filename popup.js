// popup.js — v2.0.16

let allResults = [];
let textResultsByPanel = { scan: [], url: [] };
let currentPanel = 'scan';
let scanPollTimer = null;
// Image state
let imgData = { mainImages: [], aplusImages: [], asin: '' };
let selectedMainIdxs = new Set();
let selectedAplusIdxs = new Set();
let currentSubTab = 'main';

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

async function sendBackgroundMessage(message) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (error) {
    if (!/Receiving end does not exist/i.test(error.message || '')) throw error;
    await new Promise(resolve => setTimeout(resolve, 150));
    try {
      return await chrome.runtime.sendMessage(message);
    } catch (retryError) {
      if (/Receiving end does not exist/i.test(retryError.message || '')) {
        throw new Error('后台服务未启动，请在 chrome://extensions 中重新加载此扩展后重试');
      }
      throw retryError;
    }
  }
}

// ── Top tab switching ─────────────────────────────────────────────
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    currentPanel = btn.dataset.tab;
    allResults = textResultsByPanel[currentPanel] || [];
    document.getElementById(`panel-${currentPanel}`).classList.add('active');
    updateBottomBar();
  });
});

restoreOpenTabsScanState();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes['amazonExtractor.openTabsScan']) {
    applyOpenTabsScanState(changes['amazonExtractor.openTabsScan'].newValue);
  }
});

// ── Image sub-tabs ────────────────────────────────────────────────
document.querySelectorAll('.sub-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.sub-tab').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.img-section').forEach(s => s.classList.remove('active'));
    btn.classList.add('active');
    currentSubTab = btn.dataset.sub;
    document.getElementById(`section-${currentSubTab}`).classList.add('active');
    updateImgBottomBar();
  });
});

// ── Scan open tabs (text) ─────────────────────────────────────────
document.getElementById('btn-scan').addEventListener('click', async () => {
  setLoading('scan', true);
  clearResults('scan');
  document.getElementById('empty-scan').style.display = 'none';
  try {
    const state = await sendBackgroundMessage({ action: 'startOpenTabsScan' });
    applyOpenTabsScanState(state);
    startScanPolling();
  } catch (e) { alert('提取失败：' + e.message); }
});

// ── URL extraction (text) ─────────────────────────────────────────
document.getElementById('btn-extract-url').addEventListener('click', async () => {
  const raw = document.getElementById('url-input').value.trim();
  if (!raw) { alert('请输入至少一个亚马逊商品链接'); return; }
  const urls = raw.split('\n').map(u => u.trim()).filter(Boolean);
  if (!urls.length) { alert('未识别到有效链接'); return; }

  setLoading('url', true);
  clearResults('url');

  const pw = document.getElementById('progress-url');
  const pt = document.getElementById('progress-text-url');
  const pf = document.getElementById('progress-fill-url');
  pw.style.display = 'block';

  const results = [];
  for (let i = 0; i < urls.length; i++) {
    pt.textContent = `正在提取 ${i + 1}/${urls.length}...`;
    pf.style.width = `${Math.round((i / urls.length) * 100)}%`;
    try {
      const res = await sendBackgroundMessage({ action: 'extractFromUrls', urls: [urls[i]], mode: 'text' });
      if (res && res[0]) results.push(res[0]);
    } catch (e) {
      results.push({ url: urls[i], error: e.message, title: '', bullets: [] });
    }
    pf.style.width = `${Math.round(((i + 1) / urls.length) * 100)}%`;
  }
  pt.textContent = `✓ 完成，共 ${results.length} 条`;
  renderResults('url', results);
  setLoading('url', false);
  updateBottomBar();
});

// ── Image extraction from active tab ────────────────────────────
document.getElementById('btn-scan-images').addEventListener('click', async () => {
  setImgLoading(true);
  resetImageGrids();
  try {
    const data = await sendBackgroundMessage({ action: 'extractImagesFromActiveTab' });
    if (data.error) {
      alert(data.error);
      setImgLoading(false);
      return;
    }
    imgData = data;
    renderImageGrid('main', data.mainImages || []);
    renderImageGrid('aplus', data.aplusImages || []);
    // Update counts in sub-tabs
    document.getElementById('main-count').textContent =
      data.mainImages.length ? `(${data.mainImages.length})` : '';
    document.getElementById('aplus-count').textContent =
      data.aplusImages.length ? `(${data.aplusImages.length})` : '';
  } catch (e) { alert('提取失败：' + e.message); }
  finally { setImgLoading(false); }
});

function renderImageGrid(type, urls) {
  const grid = document.getElementById(`grid-${type}`);
  const empty = document.getElementById(`empty-${type}`);
  const labelWrap = document.getElementById(`${type}-label`);
  const labelText = document.getElementById(`${type}-label-text`);
  const selectedSet = type === 'main' ? selectedMainIdxs : selectedAplusIdxs;

  grid.innerHTML = '';
  selectedSet.clear();

  if (!urls.length) {
    empty.style.display = 'block';
    labelWrap.style.display = 'none';
    updateImgBottomBar();
    return;
  }

  empty.style.display = 'none';
  labelWrap.style.display = 'flex';
  labelText.textContent = type === 'main' ? `主图/副图 共 ${urls.length} 张` : `A+ 图片 共 ${urls.length} 张`;

  urls.forEach((url, idx) => {
    const tile = document.createElement('div');
    tile.className = 'img-tile selected';
    tile.dataset.idx = idx;
    tile.dataset.url = url;
    selectedSet.add(idx);

    tile.innerHTML = `
      <img src="${escapeHtml(url)}" loading="lazy" onerror="this.parentElement.style.opacity='0.3'">
      <div class="tile-check">✓</div>
      <div class="tile-idx">${idx + 1}</div>
    `;

    tile.addEventListener('click', () => {
      if (selectedSet.has(idx)) {
        selectedSet.delete(idx);
        tile.classList.remove('selected');
        tile.querySelector('.tile-check').textContent = '';
      } else {
        selectedSet.add(idx);
        tile.classList.add('selected');
        tile.querySelector('.tile-check').textContent = '✓';
      }
      updateImgBottomBar();
    });

    grid.appendChild(tile);
  });

  updateImgBottomBar();
}

async function restoreOpenTabsScanState() {
  try {
    const state = await sendBackgroundMessage({ action: 'getOpenTabsScanState' });
    applyOpenTabsScanState(state);
    if (state && state.status === 'running') startScanPolling();
  } catch (_) {}
}

function applyOpenTabsScanState(state) {
  if (!state) return;

  const results = state.results || [];
  const progress = document.getElementById('progress-scan');
  const text = document.getElementById('progress-text-scan');
  const fill = document.getElementById('progress-fill-scan');
  const empty = document.getElementById('empty-scan');

  if (results.length) {
    renderResults('scan', results);
    empty.style.display = 'none';
  }

  if (state.status === 'running') {
    setLoading('scan', true);
    progress.style.display = 'block';
    const total = state.total || 0;
    const completed = state.completed || results.length;
    const skippedText = state.skippedUnavailable ? `，已跳过 ${state.skippedUnavailable} 个休眠/未就绪页` : '';
    text.textContent = total ? `后台扫描中 ${completed}/${total}${skippedText}...` : `正在查找已打开的商品页${skippedText}...`;
    fill.style.width = total ? `${Math.round((completed / total) * 100)}%` : '10%';
    return;
  }

  stopScanPolling();
  setLoading('scan', false);

  if (state.status === 'done') {
    const skippedText = state.skippedUnavailable ? `，跳过 ${state.skippedUnavailable} 个休眠/未就绪页` : '';
    progress.style.display = state.total || state.skippedUnavailable ? 'block' : 'none';
    text.textContent = `✓ 完成，共 ${state.total || results.length} 条${skippedText}`;
    fill.style.width = '100%';
    if (!results.length) empty.style.display = 'flex';
  } else if (state.status === 'error') {
    progress.style.display = 'block';
    text.textContent = `扫描失败：${state.error || '未知错误'}`;
    fill.style.width = '100%';
  } else if (!results.length) {
    progress.style.display = 'none';
  }
}

function startScanPolling() {
  if (scanPollTimer) return;
  scanPollTimer = setInterval(async () => {
    try {
      const state = await sendBackgroundMessage({ action: 'getOpenTabsScanState' });
      applyOpenTabsScanState(state);
    } catch (_) {
      stopScanPolling();
    }
  }, 700);
}

function stopScanPolling() {
  if (!scanPollTimer) return;
  clearInterval(scanPollTimer);
  scanPollTimer = null;
}

function resetImageGrids() {
  ['main', 'aplus'].forEach(type => {
    document.getElementById(`grid-${type}`).innerHTML = '';
    document.getElementById(`empty-${type}`).style.display = 'block';
    document.getElementById(`${type}-label`).style.display = 'none';
    document.getElementById(`${type}-count`).textContent = '';
  });
  selectedMainIdxs.clear();
  selectedAplusIdxs.clear();
  imgData = { mainImages: [], aplusImages: [], asin: '' };
  updateImgBottomBar();
}

// Select all / deselect buttons
['main', 'aplus'].forEach(type => {
  const selectedSet = type === 'main' ? selectedMainIdxs : selectedAplusIdxs;
  document.getElementById(`${type}-select-all`).addEventListener('click', () => {
    document.querySelectorAll(`#grid-${type} .img-tile`).forEach(tile => {
      const idx = parseInt(tile.dataset.idx);
      selectedSet.add(idx);
      tile.classList.add('selected');
      tile.querySelector('.tile-check').textContent = '✓';
    });
    updateImgBottomBar();
  });
  document.getElementById(`${type}-deselect`).addEventListener('click', () => {
    document.querySelectorAll(`#grid-${type} .img-tile`).forEach(tile => {
      const idx = parseInt(tile.dataset.idx);
      selectedSet.delete(idx);
      tile.classList.remove('selected');
      tile.querySelector('.tile-check').textContent = '';
    });
    updateImgBottomBar();
  });
});

// ── Download images ───────────────────────────────────────────────
document.getElementById('btn-download-imgs').addEventListener('click', async () => {
  const { urls, prefix } = getSelectedImageUrls();
  if (!urls.length) { alert('请先选择图片'); return; }

  const btn = document.getElementById('btn-download-imgs');
  btn.disabled = true;
  btn.textContent = `⬇ 下载中 (${urls.length})...`;

  try {
    const res = await sendBackgroundMessage({
      action: 'downloadImages',
      urls,
      asin: imgData.asin || '',
      prefix
    });
    btn.textContent = `✓ 已发起 ${res.downloaded} 个下载`;
    setTimeout(() => {
      btn.disabled = false;
      btn.innerHTML = '⬇ 下载选中图片';
    }, 2500);
  } catch (e) {
    alert('下载失败：' + e.message);
    btn.disabled = false;
    btn.innerHTML = '⬇ 下载选中图片';
  }
});

// ── Copy image URLs ───────────────────────────────────────────────
document.getElementById('btn-copy-img-url').addEventListener('click', async () => {
  const { urls } = getSelectedImageUrls();
  if (!urls.length) { alert('请先选择图片'); return; }
  try {
    await navigator.clipboard.writeText(urls.join('\n'));
    const btn = document.getElementById('btn-copy-img-url');
    btn.textContent = '✓ 已复制';
    setTimeout(() => { btn.textContent = '复制链接'; }, 2000);
  } catch (e) { alert('复制失败：' + e.message); }
});

function getSelectedImageUrls() {
  const isMain = currentSubTab === 'main';
  const selectedSet = isMain ? selectedMainIdxs : selectedAplusIdxs;
  const allUrls = isMain ? imgData.mainImages : imgData.aplusImages;
  const prefix = isMain ? 'main' : 'aplus';
  const urls = Array.from(selectedSet).sort((a, b) => a - b).map(i => allUrls[i]).filter(Boolean);
  return { urls, prefix };
}

function updateImgBottomBar() {
  const bar = document.getElementById('img-bottom-bar');
  const countEl = document.getElementById('img-sel-count');
  const content = document.querySelector('.content');
  const selectedSet = currentSubTab === 'main' ? selectedMainIdxs : selectedAplusIdxs;
  const n = selectedSet.size;
  if (n > 0 && currentPanel === 'images') {
    bar.classList.add('visible');
    content.classList.add('has-bottom-bar');
    countEl.textContent = `已选 ${n} 张`;
  } else {
    bar.classList.remove('visible');
    if (currentPanel === 'images') content.classList.remove('has-bottom-bar');
  }
}

// ── Text results rendering ────────────────────────────────────────
function getItemHighlights(item) {
  return Array.isArray(item.itemHighlights)
    ? item.itemHighlights.filter(value => typeof value === 'string' && value.trim())
    : [];
}

function renderResults(panel, results) {
  textResultsByPanel[panel] = results || [];
  if (currentPanel === panel) allResults = textResultsByPanel[panel];

  const wrap = document.getElementById(`results-${panel}`);
  wrap.innerHTML = '';
  wrap.style.display = 'flex';

  const successCount = results.filter(r => !r.error && r.title).length;
  const header = document.createElement('div');
  header.className = 'results-header';
  header.innerHTML = `
    <span class="results-count">共 ${results.length} 条 · ${successCount} 成功</span>
    <div class="results-actions">
      <button class="btn-sm" id="sel-all-${panel}">全选</button>
      <button class="btn-sm" id="desel-${panel}">取消</button>
    </div>
  `;
  wrap.appendChild(header);

  header.querySelector(`#sel-all-${panel}`).addEventListener('click', () => {
    wrap.querySelectorAll('.card-checkbox').forEach(cb => { if (!cb.disabled) cb.checked = true; });
    wrap.querySelectorAll('.product-card:not(.error-card)').forEach(c => c.classList.add('selected'));
    updateBottomBar();
  });
  header.querySelector(`#desel-${panel}`).addEventListener('click', () => {
    wrap.querySelectorAll('.card-checkbox').forEach(cb => cb.checked = false);
    wrap.querySelectorAll('.product-card').forEach(c => c.classList.remove('selected'));
    updateBottomBar();
  });

  results.forEach((item, idx) => {
    const card = document.createElement('div');
    card.className = 'product-card' + (item.error ? ' error-card' : '');
    const hasData = !item.error && item.title;
    const highlights = getItemHighlights(item);
    const hasDetails = item.bullets.length || highlights.length;
    const bulletId = `bullets-${panel}-${idx}`;
    card.innerHTML = `
      <div class="card-header">
        <input type="checkbox" class="card-checkbox" ${hasData ? 'checked' : 'disabled'} data-idx="${idx}">
        <div class="card-title">${
          item.error
            ? `<span style="color:#6b7585;font-size:11px;">${escapeHtml(truncate(item.url, 50))}</span>`
            : (`Item Name: ${escapeHtml(item.itemName || item.title)}`)
        }</div>
        ${item.asin ? `<span class="card-asin">${escapeHtml(item.asin)}</span>` : ''}
        ${hasData && hasDetails ? `<button class="toggle-btn" data-idx="${idx}">详情 ▾</button>` : ''}
      </div>
      ${item.error ? `<div class="card-error">⚠ ${escapeHtml(item.error)}</div>` : ''}
      ${hasData && hasDetails ? `
        <div class="card-bullets" id="${bulletId}">
          ${highlights.length ? `<div class="detail-label">Item Highlights</div>${highlights.map(b => `<p class="item-highlight">${escapeHtml(b)}</p>`).join('')}` : ''}
          <div class="detail-label">五点描述</div>
          ${item.bullets.slice(0, 8).map(b => `<div class="bullet-item"><span>${escapeHtml(b)}</span></div>`).join('')}
        </div>` : ''}
    `;
    if (hasData) card.classList.add('selected');

    const toggleBtn = card.querySelector('.toggle-btn');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', e => {
        e.stopPropagation();
        const bw = document.getElementById(bulletId);
        const open = bw.classList.toggle('open');
        toggleBtn.textContent = open ? '详情 ▴' : '详情 ▾';
        if (open) {
          requestAnimationFrame(() => {
            bw.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          });
        }
      });
    }
    const cb = card.querySelector('.card-checkbox');
    if (cb) {
      cb.addEventListener('change', () => {
        card.classList.toggle('selected', cb.checked);
        updateBottomBar();
      });
    }
    wrap.appendChild(card);
  });
  const spacer = document.createElement('div');
  spacer.className = 'results-tail-spacer';
  wrap.appendChild(spacer);
  updateBottomBar();
}

// ── Copy text ─────────────────────────────────────────────────────
document.getElementById('copy-btn').addEventListener('click', async () => {
  const format = document.getElementById('format-select').value;
  const items = getSelectedTextItems();
  if (!items.length) { alert('请至少选择一条商品'); return; }

  const text = formatOutput(items, format);
  if (!text.trim()) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); document.body.removeChild(ta);
  }
  const btn = document.getElementById('copy-btn');
  const label = document.getElementById('copy-label');
  btn.classList.add('copied');
  label.textContent = `✓ 已复制 (${items.length})`;
  setTimeout(() => { btn.classList.remove('copied'); label.textContent = '📋 复制'; }, 2000);
});

function formatOutput(items, format) {
  if (format === 'json') {
    return JSON.stringify(items.map(i => {
      const highlights = getItemHighlights(i);
      return {
        asin: i.asin || '', url: i.url || '', itemName: i.itemName || i.title || '',
        ...(highlights.length ? { itemHighlights: highlights } : {}), bullets: i.bullets
      };
    }), null, 2);
  }
  if (format === 'simple') {
    return items.map((item, i) => {
      const highlights = getItemHighlights(item);
      const lines = [`[产品${i+1}]`, `Item Name: ${item.itemName || item.title}`];
      if (highlights.length) lines.push('', 'Item Highlights:', '', highlights.join('\n\n'));
      lines.push('', '五点描述:', '');
      item.bullets.forEach((b, j) => lines.push(`${j+1}. ${b}`));
      return lines.join('\n');
    }).join('\n\n---\n\n');
  }
  if (format === 'title_highlights') {
    return items.map((item, i) => {
      const sections = [
        `## 产品${i+1}${item.asin ? ` [ASIN: ${item.asin}]` : ''}`,
        `**Item Name:** ${item.itemName || item.title}`
      ];
      const highlights = getItemHighlights(item);
      if (highlights.length) sections.push('**Item Highlights:**', ...highlights);
      return sections.join('\n\n');
    }).join('\n\n');
  }
  if (format === 'title_only') {
    return items.map((item, i) => `${i+1}. ${item.itemName || item.title}`).join('\n');
  }
  if (format === 'highlights_only') {
    return items.map(item => getItemHighlights(item).join('\n')).filter(Boolean).join('\n\n');
  }
  if (format === 'bullets_only') {
    return items.map((item, i) => {
      const lines = [`[产品${i+1}]${item.asin ? ' '+item.asin : ''}`];
      item.bullets.forEach((b, j) => lines.push(`${j+1}. ${b}`));
      return lines.join('\n');
    }).join('\n\n---\n\n');
  }
  // structured
  const header = `以下是 ${items.length} 款竞品的标题和卖点，请分析并参考：\n\n`;
  return header + items.map((item, i) => {
    const bullets = item.bullets.length
      ? item.bullets.map((b, j) => `${j+1}. ${b}`).join('\n')
      : '（五点描述未获取）';
    const highlights = getItemHighlights(item).join('\n\n');
    const highlightSection = highlights ? `\n\n**Item Highlights:**\n\n${highlights}` : '';
    return `## 产品${i+1}${item.asin ? ` [ASIN: ${item.asin}]` : ''}\n\n**Item Name:** ${item.itemName || item.title}${highlightSection}\n\n**五点描述：**\n\n${bullets}`;
  }).join('\n\n');
}

// ── Helpers ───────────────────────────────────────────────────────
function getSelectedTextItems() {
  const wrap = document.getElementById(`results-${currentPanel}`);
  if (!wrap) return [];
  const panelResults = textResultsByPanel[currentPanel] || [];
  return Array.from(wrap.querySelectorAll('.card-checkbox:checked'))
    .map(cb => panelResults[parseInt(cb.dataset.idx)]).filter(Boolean);
}

function updateBottomBar() {
  const bar = document.getElementById('bottom-bar');
  const imgBar = document.getElementById('img-bottom-bar');
  const content = document.querySelector('.content');
  if (currentPanel === 'images') {
    bar.classList.remove('visible');
    updateImgBottomBar();
    return;
  }
  imgBar.classList.remove('visible');
  const items = getSelectedTextItems();
  const label = document.getElementById('copy-label');
  if (items.length > 0) {
    bar.classList.add('visible');
    content.classList.add('has-bottom-bar');
    label.textContent = `📋 复制 (${items.length})`;
  } else {
    bar.classList.remove('visible');
    content.classList.remove('has-bottom-bar');
  }
}

function setLoading(panel, loading) {
  const isUrl = panel === 'url';
  const spinnerId = isUrl ? 'spinner-url' : 'spinner-scan';
  const btnId = isUrl ? 'btn-extract-url' : 'btn-scan';
  const labelId = isUrl ? 'url-label' : 'scan-label';
  document.getElementById(spinnerId).style.display = loading ? 'block' : 'none';
  document.getElementById(btnId).disabled = loading;
  document.getElementById(labelId).textContent = loading
    ? '提取中...'
    : (isUrl ? '⚡ 开始提取' : '🔍 扫描已开标签页');
}

function setImgLoading(loading) {
  document.getElementById('spinner-img').style.display = loading ? 'block' : 'none';
  document.getElementById('btn-scan-images').disabled = loading;
  document.getElementById('img-label').textContent = loading ? '提取中...' : '🖼 提取当前页面图片';
}

function clearResults(panel) {
  const wrap = document.getElementById(`results-${panel}`);
  wrap.innerHTML = '';
  wrap.style.display = 'none';
  textResultsByPanel[panel] = [];
  if (currentPanel === panel) allResults = [];
  updateBottomBar();
}

function truncate(str, max) {
  return str && str.length > max ? str.slice(0, max) + '...' : str;
}

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const markdown = require('markdown-it')();
const root = path.join(__dirname, '..');

function extract(html) {
  const dom = new JSDOM(html, { url: 'https://www.amazon.com/dp/B0CG96MMXQ', runScripts: 'outside-only' });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', { get() { return this.textContent; } });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetParent', { get() { return this.style.display === 'none' ? null : this.parentElement; } });
  const result = JSON.parse(JSON.stringify(dom.window.eval(fs.readFileSync(path.join(root, 'content.js'), 'utf8'))));
  dom.window.close();
  return result;
}

test('legacy long names stay intact and bullets remain separate', () => {
  const name = 'Brand, Product: ' + 'Long descriptive title with punctuation, '.repeat(8);
  const result = extract(`<span id="productTitle">${name}</span><ul id="feature-bullets"><li>Original feature description</li></ul>`);
  assert.equal(result.itemName, name.trim());
  assert.deepEqual(result.itemHighlights, []);
  assert.deepEqual(result.bullets, ['Original feature description']);
});

test('explicit highlights nested in the title are excluded from name and bullets', () => {
  const result = extract('<div id="productTitle">Short name<div id="itemHighlights"><h2>Item Highlights</h2><ul><li>First highlight</li><li>Second highlight</li></ul></div></div><ul id="feature-bullets"><li>Original bullet text</li></ul>');
  assert.equal(result.itemName, 'Short name');
  assert.deepEqual(result.itemHighlights, ['First highlight', 'Second highlight']);
  assert.deepEqual(result.bullets, ['Original bullet text']);
});

test('label-associated highlights are not classified as feature bullets', () => {
  const result = extract('<span id="productTitle">Short name</span><div id="feature-bullets"><h2>Item Highlights</h2><ul><li>Compact benefit</li></ul></div>');
  assert.deepEqual(result.itemHighlights, ['Compact benefit']);
  assert.deepEqual(result.bullets, []);
});

test('unstructured names are not split on highlight-like punctuation', () => {
  assert.equal(extract('<span id="productTitle">Name: bright, compact; 3 pack</span>').itemName, 'Name: bright, compact; 3 pack');
});

test('extracts the supplied product title differentiators as highlights', () => {
  const title = fs.readFileSync(path.join(__dirname, 'fixtures/B0CG96MMXQ-title.html'), 'utf8');
  const result = extract(`<div id="centerCol">${title}<ul id="feature-bullets"><li>Original bullet text</li></ul><div id="newerVersion_feature_div"><div class="dp-title-differentiators">Other product highlight</div></div></div>`);
  assert.equal(result.itemName, 'Gfilay Animated Climbing Santa Toy with Music and Moving');
  assert.deepEqual(result.itemHighlights, ['Interactive Plush Santa That Climbs Rope with Flexible Play Modes for Family Holiday Fun and Christmas Tree Display']);
  assert.deepEqual(result.bullets, ['Original bullet text']);
  assert.equal(result.error, null);
});

test('ignores empty or hidden title differentiators without splitting legacy names', () => {
  for (const differentiator of ['', '<div class="dp-title-differentiators"> </div>', '<div class="dp-title-differentiators" style="display:none">Hidden highlight</div>']) {
    const result = extract(`<div id="titleSection"><h1><span id="productTitle">Legacy name | original title text</span></h1>${differentiator}</div>`);
    assert.equal(result.itemName, 'Legacy name | original title text');
    assert.deepEqual(result.itemHighlights, []);
  }
});

test('popup exports separate fields and escapes highlighted content', async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'popup.html'), 'utf8'), { runScripts: 'outside-only' });
  dom.window.chrome = { runtime: { sendMessage: async () => ({ status: 'idle' }) }, storage: { onChanged: { addListener() {} } } };
  dom.window.eval(fs.readFileSync(path.join(root, 'popup.js'), 'utf8'));
  const item = { title: 'Name', itemName: 'Name', itemHighlights: ['<img src=x>'], bullets: ['Original bullet'] };
  const result = JSON.parse(dom.window.formatOutput([item], 'json'))[0];
  assert.equal(result.itemName, 'Name');
  assert.deepEqual(result.itemHighlights, ['<img src=x>']);
  assert.deepEqual(result.bullets, ['Original bullet']);
  for (const format of ['simple', 'structured']) {
    const text = dom.window.formatOutput([item], format);
    assert.match(text, /Item Name/);
    assert.match(text, /Item Highlights/);
    assert.match(text, /Original bullet/);
  }
  dom.window.renderResults('url', [item]);
  assert.equal(dom.window.document.querySelector('#results-url img'), null);
  await Promise.resolve();
  dom.window.close();
});

test('absent highlights are omitted from cards and every export', async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'popup.html'), 'utf8'), { runScripts: 'outside-only' });
  dom.window.chrome = { runtime: { sendMessage: async () => ({ status: 'idle' }) }, storage: { onChanged: { addListener() {} } } };
  dom.window.eval(fs.readFileSync(path.join(root, 'popup.js'), 'utf8'));
  try {
    for (const itemHighlights of [undefined, null, [], ['', '  ', '\n']]) {
      const item = { title: 'Legacy name', bullets: ['Original bullet'], itemHighlights };
      const result = JSON.parse(dom.window.formatOutput([item], 'json'))[0];
      assert.equal(Object.hasOwn(result, 'itemHighlights'), false);
      assert.equal(result.itemName, 'Legacy name');
      for (const format of ['simple', 'structured']) {
        const text = dom.window.formatOutput([item], format);
        assert.doesNotMatch(text, /Item Highlights|未获取/);
        assert.match(text, /Legacy name/);
        assert.match(text, /Original bullet/);
      }
      assert.equal(dom.window.formatOutput([item], 'highlights_only'), '');
      dom.window.renderResults('url', [item]);
      const cardText = dom.window.document.querySelector('#results-url').textContent;
      assert.doesNotMatch(cardText, /Item Highlights|未获取/);
      assert.match(cardText, /Original bullet/);
      const withHighlights = { ...item, itemHighlights: ['Visible benefit'] };
      assert.equal(dom.window.formatOutput([item, withHighlights, item], 'highlights_only'), 'Visible benefit');
    }
    let copied = false;
    Object.defineProperty(dom.window.navigator, 'clipboard', { value: { writeText: async () => { copied = true; } } });
    dom.window.renderResults('scan', [{ title: 'Name', bullets: [], itemHighlights: [] }]);
    dom.window.document.getElementById('format-select').value = 'highlights_only';
    dom.window.document.getElementById('copy-btn').click();
    assert.equal(copied, false);
    await Promise.resolve();
  } finally {
    dom.window.close();
  }
});

test('highlights render as paragraphs and each product has its own bullet list', async () => {
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'popup.html'), 'utf8'), { runScripts: 'outside-only' });
  dom.window.chrome = { runtime: { sendMessage: async () => ({ status: 'idle' }) }, storage: { onChanged: { addListener() {} } } };
  dom.window.eval(fs.readFileSync(path.join(root, 'popup.js'), 'utf8'));
  const title = fs.readFileSync(path.join(__dirname, 'fixtures/B0CG96MMXQ-title.html'), 'utf8');
  const item = { ...extract(title), bullets: ['Plush and Plastic', 'Interactive Climbing Santa Toy: Original feature text'] };
  try {
    for (const format of ['structured', 'simple']) {
      const text = dom.window.formatOutput([item, item], format);
      const rendered = new JSDOM(markdown.render(text));
      try {
        const document = rendered.window.document;
        const lists = Array.from(document.querySelectorAll('ol'));
        assert.equal(lists.length, 2);
        for (const list of lists) {
          assert.equal(list.getAttribute('start') || '1', '1');
          assert.deepEqual(Array.from(list.querySelectorAll('li'), li => li.textContent.trim()), item.bullets);
          assert.doesNotMatch(list.textContent, /Item Highlights|五点描述/);
        }
        const highlights = Array.from(document.querySelectorAll('p')).filter(p => p.textContent === item.itemHighlights[0]);
        assert.equal(highlights.length, 2);
        highlights.forEach(p => assert.equal(p.closest('li'), null));
      } finally {
        rendered.window.close();
      }
    }
    dom.window.renderResults('url', [item]);
    const card = dom.window.document.querySelector('#results-url .product-card');
    assert.deepEqual(Array.from(card.querySelectorAll('.bullet-item'), el => el.textContent), item.bullets);
    assert.equal(card.querySelector('.item-highlight').textContent, item.itemHighlights[0]);
    await Promise.resolve();
  } finally {
    dom.window.close();
  }
});

test('hidden and unrelated product details are excluded from title, highlights and bullets', () => {
  const result = extract('<div id="centerCol"><span id="productTitle" hidden>Old</span>' +
    '<h1 class="a-size-large">Current</h1>' +
    '<div id="itemHighlights"><li hidden>Old highlight</li></div>' +
    '<div data-asin="B000000002"><div data-feature-name="itemHighlights">Other</div></div>' +
    '<ul id="feature-bullets"><li>Visible detail</li><li hidden><span class="a-list-item">Old detail</span></li></ul></div>');
  assert.equal(result.title, 'Current');
  assert.deepEqual(result.itemHighlights, []);
  assert.deepEqual(result.bullets, ['Visible detail']);
});

# Local Changes

## 2.1.0 - Manual Amazon search results scanner (Title / ASIN)

- Add a dedicated `🔎 搜索页` tab to manually select and scan open Amazon search results pages (such as `https://amazon.com/s?k=christmas+decorations` and `/gp/search` across supported Amazon marketplaces).
- Keep default open-tabs product scanning (`🗂 已开标签页`) strictly limited to product detail pages (`/dp/` and `/gp/product/`) so search results pages are never scanned automatically.
- Extract search result ASINs, titles, sponsored status, and optional 2026 `.title-differentiators` highlights while ignoring non-result `[data-asin]` widgets, sustainability badge headings, and unlinked brand headings.
- Support switching between `标题 + ASIN`, `仅标题`, and `仅 ASIN` modes, filtering sponsored items, deduplicating by ASIN (after sponsored filtering so organic matches are preserved), and copying as TSV/Excel, numbered lists, plain lines, comma-separated ASINs, or JSON.

Validation: all 12 automated tests (9 existing regression tests + 3 search-results extraction/isolation/filtering/export tests) and JavaScript syntax checks passed; live DOM verification on `https://www.amazon.com/s?k=christmas+decorations` extracted all 48 visible products with 0 missing titles, 0 missing ASINs, and 0 badge heading leaks.

Baseline for rollback: `324e266`.

## 2.0.16 - Copy names and highlights together

- Add a 标题 + 亮点 copy option for selected products, with separate Item Name and unnumbered Item Highlights paragraphs.
- Exclude original bullets in this format and omit Item Highlights when empty.
- Keep product boundaries and ASIN labels for batch copying.

Validation: all nine existing regression tests passed; a DOM-based copy-button check verified selected-product copying, legacy titles, unnumbered highlights, omitted empty highlights, and exclusion of bullets. JavaScript syntax and whitespace checks passed.

Baseline for rollback: `4a96c79`.

## 2.0.15 - Separate highlights from numbered bullets

- Output Item Highlights as unnumbered paragraphs in structured and simple exports.
- Add blank lines between fields and before the bullet list so Markdown does not merge highlights and bullets into one numbered list.
- Display highlights as plain paragraphs in the popup, separated from the bullet section.
- Keep empty highlights omitted and preserve extraction and JSON field values.

Validation: reproduced the merged-list failure with markdown-it, then verified rendered paragraphs, separate numbered lists starting at 1 for each product, and the popup's highlight/bullet separation. All nine regression tests passed.

Baseline for rollback: `bb98edb`.

## 2.0.14 - Extract title differentiators

- Recognize `.dp-title-differentiators` within the current product's `#titleSection` as Item Highlights. The supplied product renders highlights here as plain text, with no Item Highlights label or list.
- Keep Item Name and original bullets separate, ignore highlights in other product recommendations, and continue omitting empty highlights.
- Add a title fixture captured from the supplied product and regression coverage for blank/hidden differentiators and legacy titles containing a pipe.

Validation: ran the previous and fixed `content.js` against the live B0CG96MMXQ product DOM in the in-app browser on 2026-09-11. Previous highlights: empty. Fixed highlights: the visible paragraph beginning "Interactive Plush Santa That Climbs Rope". Item Name was correct and all six existing bullet entries were unchanged. All eight regression tests and JavaScript syntax checks passed.

Baseline for rollback: `f4705af`.

## Omit empty highlights

- Hide the entire Item Highlights section when no nonblank highlights exist.
- Omit empty highlights from structured text, simple text, and JSON exports.
- Skip empty products in highlights-only output; leave the clipboard unchanged when the output is empty.
- Retain Item Name and original bullets. Extraction rules are unchanged; the supplied product's actual markup remains unverified.

Validation: popup regression coverage for missing, null, empty, and whitespace-only highlights, mixed exports, and empty clipboard operations.

Baseline for rollback: `88b34d7`.

## Separate item fields

- Extract and export `itemName` and `itemHighlights` independently; retain original `bullets`.
- Preserve legacy long names without splitting on punctuation or length.
- Recognize explicit Item Highlights fields and lists directly associated with that label; exclude those lists from bullet extraction.
- Display separate fields and add a highlights-only copy option.
- Stop substituting browser tab titles for missing extracted product names.
- Existing saved scan results must be rescanned to populate the new fields.

Validation: synthetic DOM fixtures cover legacy, explicit nested highlights, labeled highlights, and popup exports. The supplied ASIN returned an Amazon access verification page; its actual new-layout DOM is not yet verified. Unlabeled combinations in a single text node cannot be safely split and are preserved.

Baseline for rollback: `f6e3383`.

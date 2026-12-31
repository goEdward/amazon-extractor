# Local Changes

## 2.4.1 - Keep the photo gallery when a video is selected

- Match the visible photo thumbnails in order against the active product gallery while Amazon hides the main image. Retain folded originals and exclude video posters.
- Confirmed on B0HNV9R6VG. Selecting the video previously returned one photo. The main image, fourth photo and video now all return the same eight originals, twelve A+ images and one video.
- Read the popup version directly from the extension manifest.

## 2.4.0 - Amazon galleries by ASIN and product videos

- For background product tabs, read the gallery after the HTML parser reaches the end of the page. Normalize mixed-case WebP thumbnail suffixes and match the active variant before returning originals. Current-page extraction still runs immediately.
- Group publicly available videos by gallery, A+ or product description, and customer review. Copy individual or all links, save direct files, or keep the popup open to assemble supported unencrypted HLS streams as TS.
- If Amazon redirects to sign-in or verification, explain the failure and skip remaining requests to the same site in this batch.

Public-page checks used the extension scripts with a browser API adapter. B0GQL923ZG returned seven distinct 1600 × 1600 images. B07NM3RSRQ exposed gallery and A+ videos. B08HMWZBXC on Amazon UK exposed gallery and customer review videos. Video requests and TS data were checked before handing off to the downloads API.

## 2.3.1 - Read product images while the page is loading

- Read Amazon and 1688 galleries as soon as available. Skip the full page load check and unconditional Amazon scroll and delay. Retry empty galleries and pending detail sections within a time limit.
- Show the first available product during batch extraction and retain checked photos as later products finish.
- Replace the package emoji and toolbar icons with a shared orange shopping bag and download arrow.

## 2.3.0 - Extract images from links and ASINs

- Accept lists of Amazon product links, bare ASINs and 1688 desktop offer links in the image panel. Use the chosen marketplace for bare ASINs only.
- Open each product in a temporary background tab, verify the product identity, extract the gallery and A+ or detail images, and close the tab.
- Switch between products with independent selections. Request optional access to detail.1688.com only for pasted 1688 offer links.

## 2.2.1 - Amazon galleries with a secondary photo selected

- Match the visible photo and its position to the active ASIN's gallery when Amazon hides the main image.
- Preserve the original gallery order and folded photos without adding duplicate thumbnail files.
- Added a regression test for B0G3WSZCZT with the fourth photo selected and eight originals.

## 2.2.0 - 1688 product images and ASIN workflows

- Extract gallery, SKU and description images from the active 1688 desktop offer page using the existing activeTab permission. Save selections under `1688_<offer ID>` with main and detail prefixes.
- Read ASINs directly from Amazon product tab URLs, including discarded tabs. Copy unique ASINs from the selected results, one per line.
- Accept ASINs alongside product links. Bare ASINs use the selected marketplace (US by default). The ASIN-only action opens no tabs.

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

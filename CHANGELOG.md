# Local Changes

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

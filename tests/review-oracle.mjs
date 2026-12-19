// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The test oracle for the two fixed classes of the verdict reader's plain check (REVIEW_ENCODING_RULE: a Unicode tag
// character or a bidi control), shared by the property tests so the ranges are written once. It is written out here, not
// imported from lib/security-review.mjs: an oracle that reused the reader's own test would prove nothing.
// tests/review-proof.property.test.mjs asserts that BIDI_CONTROLS equals the Unicode Bidi_Control property of this Node, so a
// Unicode upgrade that changes the property fails loudly instead of drifting.

/** The whole Unicode Tags block, unassigned code points included (fail-closed): first and last code point. */
export const TAG_BLOCK_RANGE = Object.freeze([0xe0000, 0xe007f]);
/** The Unicode Bidi_Control property, written out: ALM, LRM, RLM, LRE to RLO, LRI to PDI. */
export const BIDI_CONTROLS = Object.freeze([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]);

/** Whether a code point is in the Tags block. */
export const isTag = (code) => code >= TAG_BLOCK_RANGE[0] && code <= TAG_BLOCK_RANGE[1];
/** Whether a code point is a bidi control. */
export const isBidi = (code) => BIDI_CONTROLS.includes(code);
/** Whether a code point is a tag character or a bidi control: the two classes the plain check refuses by range. */
export const isTagOrBidi = (code) => isTag(code) || isBidi(code);
/** Every code point of the two classes, as one-character strings. */
export const TAG_OR_BIDI_CHARS = Object.freeze([
  ...Array.from({ length: TAG_BLOCK_RANGE[1] - TAG_BLOCK_RANGE[0] + 1 }, (_, index) => String.fromCodePoint(TAG_BLOCK_RANGE[0] + index)),
  ...BIDI_CONTROLS.map((code) => String.fromCodePoint(code)),
]);
/** `code` as the docs write it: U+ and four or five upper-case hex digits. */
export const uPlus = (code) => `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;

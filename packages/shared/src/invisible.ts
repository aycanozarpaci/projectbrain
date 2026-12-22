/**
 * Characters that nobody sees on a screen, or that change what is seen. Text could carry terminal
 * control sequences, direction overrides, or a second text spelled in characters without a shape
 * (zero-width spaces, Unicode tags, variation selectors), so a person would approve words they
 * never saw. New text loses them on input (cleanText); what a screen is given shows the remaining
 * ones as visible escapes (escapeInvisible), which also covers text that was stored before that.
 */

/** Scripts whose words are spelled with joiners (U+200C, U+200D). */
const JOINING = 'Adlm Arab Bali Beng Deva Gujr Guru Hebr Java Khmr Knda Laoo Mand Mlym Mong Mymr Nkoo Orya Phag Sinh Syrc Taml Telu Thai Tibt'
  .split(' ')
  .map((s) => `\\p{scx=${s}}`)
  .join('');

/**
 * Joiners and variation selectors that change nothing where they stand. They belong inside emoji
 * and some scripts; anywhere else, and one after another, they only hide something.
 */
const STRAY = [
  '(?<!\\p{Extended_Pictographic})(?<![0-9#*](?=[\\ufe0e\\ufe0f]\\u20e3))[\\ufe0e\\ufe0f]',
  `(?<![${JOINING}\\p{Extended_Pictographic}\\p{Emoji_Modifier}])(?<!\\p{Extended_Pictographic}\\ufe0f)\\u200d`,
  `(?<![${JOINING}])\\u200c`,
  '(?<!\\p{scx=Mong})[\\u180b-\\u180d\\u180f]',
  '[\\ufe00-\\ufe0d]',
].join('|');

/** Dropped from all new text, except for the line breaks among the controls (see cleanText). */
const HIDDEN =
  '\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u034f\\u17b4\\u17b5\\u200b\\u202a-\\u202e\\u2060-\\u206f\\ufeff\\ufff0-\\ufffb\\u{1bca0}-\\u{1bca3}\\u{1d173}-\\u{1d17a}\\u{e0000}-\\u{e0fff}';

const DROPPED = new RegExp(`[${HIDDEN}]|${STRAY}`, 'gu');
const ESCAPED = new RegExp(`[${HIDDEN}\\u00ad\\u061c\\u180e\\u200e\\u200f\\u2028\\u2029]|${STRAY}`, 'gu');

/**
 * Text people and agents write: line breaks become "\n", invisible characters are dropped.
 * Direction marks (U+200E, U+200F, U+061C) stay, because real scripts need them.
 */
export function cleanText(value: string): string {
  return value.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(DROPPED, '');
}

/** The text with every invisible character as a visible \u{...} escape. Tabs and line breaks stay. */
export function escapeInvisible(text: string): string {
  return text.replace(ESCAPED, (ch) => `\\u{${ch.codePointAt(0)!.toString(16)}}`);
}

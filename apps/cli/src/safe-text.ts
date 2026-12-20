/**
 * Text that agents wrote, made safe to print on a person's terminal.
 *
 * A proposal could carry terminal control sequences (carriage return, ANSI escapes) or Unicode
 * direction overrides that make the screen show something other than what is stored, so a person
 * would approve text they never saw. These characters, and invisible ones such as zero-width spaces
 * and Unicode tags, are shown as visible \u{...} escapes instead. Tabs and line breaks stay.
 * New text is already cleaned on input (cleanText in @projectbrain/shared); this also covers text
 * stored before that.
 */
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;

export function shown(text: string): string {
  return text.replace(UNSAFE, (ch) => `\\u{${ch.codePointAt(0)!.toString(16)}}`);
}

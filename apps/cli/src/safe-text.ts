/**
 * Text that agents wrote, made safe to print on a person's terminal.
 *
 * A proposal could carry terminal control sequences (carriage return, ANSI escapes) or Unicode
 * direction overrides that make the screen show something other than what is stored, so a person
 * would approve text they never saw. These characters are shown as visible \uXXXX escapes instead.
 * Tabs and line breaks stay as they are.
 */
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export function shown(text: string): string {
  return text.replace(UNSAFE, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

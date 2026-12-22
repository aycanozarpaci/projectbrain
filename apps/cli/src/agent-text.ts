import { foldBlank } from '@projectbrain/shared';
import { tx } from './i18n.js';
import { shown } from './safe-text.js';

/**
 * Text that agents wrote, on the screens where a person decides about it. Such text may hold line
 * breaks, so it could push its first line out of sight or print lines that look like ProjectBrain's
 * own, even a whole second request. Here every line of it starts with a mark no text can remove:
 * "│", and "┊" where one text goes on. Long lines are broken here, not by the window, so that no
 * part of them starts at its edge without the mark. Runs of blank lines or spaces are counted.
 */
const GUTTER = '│ ';
const MORE = '┊ ';

type Tone = (s: string) => string;

/**
 * One line of ProjectBrain's own making around text from an agent, such as "Context: …". Every
 * line break in it comes from the agent, because the templates have none.
 */
export interface Entry {
  text: string;
  tone?: Tone | undefined;
  /** Colour of the first character, for a check mark. */
  mark?: Tone | undefined;
}

/** The lines of a text, safe to print, without long empty stretches. */
const foldedLines = (text: string): string[] =>
  foldBlank(shown(text), { lines: (n) => tx('[{n} blank lines]', { n }), spaces: (n) => tx('[{n} spaces]', { n }) }).map((l) => l.replaceAll('\t', '    '));

/** Terminal cells a character takes; when in doubt two, so that a line never gets too long. */
const cells = (ch: string) => (ch.codePointAt(0)! >= 0x1100 ? 2 : 1);

/** Breaks one line into pieces of at most `first` and then `next` cells, at spaces where possible. */
function broken(line: string, first: number, next: number): string[] {
  const out: string[] = [];
  let piece = '';
  let used = 0;
  let room = first;
  for (const ch of line) {
    if (used + cells(ch) > room) {
      const space = piece.lastIndexOf(' ');
      const cut = space > piece.length / 2 ? space + 1 : piece.length;
      out.push(piece.slice(0, cut));
      piece = piece.slice(cut);
      used = [...piece].reduce((n, c) => n + cells(c), 0);
      room = next;
    }
    piece += ch;
    used += cells(ch);
  }
  return [...out, piece];
}

/** The lines of an entry: the first as it is, the others with the mark for "goes on", all within `columns`. */
export function entryRows({ text, tone = (s) => s, mark }: Entry, columns = Infinity): string[] {
  const [head = '', ...rest] = foldedLines(text);
  // The indent of ProjectBrain's labels, never more, so that there is always room for the text.
  const more = `${/^ {0,8}/.exec(head)![0]}  ${MORE}`;
  const room = Math.max(columns - more.length, 10);
  const rows = [...broken(head, columns, room).map((l, i) => (i === 0 ? l : more + l)), ...rest.flatMap((l) => broken(l, room, room).map((x) => more + x))].map((l) => l.trimEnd());
  return rows.map((l, i) => (i === 0 && mark !== undefined ? mark(l.slice(0, 1)) + tone(l.slice(1)) : l === '' ? '' : tone(l)));
}

/** Entries as they stand on a decision screen: every line marked as the agent's. */
export function markedRows(entries: readonly Entry[], columns: number, dim: Tone): string[] {
  // One cell stays free, because some terminals break a line that fills the window completely.
  const inner = Math.max(columns, 24) - GUTTER.length - 1;
  return entries.flatMap((e) => entryRows(e, inner)).map((l) => (l === '' ? dim(GUTTER.trimEnd()) : `${dim(GUTTER)}${l}`));
}

/** A name or title inside one of ProjectBrain's own sentences: always a single line, cut after `max` cells. */
export function inline(text: string, max = Infinity): string {
  const line = foldedLines(text).join(' ⏎ ');
  const [head = '', ...rest] = broken(line, max, max);
  return rest.length === 0 ? line : `${head.trimEnd()}…`;
}
/** How much of a name or title such a sentence repeats. */
export const NAME_CELLS = 60;

/** One of ProjectBrain's own sentences that repeats text from an agent: where it goes on, it is marked. */
export const sentence = (text: string, columns = Infinity): string => entryRows({ text }, columns === Infinity ? columns : Math.max(columns, 24) - 1).join('\n');

/** What the marks mean, above the first text that carries them. */
export const marksLegend = (): string => tx('Lines marked │ hold text from agents; ┊ means that the text above goes on.');

/** The height of the person's terminal, when it is not known. */
export const DEFAULT_ROWS = 30;
/** Lines ProjectBrain prints below agent text before the person answers. */
const BELOW = 8;
/** When the text and what follows it do not fit the window, the person is told that its beginning scrolled away. */
export const longNotice = (rows: number, height = DEFAULT_ROWS): string[] => (rows + BELOW > height ? [tx('{n} lines of such text are above. Scroll up and read them from the beginning before you decide.', { n: rows })] : []);

/** The width of the person's terminal, when it is not known. */
export const DEFAULT_COLUMNS = 100;

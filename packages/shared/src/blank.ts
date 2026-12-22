/**
 * Empty stretches in text that agents wrote. On a screen where a person decides about such text,
 * hundreds of blank lines would move its beginning out of sight, so they are shown as a number.
 */

/** What screens show as nothing: white space, and letters that are drawn empty. */
const BLANK = '[\\s\\u115f\\u1160\\u2800\\u3164\\uffa0]';
const BLANK_LINE = new RegExp(`^${BLANK}*$`, 'u');
const BLANK_RUN = new RegExp(`${BLANK}{41,}`, 'gu');
/** More blank lines than this in a row are replaced by their number. */
const BLANK_LINES_KEPT = 2;

export interface BlankLabels {
  lines(n: number): string;
  spaces(n: number): string;
}

/** The lines of a text, with long runs of blank lines or spaces replaced by what `labels` says. */
export function foldBlank(text: string, labels: BlankLabels): string[] {
  const out: string[] = [];
  let blank = 0;
  const flush = () => {
    if (blank > BLANK_LINES_KEPT) out.push(labels.lines(blank));
    else for (; blank > 0; blank -= 1) out.push('');
    blank = 0;
  };
  for (const line of text.split('\n')) {
    if (BLANK_LINE.test(line)) blank += 1;
    else {
      flush();
      out.push(line.replace(BLANK_RUN, (run) => ` ${labels.spaces(run.length)} `));
    }
  }
  flush();
  return out;
}

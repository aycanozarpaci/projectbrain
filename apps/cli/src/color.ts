/**
 * ANSI colours for people at a terminal. Off when the output is not a TTY, when NO_COLOR is set
 * (https://no-color.org) or for TERM=dumb; then every function returns its text unchanged.
 */
export interface Paint {
  bold(s: string): string;
  dim(s: string): string;
  green(s: string): string;
  red(s: string): string;
  yellow(s: string): string;
  cyan(s: string): string;
}

const wrap = (open: number, close: number) => (s: string) => `\u001b[${open}m${s}\u001b[${close}m`;

const ON: Paint = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  green: wrap(32, 39),
  red: wrap(31, 39),
  yellow: wrap(33, 39),
  cyan: wrap(36, 39),
};
const same = (s: string) => s;
const OFF: Paint = { bold: same, dim: same, green: same, red: same, yellow: same, cyan: same };

export const paint = (on: boolean | undefined): Paint => (on ? ON : OFF);

/** Whether a stream should get colours. */
export function colorFor(stream: { isTTY?: boolean }, env: NodeJS.ProcessEnv = process.env): boolean {
  return stream.isTTY === true && env.NO_COLOR === undefined && env.TERM !== 'dumb';
}

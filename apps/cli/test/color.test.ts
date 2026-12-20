import { describe, expect, it } from 'vitest';
import { colorFor, paint } from '../src/color.js';

describe('terminal colours', () => {
  it('colour only a terminal, and never with NO_COLOR or TERM=dumb', () => {
    expect(colorFor({ isTTY: true }, {})).toBe(true);
    expect(colorFor({ isTTY: false }, {})).toBe(false);
    expect(colorFor({}, {})).toBe(false);
    expect(colorFor({ isTTY: true }, { NO_COLOR: '' })).toBe(false);
    expect(colorFor({ isTTY: true }, { TERM: 'dumb' })).toBe(false);
  });

  it('wraps text in ANSI codes when on and leaves it alone when off', () => {
    expect(paint(true).green('yes')).toBe('\u001b[32myes\u001b[39m');
    expect(paint(true).bold(paint(true).cyan('Rule'))).toBe('\u001b[1m\u001b[36mRule\u001b[39m\u001b[22m');
    expect(paint(false).red('no')).toBe('no');
    expect(paint(undefined).dim('x')).toBe('x');
  });
});

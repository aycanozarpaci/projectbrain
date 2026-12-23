import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectIcon } from '../src/index.js';

const OPEN = '<svg xmlns="http://www.w3.org/2000/svg">';
const LIMIT = 64 * 1024;

describe('project icon', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pb-icon-'));
    mkdirSync(join(root, '.projectbrain'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const usable = (svg: string): boolean => {
    writeFileSync(join(root, '.projectbrain', 'icon.svg'), svg);
    const icon = projectIcon(root);
    return icon !== null && icon !== 'unusable';
  };

  it('takes a complete SVG with its namespace', () => {
    expect(usable(`${OPEN}<path d="M0 0"/></svg>`)).toBe(true);
    expect(usable(`<?xml version="1.0"?>\n<!-- an <svg> -->\n${OPEN}</svg>\n<!-- a --> <!---->\n`)).toBe(true);
    expect(usable(`<svg\n  viewBox="0 0 1 1"\n  xmlns = 'http://www.w3.org/2000/svg'/>`)).toBe(true);
  });

  it('refuses one that no browser would draw', () => {
    expect(usable('<svg viewBox="0 0 1 1"></svg>')).toBe(false);
    expect(usable(`${OPEN}<path d="M0`)).toBe(false);
    expect(usable(`${OPEN}</svg> text`)).toBe(false);
    expect(usable(`${OPEN}</svg> -->`)).toBe(false);
    expect(usable('-->')).toBe(false);
  });

  it('is quick with a file made to keep it busy', () => {
    const fill = (start: string, part: string, end = ''): string =>
      start + part.repeat(Math.floor((LIMIT - start.length - end.length) / part.length)) + end;
    const files = [
      fill(`${OPEN}</svg>`, '<!---->', 'x'),
      fill(`${OPEN}</svg>`, '<!---->', 'x-->'),
      fill(`${OPEN}</svg>`, '<!-- --> ', 'x'),
      fill(`${OPEN}</svg>`, '-->'),
      fill(`${OPEN}</svg>`, ' ', 'x'),
      fill('', '<svg '),
      fill('', '<svg xmlns '),
      fill('<svg', ' xmlns', '>'),
      fill('<svg xmlns', ' ', '>'),
    ];
    const start = performance.now();
    for (const file of files) usable(file);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

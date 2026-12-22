import { COLORS } from '@projectbrain/core';
import { describe, expect, it } from 'vitest';
import { styleIn } from '../src/colors.js';
import { STYLE } from '../src/style.js';

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};
/** The value of a token in the light (first) and the dark (second) set. */
const token = (css: string, name: string): string[] => [...css.matchAll(new RegExp(`[ {]${name}: ([^;]+);`, 'g'))].map((m) => m[1]!);

describe('the colors of the dashboard', () => {
  it.each(COLORS)('%s keeps text readable on its grounds in both themes', (color) => {
    const css = styleIn(color, STYLE);
    for (const theme of [0, 1]) {
      for (const text of ['--ink', '--ink-2', '--muted', '--faint'])
        for (const ground of ['--canvas', '--panel', '--lane', '--sunken', '--hover']) expect(contrast(token(css, text)[theme]!, token(css, ground)[theme]!), `${text} on ${ground}, ${theme}`).toBeGreaterThanOrEqual(4.5);
      for (const plate of ['--night', '--console', '--plate'])
        for (const ground of token(css, plate)[theme]!.match(/#[0-9a-f]{6}/g)!) expect(contrast(token(css, '--on-night-2')[0]!, ground), `${plate} ${ground}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(COLORS)('%s leaves the colors that mean something as they are', (color) => {
    const css = styleIn(color, STYLE);
    for (const name of ['--signal', '--ok', '--bad', '--h-tasks', '--h-decisions', '--s-done', '--l-done', '--c1', '--c2']) expect(token(css, name), name).toEqual(token(STYLE, name));
    expect(css).toContain('.tile.mint { --glow: #1c9366;');
  });

  it('turns the material and shows a sample of every color in every sheet', () => {
    const nights = COLORS.map((c) => token(styleIn(c, STYLE), '--night')[0]!);
    expect(new Set(nights).size).toBe(COLORS.length);
    const samples = (c: (typeof COLORS)[number]) => styleIn(c, STYLE).split('\n').filter((l) => l.startsWith('.tone-'));
    expect(samples('pine')).toHaveLength(COLORS.length);
    expect(samples('plum')).toEqual(samples('pine'));
    expect(styleIn('petrol', STYLE)).not.toMatch(/NaN|undefined/);
  });
});

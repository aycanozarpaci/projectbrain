import { COLORS, type Color } from '@projectbrain/core';

/**
 * The dashboard's material in other colors. The stylesheet is written once, in pine; another color
 * is the same sheet with every green of the material turned to a new hue. Lightness stays as it is
 * (measured in OKLCH), so depth and contrast stay too. What a color means does not change: the
 * lobes, task states, charts and filled tiles keep theirs.
 */

type Rgb = [number, number, number];

/** Hue in degrees, how much of the pine's strength, and a little light for the dark plates. */
const TONES: Record<Exclude<Color, 'pine'>, { hue: number; strength: number; light: number }> = {
  emerald: { hue: 163, strength: 1.75, light: 0 },
  forest: { hue: 140, strength: 1.05, light: 0 },
  petrol: { hue: 212, strength: 1.25, light: 0.01 },
  midnight: { hue: 264, strength: 1.9, light: 0 },
  plum: { hue: 325, strength: 1.6, light: 0 },
  graphite: { hue: 170, strength: 0.12, light: 0 },
};

/** Declarations and rules whose color says something: kinds of record, states, first chart series, tiles. */
const MEANS_SOMETHING = /^\s*(?:--h-|--ok|--s-|--l-|--c1)/;
const TILES = /^\.tile|\.tile\./;

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const gamma = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const rad = Math.PI / 180;

function toOklch(rgb: Rgb): [number, number, number] {
  const [r, g, b] = rgb.map((v) => linear(v / 255)) as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(A, B), Math.atan2(B, A) / rad];
}

/** Back to a screen color; one the screen cannot show loses strength, not its hue. */
function fromOklch(L: number, chroma: number, hue: number): Rgb {
  let out: Rgb = [0, 0, 0];
  for (let c = chroma, i = 0; i < 40; i++, c *= 0.95) {
    const A = c * Math.cos(hue * rad);
    const B = c * Math.sin(hue * rad);
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    out = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
    if (out.every((v) => v >= -0.0005 && v <= 1.0005)) break;
  }
  return out.map((v) => Math.round(gamma(Math.min(1, Math.max(0, v))) * 255)) as Rgb;
}

function turn(rgb: Rgb, color: Exclude<Color, 'pine'>): Rgb {
  const t = TONES[color];
  const [L, C, h] = toOklch(rgb);
  // Not a green of the material: greys without a hue, yellow, blue, the brands' colors.
  if (C < 0.004 || h < 140 || h > 192) return rgb;
  // Graphite keeps the bright mint of the logo as its only color.
  if (color === 'graphite' && C > 0.09) return rgb;
  const dark = L < 0.5;
  return fromOklch(L + (dark && C > 0.02 ? t.light : 0), C * (dark ? t.strength : Math.min(t.strength, 1.15)), t.hue);
}

const hex = (rgb: Rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

function recolor(css: string, color: Exclude<Color, 'pine'>): string {
  const declaration = (d: string) =>
    MEANS_SOMETHING.test(d)
      ? d
      : d
          .replace(/#[0-9a-fA-F]{6}\b/g, (x) => hex(turn([1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16)) as Rgb, color)))
          .replace(/rgba\((\d+), (\d+), (\d+)/g, (_, r: string, g: string, b: string) => `rgba(${turn([Number(r), Number(g), Number(b)], color).join(', ')}`);
  return css
    .split('\n')
    .map((line) => (TILES.test(line) ? line : line.split(';').map(declaration).join(';')))
    .join('\n');
}

/** The samples in Settings: each shows its own color, whichever is on. */
const SAMPLE = '{ background: radial-gradient(70% 120% at 85% 0%, #5fe3ab 0%, transparent 60%), linear-gradient(150deg, #1a5143 0%, #103128 45%, #091c17 100%) #103128; }';
const samples = COLORS.map((c) => (c === 'pine' ? `.tone-${c} ${SAMPLE}` : recolor(`.tone-${c} ${SAMPLE}`, c))).join('\n');

const made = new Map<Color, string>();

/** The stylesheet in one color; worked out once. */
export function styleIn(color: Color, css: string): string {
  let out = made.get(color);
  if (out === undefined) {
    out = `${color === 'pine' ? css : recolor(css, color)}\n${samples}\n`;
    made.set(color, out);
  }
  return out;
}

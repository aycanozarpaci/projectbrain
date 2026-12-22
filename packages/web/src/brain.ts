import { Html, html } from './html.js';

/**
 * The project's records as a brain of light points: the dashboard's picture of what the project
 * knows. Each lobe is one kind of record, and as many of its points shine as the project has
 * records of that kind. `brainModel` is a stack of flat slices that the stylesheet spaces out in
 * depth and sways slowly, so the model needs no script; `brainView` is the same brain as one flat
 * drawing, for page headers and project cards.
 */

export const LOBES = ['decisions', 'rules', 'tasks', 'memory', 'notes', 'waiting'] as const;
export type Lobe = (typeof LOBES)[number];
export type LobeCounts = Record<Lobe, number>;

interface Point {
  /** Left to right, back to front, bottom to top; about -1..1 each. */
  x: number;
  y: number;
  z: number;
  slice: number;
  lobe: Lobe;
}

/** Slices of the model; the stylesheet spaces .z0 .. .z21 (see BRAIN_STYLE). */
export const SLICES = 22;
const BOTTOM = -0.78;
const TOP = 0.6;
const height = (slice: number): number => BOTTOM + ((TOP - BOTTOM) * slice) / (SLICES - 1);

/** The same numbers on every machine and in every run: the brain of a project never flickers. */
function noise(n: number): number {
  let h = (n + 0x9e3779b9) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x21f0aaad);
  h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

function lobeAt(y: number, z: number): Lobe {
  if (z < -0.02 && y > -0.42 - z * 0.4) return y > 0.68 ? 'decisions' : 'memory';
  if (y > 0.18 + z * 0.25) return 'decisions';
  return y > -0.5 + z * 0.35 ? 'rules' : 'tasks';
}

/** Walks a closed or open line and drops a point every `step`. */
function along(line: Array<[number, number]>, step: number, each: (x: number, y: number) => void): void {
  let rest = 0;
  for (let i = 1; i < line.length; i += 1) {
    const [x0, y0] = line[i - 1]!;
    const [x1, y1] = line[i]!;
    const length = Math.hypot(x1 - x0, y1 - y0);
    let at = rest;
    while (at < length) {
      const t = at / length;
      each(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
      at += step;
    }
    rest = at - length;
  }
}

/** The outer side of one hemisphere at height z, with its folds; the wall of the gap stays open. */
function hemisphere(z: number, side: 1 | -1): Array<[number, number]> {
  const up = z >= 0;
  const reach = (1 - Math.abs(z / (up ? 0.63 : 0.46)) ** 2.5) ** (1 / 2.5);
  if (!(reach > 0.12)) return [];
  const gap = 0.035 + Math.max(0, -z - 0.06) * 0.5;
  // The temporal lobes end before the forehead does, and the underside is shorter.
  const back = up ? 0.96 : 0.96 - Math.min(0.42, -z * 1.1);
  const front = up ? 0.94 : 0.94 - Math.min(0.34, -z * 0.9);
  const line: Array<[number, number]> = [];
  const steps = 110;
  for (let i = 0; i <= steps; i += 1) {
    const a = -Math.PI / 2 + (Math.PI * i) / steps;
    const folds = 1 + 0.036 * Math.sin(8 * a + 6 * z + side) + 0.034 * Math.sin(15 * a - 9 * z + side * 2) + 0.016 * Math.sin(27 * a + 17 * z);
    const y = Math.sin(a) * (a > 0 ? front : back) * reach * folds;
    const taper = 1 - 0.16 * Math.max(0, y) ** 1.6;
    const x = gap + Math.cos(a) * 0.72 * reach * folds * taper;
    line.push([side * x, y]);
  }
  return line;
}

const POINTS: Point[] = [];
/** Each slice's outline, one path per lobe it passes through. */
const OUTLINES: Array<Partial<Record<Lobe, string>>> = Array.from({ length: SLICES }, () => ({}));
const UNIT = 100;
const at = (v: number): string => String(Math.round(v * UNIT * 10) / 10);

(() => {
  for (let s = 0; s < SLICES; s += 1) {
    const z = height(s);
    const trace = (line: Array<[number, number]>, step: number, lobe: (y: number) => Lobe) => {
      let last: Lobe | null = null;
      for (const [x, y] of line.filter((_, i) => i % 2 === 0)) {
        const here = lobe(y);
        const point = `${at(x)} ${at(-y)}`;
        if (last !== null && here !== last) OUTLINES[s]![last] += `L${point}`;
        OUTLINES[s]![here] = `${OUTLINES[s]![here] ?? ''}${here === last ? 'L' : 'M'}${point}`;
        last = here;
      }
      along(line, step, (x, y) => POINTS.push({ x, y, z, slice: s, lobe: lobe(y) }));
    };
    for (const side of [1, -1] as const) trace(hemisphere(z, side), 0.05, (y) => lobeAt(y, z));
    // The cerebellum: a small striped ball under the back of the brain.
    const c = 1 - ((z + 0.44) / 0.22) ** 2;
    if (c > 0.05) {
      const r = Math.sqrt(c);
      for (const side of [1, -1] as const) {
        const line: Array<[number, number]> = [];
        for (let i = 0; i <= 40; i += 1) {
          const a = -Math.PI / 2 + (Math.PI * i) / 40;
          line.push([side * Math.max(0.02, Math.cos(a) * 0.48 * r), -0.62 + Math.sin(a) * 0.27 * r]);
        }
        trace(line, 0.045, () => 'notes');
      }
    }
    // The stem, where signals leave the brain: what waits for the person.
    if (z < -0.3) {
      const r = 0.13 - 0.05 * Math.min(1, (-z - 0.3) * 2);
      const cy = -0.22 + (z + 0.3) * 0.2;
      trace(Array.from({ length: 25 }, (_, i): [number, number] => [Math.cos((i / 24) * 2 * Math.PI) * r, cy + Math.sin((i / 24) * 2 * Math.PI) * r]), 0.05, () => 'waiting');
    }
  }
})();

/** Each lobe's points in the fixed order in which they light up. */
const ORDER = Object.fromEntries(
  LOBES.map((lobe) => [lobe, POINTS.map((p, i) => ({ p, k: noise(i) })).filter((e) => e.p.lobe === lobe).sort((a, b) => a.k - b.k).map((e) => e.p)]),
) as Record<Lobe, Point[]>;

const NICE = [1, 2, 5];
/** Records behind one point: 1 while every record has its own, then 2, 5, 10, 20… for the fullest lobe. */
export function recordsPerPoint(counts: LobeCounts): number {
  for (let power = 1; ; power *= 10) {
    for (const n of NICE) if (LOBES.every((l) => counts[l] / (n * power) <= ORDER[l].length)) return n * power;
  }
}

/** The points that shine for these counts. */
function lit(counts: LobeCounts, per: number): Set<Point> {
  const on = new Set<Point>();
  for (const l of LOBES) for (const p of ORDER[l].slice(0, Math.ceil(counts[l] / per))) on.add(p);
  return on;
}

/** Points as one path of zero-length lines: with round line ends each is a dot, at a few bytes a point. */
const dots = (cls: string, points: Array<[number, number]>): string => (points.length ? `<path class="${cls}" d="${points.map(([x, y]) => `M${at(x)} ${at(y)}h0`).join('')}"/>` : '');

/** The turning model. It is a picture of numbers the page also shows as text, so readers skip it. */
export function brainModel(counts: LobeCounts): Html {
  const on = lit(counts, recordsPerPoint(counts));
  const slices = Array.from({ length: SLICES }, (_, s) => {
    const here = POINTS.filter((p) => p.slice === s);
    const flat = (list: Point[]) => list.map((p): [number, number] => [p.x, -p.y]);
    const shine = LOBES.map((l) => {
      const list = flat(here.filter((p) => p.lobe === l && on.has(p)));
      return dots(`halo b-${l}`, list) + dots(`b-${l}`, list);
    }).join('');
    return `<svg class="z${s}" viewBox="-110 -110 220 220" aria-hidden="true" focusable="false">${LOBES.map((l) => (OUTLINES[s]![l] ? `<path class="rim b-${l}" d="${OUTLINES[s]![l]}"/>` : '')).join('')}${dots('off', flat(here.filter((p) => !on.has(p))))}${shine}</svg>`;
  });
  return html`<div class="brain" aria-hidden="true"><div class="brain-turn">${new Html(slices.join(''))}</div></div>`;
}

/** Seen from the front left and a little from above. */
const TURN = -0.72;
const TILT = 0.36;
const FLAT = new Map(
  POINTS.map((p) => {
    const x = p.x * Math.cos(TURN) - p.y * Math.sin(TURN);
    const depth = p.x * Math.sin(TURN) + p.y * Math.cos(TURN);
    return [p, { x, y: -(p.z * Math.cos(TILT) - depth * Math.sin(TILT)), near: depth * Math.cos(TILT) + p.z * Math.sin(TILT) }];
  }),
);

/**
 * The brain as one still drawing. With `only`, just that lobe shines, at full strength: a page's
 * header shows which part of the project's memory it is.
 */
export function brainView(show: LobeCounts | Lobe | 'all'): Html {
  const one = typeof show === 'string' ? show : null;
  const on = one === null ? lit(show as LobeCounts, recordsPerPoint(show as LobeCounts)) : new Set(POINTS.filter((p) => one === 'all' || p.lobe === one));
  const flat = (list: Point[]) => list.map((p): [number, number] => [FLAT.get(p)!.x, FLAT.get(p)!.y]);
  // What is behind is drawn first and fainter, so the drawing keeps its depth.
  const layer = (behind: boolean) => {
    const here = POINTS.filter((p) => FLAT.get(p)!.near < 0 === behind);
    return `<g class="${behind ? 'far' : 'near'}">${dots('off', flat(here.filter((p) => !on.has(p))))}${LOBES.map((l) => dots(`b-${l}`, flat(here.filter((p) => p.lobe === l && on.has(p))))).join('')}</g>`;
  };
  return new Html(`<svg class="brain-flat" viewBox="-112 -92 224 188" aria-hidden="true" focusable="false">${layer(true)}${layer(false)}</svg>`);
}

/** Depth of each slice and the look of the points; part of the dashboard's stylesheet. */
export const BRAIN_STYLE = `
.brain { --size: 460px; position: relative; width: var(--size); height: var(--size); perspective: 1100px; }
.brain-turn { position: absolute; inset: 0; transform-style: preserve-3d; transform: rotateX(70deg) rotateZ(76deg); animation: brain-sway 30s ease-in-out infinite alternate; }
@keyframes brain-sway { from { transform: rotateX(70deg) rotateZ(38deg); } to { transform: rotateX(70deg) rotateZ(122deg); } }
.brain svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; transform: translateZ(var(--z)); animation: slice-in 1.1s cubic-bezier(.2, .8, .2, 1) var(--late) backwards; }
@keyframes slice-in { from { transform: translateZ(0); opacity: 0; } }
${Array.from({ length: SLICES }, (_, s) => `.brain .z${s} { --z: calc(var(--size) * ${((height(s) + 0.02) / 2.2).toFixed(4)}); --late: ${(s * 0.03).toFixed(2)}s; }`).join('\n')}
.brain path, .brain-flat path { fill: none; stroke: var(--b, currentColor); stroke-width: 3.3; stroke-linecap: round; }
.brain .rim { stroke-width: .9; stroke-linejoin: round; opacity: .42; }
.brain .off { --b: rgba(200, 240, 225, .2); stroke-width: 1.7; }
.brain .halo { stroke-width: 9; opacity: .2; }
.b-decisions { --b: var(--h-decisions); } .b-rules { --b: var(--h-rules); } .b-memory { --b: var(--h-memory); } .b-tasks { --b: var(--h-tasks); } .b-notes { --b: var(--h-notes); } .b-waiting { --b: var(--h-waiting); }
.brain-flat { display: block; width: 100%; height: auto; }
.brain-flat path { stroke-width: 2.5; }
.brain-flat .off { --b: rgba(200, 240, 225, .22); stroke-width: 1.5; }
.brain-flat .far { opacity: .38; }
`;

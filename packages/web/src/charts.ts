import { max, ticks } from 'd3-array';
import { arc, pie, type PieArcDatum } from 'd3-shape';
import { Html, html } from './html.js';
import { M } from './i18n.js';
import { num } from './shell.js';

/**
 * Charts drawn on the server with D3's shape and array modules: plain SVG and HTML, so they need
 * no script and the strict CSP stays as it is. Positions that depend on data use SVG attributes or
 * the h0..h100 classes, because inline styles are not allowed. Each value is also readable on
 * hover or focus, and as text on the same page.
 */

/** One day of a time chart; `day` is a local calendar day, YYYY-MM-DD. */
export interface DayPoint {
  day: string;
  /** One value per series, bottom first. */
  values: number[];
  href?: string;
}

/** YYYY-MM-DD of a local date. */
export const dayKey = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayDate = (key: string): Date => {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
};
export const dayLabel = (key: string, long = false): string =>
  dayDate(key).toLocaleDateString(M().locale.date, long ? { weekday: 'long', day: 'numeric', month: 'long' } : { day: 'numeric', month: 'short' });
/** The last `n` local days, oldest first. */
export function lastDays(n: number, now = new Date()): string[] {
  return Array.from({ length: n }, (_, i) => dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (n - 1 - i))));
}

/** 1,200 as is; 12.4K and 3.1M above 10,000. */
export const compact = (n: number): string => (Math.abs(n) < 10_000 ? num(n) : n.toLocaleString(M().locale.number, { notation: 'compact', maximumFractionDigits: 1 }));

const f = (n: number): string => String(Math.round(n * 100) / 100);
const svg = (attrs: string, body: string): Html => new Html(`<svg ${attrs} aria-hidden="true" focusable="false">${body}</svg>`);

function legend(series: string[]): Html | '' {
  return series.length < 2 ? '' : html`<ul class="legend">${series.map((s, i) => html`<li><span class="hue s${i + 1}" aria-hidden="true"></span>${s}</li>`)}</ul>`;
}

/** Clean axis steps that start at zero and cover the data. */
function scaleFor(points: DayPoint[]): { top: number; steps: number[] } {
  const highest = max(points, (p) => p.values.reduce((a, b) => a + b, 0)) ?? 0;
  if (highest <= 0) return { top: 1, steps: [0] };
  const raw = ticks(0, highest, 3).filter((t) => Number.isInteger(t));
  const step = raw.length > 1 ? raw[1]! - raw[0]! : highest;
  const top = Math.ceil(highest / step) * step;
  const steps: number[] = [];
  for (let v = 0; v <= top; v += step) steps.push(v);
  return { top, steps };
}

interface TimeChartOptions {
  title: string;
  series: string[];
  /** What a value counts, e.g. "tokens". */
  unit: string;
}

/** Amounts per day as stacked columns; a day with a link opens what happened on it. */
export function timeChart(points: DayPoint[], o: TimeChartOptions): Html {
  const { top, steps } = scaleFor(points);
  const n = points.length;
  const total = (p: DayPoint) => p.values.reduce((a, b) => a + b, 0);
  const y = (v: number) => 100 - (v / top) * 100;
  const shape = steps.map((s) => `<line class="grid" x1="0" x2="100" y1="${f(y(s))}" y2="${f(y(s))}"/>`).join('');
  const share = (v: number) => Math.max(v > 0 ? 2 : 0, Math.round((v / top) * 100));
  const labels = Math.min(n, 5);
  const shown = new Set(Array.from({ length: labels }, (_, i) => Math.round((i * (n - 1)) / Math.max(1, labels - 1))));
  const days = points.map((p, i) => {
    const tip = html`<span class="tip${i > n * 0.6 ? ' left' : ''}"><strong>${dayLabel(p.day, true)}</strong>${p.values.map((v, k) => html`<span>${o.series.length > 1 ? html`<span class="hue s${k + 1}"></span>${o.series[k]} ` : ''}<b>${num(v)}</b> ${o.unit}</span>`)}</span>`;
    const bars = html`<span class="stackbar">${p.values.map((v, k) => (v > 0 ? html`<span class="seg s${k + 1} h${share(v)}"></span>` : '')).reverse()}</span>`;
    const label = `${dayLabel(p.day, true)}: ${num(total(p))} ${o.unit}`;
    return p.href && total(p) > 0 ? html`<a class="day" href="${p.href}" aria-label="${label}">${bars}${tip}</a>` : html`<span class="day">${bars}${tip}</span>`;
  });
  return html`<figure class="chart"><figcaption>${o.title}${legend(o.series)}</figcaption>
<div class="plot"><div class="y-axis" aria-hidden="true">${steps.slice().reverse().map((s) => html`<span>${compact(s)}</span>`)}</div>
<div class="plot-area">${svg('class="canvas" viewBox="0 0 100 100" preserveAspectRatio="none"', shape)}<div class="days">${days}</div></div>
<div class="x-axis" aria-hidden="true">${points.map((p, i) => html`<span>${shown.has(i) ? html`<b>${dayLabel(p.day)}</b>` : ''}</span>`)}</div></div></figure>`;
}

/** A few values as bare bars, for a tile or the menu; the numbers stand on the page they link to. */
export function sparkBars(values: number[]): Html {
  const top = max(values) ?? 0;
  const step = 10;
  const bars = values.map((v, i) => {
    const h = top > 0 && v > 0 ? Math.max(3, (v / top) * 40) : 1.5;
    return `<rect${v > 0 ? '' : ' class="none"'} x="${i * step}" y="${f(40 - h)}" width="6" height="${f(h)}" rx="${v > 0 ? 2 : 0.75}"/>`;
  });
  return svg(`class="spark" viewBox="0 0 ${values.length * step - 4} 40" preserveAspectRatio="none"`, bars.join(''));
}

/** A half ring with one piece per item (a health check), a number inside. */
export function gauge(items: Array<{ tone: string; label: string }>, big: string, small: string): Html {
  const slices = pie<{ tone: string; label: string }>().sort(null).value(() => 1).startAngle(-Math.PI / 2 - 0.25).endAngle(Math.PI / 2 + 0.25).padAngle(0.05)(items);
  const shape = arc<PieArcDatum<{ tone: string; label: string }>>().innerRadius(66).outerRadius(96).cornerRadius(5);
  const paths = slices.map((s) => html`${new Html(`<path class="${s.data.tone}" d="${shape(s) ?? ''}">`)}<title>${s.data.label}</title>${new Html('</path>')}`.value).join('');
  return html`<div class="gauge" role="img" aria-label="${big} ${small}">${new Html(`<svg viewBox="-100 -100 200 128" aria-hidden="true" focusable="false">${paths}</svg>`)}<div class="gauge-text"><strong>${big}</strong><span>${small}</span></div></div>`;
}

/** A whole as blocks, the done ones filled: at most `most` of them, each for an equal share. */
export function blocks(done: number, total: number, most = 30): Html {
  const n = Math.min(most, total);
  const on = total === 0 ? 0 : done === total ? n : Math.min(n - 1, Math.round((done / total) * n));
  return html`<span class="blocks" aria-hidden="true">${Array.from({ length: n }, (_, i) => html`<i class="${i < on ? 'on' : ''}"></i>`)}</span>`;
}

/** Horizontal bars for a few named amounts, the largest first; the value stands at the end. */
export function rankBars(rows: Array<{ label: Html | string; value: number; note?: string }>): Html {
  const most = max(rows, (r) => r.value) ?? 0;
  return html`<ul class="rank">${rows.map(
    (r) => html`<li><span class="rank-label">${r.label}</span><span class="rank-track"><span class="rank-bar w${most > 0 ? Math.max(5, Math.round((r.value / most) * 20) * 5) : 0}"></span></span><span class="rank-value">${num(r.value)}</span>${r.note ? html`<span class="rank-note">${r.note}</span>` : ''}</li>`,
  )}</ul>`;
}

export interface Part {
  label: string;
  value: number;
  /** A class that sets --hue, e.g. a task status. */
  tone: string;
}

/** One whole split into its parts, with a legend that carries the numbers. */
export function splitBar(parts: Part[], small = false): Html {
  const shown = parts.filter((p) => p.value > 0);
  const whole = shown.reduce((a, p) => a + p.value, 0);
  const label = shown.map((p) => `${p.label}: ${num(p.value)}`).join(', ');
  let x = 0;
  const gap = shown.length > 1 ? 0.6 : 0;
  const width = 100 - gap * (shown.length - 1);
  const rects = shown.map((p) => {
    const w = (p.value / whole) * width;
    const r = `<rect class="${p.tone}" x="${f(x)}" y="0" width="${f(w)}" height="10"/>`;
    x += w + gap;
    return r;
  });
  const bar = html`<span class="split${small ? ' small' : ''}" role="img" aria-label="${label}" title="${label}">${svg('viewBox="0 0 100 10" preserveAspectRatio="none"', rects.join(''))}</span>`;
  if (small) return bar;
  return html`${bar}<ul class="legend split-legend">${shown.map((p) => html`<li><span class="hue ${p.tone}" aria-hidden="true"></span>${p.label} <b>${num(p.value)}</b></li>`)}</ul>`;
}

/** A ring with one piece per item (a health check), drawn in the item's tone, a number inside. */
export function ring(items: Array<{ tone: string; label: string }>, big: string, small: string): Html {
  const slices = pie<{ tone: string; label: string }>().sort(null).value(() => 1).padAngle(items.length > 1 ? 0.05 : 0)(items);
  const shape = arc<PieArcDatum<{ tone: string; label: string }>>().innerRadius(40).outerRadius(49).cornerRadius(2);
  // Piece titles are plain text from this program, but they are escaped like everything else.
  const paths = slices.map((s) => html`${new Html(`<path class="${s.data.tone}" d="${shape(s) ?? ''}">`)}<title>${s.data.label}</title>${new Html('</path>')}`.value).join('');
  return html`<div class="ring" role="img" aria-label="${big} ${small}">${new Html(`<svg viewBox="-50 -50 100 100" aria-hidden="true" focusable="false">${paths}</svg>`)}<div class="ring-text"><strong>${big}</strong><span>${small}</span></div></div>`;
}

/**
 * A year-in-weeks heatmap like a contribution graph: one square per day, darker with more steps,
 * each day a link. Five levels by quarters of the busiest day, so one huge day does not hide the rest.
 */
export function heatmap(counts: Map<string, number>, weeks: number, href: (day: string) => string, now = new Date()): Html {
  const m = M().charts;
  const values = [...counts.values()].filter((v) => v > 0).sort((a, b) => a - b);
  const q = (p: number) => values[Math.min(values.length - 1, Math.floor(p * values.length))] ?? 1;
  const cut = [q(0.25), q(0.5), q(0.75)];
  const level = (v: number) => (v <= 0 ? 0 : 1 + cut.filter((c) => v > c).length);
  // Weeks start on Monday; the last column is the current week.
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const monday = new Date(today.getTime());
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  const cell = 13;
  const step = 16;
  const top = 18;
  let out = '';
  let lastMonth = -1;
  let lastLabel = -10;
  for (let w = 0; w < weeks; w += 1) {
    const start = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - (weeks - 1 - w) * 7);
    if (start.getMonth() !== lastMonth) {
      if (w - lastLabel >= 3 && w < weeks - 1) {
        out += html`${new Html(`<text class="hm-label" x="${w * step}" y="11">`)}${start.toLocaleDateString(M().locale.date, { month: 'short' })}${new Html('</text>')}`.value;
        lastLabel = w;
      }
      lastMonth = start.getMonth();
    }
    for (let d = 0; d < 7; d += 1) {
      const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + d);
      if (day.getTime() > today.getTime()) break;
      const key = dayKey(day);
      const n = counts.get(key) ?? 0;
      const rect = `<rect class="hm l${level(n)}" x="${w * step}" y="${top + d * step}" width="${cell}" height="${cell}" rx="3">`;
      const label = html`<title>${m.dayTitle(dayLabel(key, true), num(n))}</title>`;
      const square = html`${new Html(rect)}${label}${new Html('</rect>')}`;
      out += n > 0 ? html`<a href="${href(key)}" aria-label="${m.dayTitle(dayLabel(key, true), num(n))}">${square}</a>`.value : square.value;
    }
  }
  const w = weeks * step - (step - cell);
  const h = top + 7 * step - (step - cell);
  return html`<div class="heatmap">${new Html(`<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="group" aria-label="`)}${m.heatmap}${new Html(`">${out}</svg>`)}
<p class="hm-key" aria-hidden="true">${m.less}<span class="hm l0"></span><span class="hm l1"></span><span class="hm l2"></span><span class="hm l3"></span><span class="hm l4"></span>${m.more}</p></div>`;
}



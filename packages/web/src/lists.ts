import { PAGE_SIZES, type Paged, type PageRequest } from '@projectbrain/core';
import { html, type Html } from './html.js';
import { M, statusLabel } from './i18n.js';
import { icon } from './icons.js';
import { num } from './shell.js';

/**
 * Long lists: a search box and one quick choice are always visible, the rest of the filters open
 * on demand, and the page comes from the database a page at a time. Everything lives in the
 * address, so a filtered list can be bookmarked and the back button works; no script is needed.
 */

export interface FilterField {
  /** The query parameter. */
  name: string;
  label: string;
  kind: 'select' | 'date';
  /** For a select: [value, label]; an empty value ("all") is added in front. */
  options?: Array<[string, string]>;
}

/** The choice shown as tabs above the list, e.g. the status. */
export interface QuickFilter {
  name: string;
  label: string;
  /** [value, label, count]; the first one is what the plain address shows. */
  options: Array<[string, string, number?]>;
}

export interface ListState {
  text: string;
  page: number;
  size: number;
  values: Record<string, string>;
}

/** The list's state from the address. Values the page did not offer are ignored, not refused. */
export function readList(params: URLSearchParams, fields: FilterField[], quick?: QuickFilter): ListState {
  const values: Record<string, string> = {};
  for (const f of fields) {
    const v = params.get(f.name) ?? '';
    if (f.kind === 'date' ? /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) : (f.options ?? []).some(([o]) => o === v)) values[f.name] = v;
  }
  if (quick) {
    const v = params.get(quick.name) ?? '';
    values[quick.name] = quick.options.some(([o]) => o === v) ? v : quick.options[0]![0];
  }
  const size = Number(params.get('size'));
  const page = Number(params.get('page'));
  return {
    text: (params.get('q') ?? '').trim().slice(0, 200),
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    size: (PAGE_SIZES as readonly number[]).includes(size) ? size : PAGE_SIZES[0],
    values,
  };
}

export const pageRequest = (s: ListState): PageRequest => ({ limit: s.size, page: s.page });

/** The list's address with some values changed; any change but the page itself starts at page 1. */
export function listHref(path: string, s: ListState, change: Partial<Record<string, string>> = {}, quick?: QuickFilter): string {
  const q = new URLSearchParams();
  const text = change['q'] ?? s.text;
  if (text) q.set('q', text);
  for (const [k, old] of Object.entries(s.values)) {
    const v = change[k] ?? old;
    if (v && !(quick?.name === k && v === quick.options[0]![0])) q.set(k, v);
  }
  const size = Number(change['size'] ?? s.size);
  if (size !== PAGE_SIZES[0]) q.set('size', String(size));
  const page = Number(change['page'] ?? 1);
  if (page > 1) q.set('page', String(page));
  const search = q.toString();
  return search ? `${path}?${search}` : path;
}

/** Whether anything but the quick choice narrows the list. */
export const isFiltered = (s: ListState, fields: FilterField[]): boolean => Boolean(s.text) || fields.some((f) => s.values[f.name]);

/** The filters behind the "Filters" button, as labelled fields in a panel. */
export function filterPanel(fields: Html[], active: number): Html {
  const m = M().list;
  return html`<details class="more-filters"><summary>${icon('sliders-horizontal')}<span>${m.filters}</span>${active ? html`<span class="count">${active}</span>` : ''}</summary>
<div class="filter-panel">${fields}<button>${m.apply}</button></div></details>`;
}

export const selectField = (name: string, label: string, all: string, options: Array<[string, string]>, value: string): Html =>
  html`<label class="filter-field"><span>${label}</span><select name="${name}"><option value="">${all}</option>${options.map(([v, l]) => html`<option value="${v}"${v === value ? html` selected` : ''}>${l}</option>`)}</select></label>`;

export function listBar(path: string, s: ListState, placeholder: string, fields: FilterField[], quick?: QuickFilter): Html {
  const m = M().list;
  const active = fields.filter((f) => s.values[f.name]);
  const inputs = fields.map((f) =>
    f.kind === 'date'
      ? html`<label class="filter-field"><span>${f.label}</span><input type="date" name="${f.name}" value="${s.values[f.name] ?? ''}"></label>`
      : selectField(f.name, f.label, m.any, f.options ?? [], s.values[f.name] ?? ''),
  );
  const first = quick?.options[0]![0];
  const tabs = quick
    ? html`<nav class="segmented" aria-label="${quick.label}">${quick.options.map(([v, label, n]) => {
        const text = html`${label}${n === undefined ? '' : html` <span class="n">${num(n)}</span>`}`;
        return v === s.values[quick.name] ? html`<strong aria-current="true">${text}</strong>` : html`<a href="${listHref(path, s, { [quick.name]: v }, quick)}">${text}</a>`;
      })}</nav>`
    : '';
  const valueLabel = (f: FilterField) => (f.kind === 'date' ? s.values[f.name]! : (f.options?.find(([v]) => v === s.values[f.name])?.[1] ?? ''));
  const chips = [
    ...(s.text ? [html`<a class="chip-x" href="${listHref(path, s, { q: '' }, quick)}" title="${m.remove}">“${s.text}”${icon('x')}</a>`] : []),
    ...active.map((f) => html`<a class="chip-x" href="${listHref(path, s, { [f.name]: '' }, quick)}" title="${m.remove}">${f.label}: ${valueLabel(f)}${icon('x')}</a>`),
  ];
  return html`<div class="list-bar">${tabs}<form class="filters" method="get" action="${path}" role="search">
<label class="field">${icon('search')}<input type="search" name="q" value="${s.text}" placeholder="${placeholder}" aria-label="${placeholder}" maxlength="200"></label>
${quick && s.values[quick.name] !== first ? html`<input type="hidden" name="${quick.name}" value="${s.values[quick.name] ?? ''}">` : ''}${s.size !== PAGE_SIZES[0] ? html`<input type="hidden" name="size" value="${s.size}">` : ''}
${inputs.length ? filterPanel(inputs, active.length) : ''}</form></div>
${chips.length ? html`<p class="chips">${chips}${chips.length > 1 ? html`<a class="clear" href="${path}">${m.clearAll}</a>` : ''}</p>` : ''}`;
}

/** Which rows are shown, how many per page, and the other pages; nothing when everything fits. */
export function pager(path: string, s: ListState, r: Paged<unknown>, quick?: QuickFilter): Html | '' {
  const m = M().list;
  if (r.total === 0) return '';
  const from = (r.page - 1) * r.limit + 1;
  const to = Math.min(r.total, r.page * r.limit);
  const go = (page: number) => listHref(path, s, { page: String(page) }, quick);
  const near = [...new Set([1, r.page - 1, r.page, r.page + 1, r.pages])].filter((n) => n >= 1 && n <= r.pages).sort((a, b) => a - b);
  const numbers: Html[] = [];
  near.forEach((n, i) => {
    if (i > 0 && n - near[i - 1]! > 1) numbers.push(html`<span class="gap" aria-hidden="true">…</span>`);
    numbers.push(n === r.page ? html`<strong aria-current="page">${num(n)}</strong>` : html`<a href="${go(n)}">${num(n)}</a>`);
  });
  const arrow = (n: number, label: string, glyph: 'chevron-left' | 'chevron-right') =>
    n < 1 || n > r.pages ? html`<span class="off" aria-hidden="true">${icon(glyph)}</span>` : html`<a href="${go(n)}" aria-label="${label}" title="${label}">${icon(glyph)}</a>`;
  return html`<nav class="pager" aria-label="${m.pages}"><span class="pager-info">${r.pages > 1 ? m.range(num(from), num(to), num(r.total)) : m.count(num(r.total))}</span>
${r.total > PAGE_SIZES[0] ? html`<span class="sizes"><span>${m.perPage}</span>${PAGE_SIZES.map((n) => (n === r.limit ? html`<strong aria-current="true">${n}</strong>` : html`<a href="${listHref(path, s, { size: String(n) }, quick)}">${n}</a>`))}</span>` : ''}
${r.pages > 1 ? html`<span class="page-numbers">${arrow(r.page - 1, m.previous, 'chevron-left')}${numbers}${arrow(r.page + 1, m.next, 'chevron-right')}</span>` : ''}</nav>`;
}

/** What an empty list says: nothing matched the filter, or there is nothing yet. */
export function emptyList(path: string, filtered: boolean, none: Html | string): Html {
  const m = M().list;
  return filtered ? html`<div class="empty">${m.noMatch} <a href="${path}">${m.clearAll}</a></div>` : html`<p class="empty">${none}</p>`;
}

/** Statuses as select options in the interface language. */
export const statusOptions = (statuses: readonly string[]): Array<[string, string]> => statuses.map((x) => [x, statusLabel(x)]);

import { statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { ICON_FILES, listRegisteredProjects, registryPath, titlesPath } from '@projectbrain/core';

/**
 * Live pages. The server watches the project databases and says "something changed" over one
 * server-sent event stream; a small script on the page then fetches the same page again and
 * puts only what differs into it, so scroll positions, selections and open panels stay.
 *
 * The script is the only one in the dashboard. A page carries it only while the person has Live
 * on and the page holds no form that decides something, under a nonce of its own response; all
 * other pages allow no script at all.
 */

/** How often the databases are looked at while a live page is open. Only file sizes and times are read. */
const LOOK_MS = 700;
/** Times such as "3 minutes ago" and "Working now" go on without a change in any database. */
const CLOCK_MS = 30_000;
/** Pages that listen at once; browsers keep at most six connections per dashboard, so this is plenty. */
const MAX_LISTENERS = 64;

export interface LiveChanges {
  /** Keeps the response open and tells it about every change. False when there are too many already. */
  listen(req: IncomingMessage, res: ServerResponse, headers: Record<string, string>): boolean;
}

const stamp = (file: string): string => {
  const s = statSync(file, { throwIfNoEntry: false });
  // SQLite makes an empty write-ahead file when somebody only reads, which is no change.
  return s === undefined || s.size === 0 ? '-' : `${s.size}:${s.mtimeMs}`;
};

export function liveChanges(home: string): LiveChanges {
  const open = new Set<ServerResponse>();
  let timer: NodeJS.Timeout | undefined;
  let last = '';
  let clock = 0;

  const state = (): string => {
    try {
      const files = listRegisteredProjects(home).flatMap((p) => ['.projectbrain/brain.db', '.projectbrain/brain.db-wal', ...ICON_FILES.map((i) => i.path)].map((f) => join(p.root, f)));
      return [registryPath(home), titlesPath(home), ...files].map(stamp).join('|');
    } catch {
      return last; // a file that is being replaced right now; the next look sees it
    }
  };
  const tell = (event: string) => {
    for (const res of open) res.write(`event: ${event}\ndata: 1\n\n`);
  };
  const look = () => {
    const now = state();
    if (now !== last) {
      last = now;
      clock = Date.now();
      tell('change');
    } else if (Date.now() - clock >= CLOCK_MS) {
      clock = Date.now();
      tell('clock');
    }
  };

  return {
    listen(req, res, headers) {
      if (open.size >= MAX_LISTENERS) return false;
      res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write('retry: 2000\n\n');
      if (open.size === 0) {
        last = state();
        clock = Date.now();
        timer = setInterval(look, LOOK_MS);
        timer.unref();
      }
      open.add(res);
      const gone = () => {
        if (open.delete(res) && open.size === 0) clearInterval(timer);
      };
      res.on('close', gone);
      res.on('error', gone);
      return true;
    },
  };
}

/** Served as /live.js. Plain JavaScript for the browser, so it is text here and not compiled. */
export const LIVE_SCRIPT = `'use strict';
(() => {
  const root = document.documentElement;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  root.dataset.live = 'on';

  /* ---- What belongs to what: a card or row is the same one by its key, wherever it moves ---- */
  const ROWS = new Set(['LI', 'TR', 'ARTICLE']);
  const keyOf = (n) => {
    if (n.nodeType !== 1) return n.nodeName;
    if (n.dataset && n.dataset.key) return 'key ' + n.dataset.key;
    const link = n.nodeName === 'A' ? n : ROWS.has(n.nodeName) ? n.querySelector('a[href]') : null;
    if (link) return n.nodeName + ' ' + link.getAttribute('href');
    return n.nodeName + ' ' + (n.id || (n.getAttribute('class') || '').split(' ')[0]);
  };
  const named = (parent) => {
    const seen = new Map();
    return [...parent.childNodes].map((n) => {
      const k = keyOf(n);
      const i = seen.get(k) || 0;
      seen.set(k, i + 1);
      return [k + ' ' + i, n];
    });
  };

  const attributes = (a, b) => {
    for (const { name } of [...a.attributes]) if (!b.hasAttribute(name) && name !== 'open') a.removeAttribute(name);
    for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value && name !== 'open') a.setAttribute(name, value);
  };

  /** Makes a look like b and touches nothing that is the same already. */
  const update = (a, b) => {
    if (a.isEqualNode(b)) return;
    if (a.nodeType !== 1) { a.nodeValue = b.nodeValue; return; }
    // Never under the person's hands: a form they are typing in or a menu they are using.
    if (a.nodeName === 'FORM' && a.contains(document.activeElement)) return;
    attributes(a, b);
    const mine = new Map(named(a));
    const pairs = named(b).map(([k, n]) => {
      const old = mine.get(k);
      mine.delete(k);
      return [old, n];
    });
    for (const n of mine.values()) n.remove();
    let at = a.firstChild;
    for (const [old, n] of pairs) {
      if (old === undefined) a.insertBefore(document.importNode(n, true), at);
      else {
        if (old === at) at = at.nextSibling;
        else a.insertBefore(old, at);
        update(old, n);
      }
    }
  };

  /* ---- What the person is reading stays where it is ---- */
  const LANDMARKS = '[data-key], tr, li, h2, h3, p, section, .card';
  const holdStill = () => {
    const page = document.scrollingElement;
    const boxes = [...document.querySelectorAll('.app *')].filter((e) => e.scrollTop > 0);
    if (page.scrollTop > 0) boxes.push(page);
    // Inner boxes first: they decide how high the page is.
    const held = boxes.reverse().map((box) => {
      const top = box === page ? 0 : box.getBoundingClientRect().top;
      const marks = [];
      for (const e of box.querySelectorAll(LANDMARKS)) {
        const r = e.getBoundingClientRect();
        if (r.height > 0 && r.bottom > top + 8) marks.push([e, r.top - top]);
        if (marks.length === 12) break;
      }
      return [box, marks];
    });
    return () => {
      for (const [box, marks] of held) {
        const mark = marks.find(([e]) => box.isConnected && box.contains(e));
        if (!mark) continue;
        const top = box === page ? 0 : box.getBoundingClientRect().top;
        const moved = mark[0].getBoundingClientRect().top - top - mark[1];
        if (Math.abs(moved) >= 1) box.scrollTop += moved;
      }
    };
  };

  /* ---- A new card gathers from dust, then its text appears ---- */
  const cards = () => new Map([...document.querySelectorAll('.task[data-key]')].map((e) => [e.dataset.key, e]));
  const inView = (e) => {
    const r = e.getBoundingClientRect();
    const box = e.parentElement.getBoundingClientRect();
    return r.height > 0 && r.bottom > Math.max(0, box.top) && r.top < Math.min(innerHeight, box.bottom) && r.right > 0 && r.left < innerWidth;
  };
  const DUST_MS = 1150;
  const swarms = [];
  let sky = null;

  const draw = (now) => {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    if (sky.width !== Math.round(innerWidth * ratio) || sky.height !== Math.round(innerHeight * ratio)) {
      sky.width = Math.round(innerWidth * ratio);
      sky.height = Math.round(innerHeight * ratio);
    }
    const g = sky.getContext('2d');
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, innerWidth, innerHeight);
    for (let i = swarms.length - 1; i >= 0; i--) {
      const s = swarms[i];
      const age = now - s.start;
      if (age > DUST_MS || !s.card.isConnected) { swarms.splice(i, 1); continue; }
      if (!inView(s.card)) continue;
      const r = s.card.getBoundingClientRect();
      for (const p of s.dust) {
        const t = Math.min(1, Math.max(0, (age - p.wait) / p.time));
        if (t === 0 && age > 0 && p.wait > age) continue;
        const e = 1 - Math.pow(1 - t, 3);
        const swing = Math.sin(t * Math.PI) * p.swing;
        const x = p.x + (r.left + p.tx * r.width - p.x) * e + swing;
        const y = p.y + (r.top + p.ty * r.height - p.y) * e - swing * 0.6;
        g.globalAlpha = Math.min(1, t * 5) * (age > DUST_MS * 0.62 ? Math.max(0, 1 - (age - DUST_MS * 0.62) / (DUST_MS * 0.38)) : 1);
        g.fillStyle = p.color;
        g.beginPath();
        g.arc(x, y, p.size, 0, 7);
        g.fill();
      }
    }
    if (swarms.length > 0) requestAnimationFrame(draw);
    else { sky.remove(); sky = null; }
  };

  const gather = (card, from) => {
    const r = card.getBoundingClientRect();
    const css = getComputedStyle(card);
    const colors = ['--hue', '--hue', '--c1', '--signal'].map((v) => css.getPropertyValue(v).trim()).filter(Boolean);
    const count = Math.round(Math.min(340, Math.max(140, (r.width * r.height) / 130)));
    const dust = Array.from({ length: count }, (_, i) => {
      // Two of five draw the edge of the card, the others its body.
      let tx = Math.random();
      let ty = Math.random();
      if (i % 5 < 2) { if (Math.random() * (r.width + r.height) < r.width) ty = Math.random() < 0.5 ? 0 : 1; else tx = Math.random() < 0.5 ? 0 : 1; }
      const angle = Math.random() * 6.283;
      const far = 70 + Math.random() * 170;
      return {
        tx, ty,
        x: from ? from.left + Math.random() * from.width : r.left + tx * r.width + Math.cos(angle) * far,
        y: from ? from.top + Math.random() * from.height : r.top + ty * r.height + Math.sin(angle) * far,
        size: 0.8 + Math.random() * 1.5,
        swing: (Math.random() - 0.5) * 70,
        wait: Math.random() * 220,
        time: 480 + Math.random() * 300,
        color: colors[i % colors.length] || css.color,
      };
    });
    swarms.push({ card, dust, start: performance.now() });
    if (sky === null) {
      sky = document.createElement('canvas');
      sky.className = 'live-sky';
      sky.setAttribute('aria-hidden', 'true');
      document.body.append(sky);
      requestAnimationFrame(draw);
    }
    card.animate([{ opacity: 0, transform: 'scale(.965)' }, { opacity: 1, transform: 'none' }], { duration: 420, delay: 520, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'backwards' });
    [...card.children].forEach((line, i) =>
      line.animate(
        [{ opacity: 0, clipPath: 'inset(0 100% 0 0)', filter: 'blur(5px)' }, { opacity: 1, clipPath: 'inset(0 0 0 0)', filter: 'none' }],
        { duration: 460, delay: 780 + i * 95, easing: 'cubic-bezier(.3, .7, .2, 1)', fill: 'backwards' },
      ),
    );
  };

  /** Shows what arrived and lets the other cards slide to their new places. */
  const play = (before) => {
    if (calm.matches) return;
    let shown = 0;
    for (const [key, card] of cards()) {
      const old = before.get(key);
      if (!inView(card)) continue;
      if (old && old.card === card) {
        const r = card.getBoundingClientRect();
        const dy = old.rect.top - r.top;
        if (Math.abs(dy) > 1 && Math.abs(dy) < innerHeight) card.animate([{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2, .8, .2, 1)' });
      } else if (shown++ < 6) gather(card, old && old.seen ? old.rect : null);
      else card.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 400 });
    }
  };

  /* ---- Fetching the page again ---- */
  let busy = false;
  let again = false;
  const refresh = async () => {
    if (busy) { again = true; return; }
    busy = true;
    try {
      const res = await fetch(location.pathname + location.search, { cache: 'no-store', redirect: 'error' });
      if (!res.ok) return;
      const next = new DOMParser().parseFromString(await res.text(), 'text/html');
      const app = next.querySelector('.app');
      // Another version of the dashboard, or something to decide came in: that page comes whole, without this script.
      if (app === null || next.documentElement.dataset.run !== root.dataset.run || next.querySelector('a.live.held') !== null) { location.reload(); return; }
      if (next.querySelector('a.live.on') === null) { location.reload(); return; }
      for (const s of next.querySelectorAll('script')) s.remove();
      const before = new Map([...cards()].map(([k, card]) => [k, { card, rect: card.getBoundingClientRect(), seen: inView(card) }]));
      const settle = holdStill();
      update(document.querySelector('.app'), app);
      settle();
      document.title = next.title;
      play(before);
    } catch {
      /* the dashboard is not running right now; the stream says when it is back */
    } finally {
      busy = false;
      if (again) { again = false; soon(); }
    }
  };
  let waiting = 0;
  const soon = () => {
    clearTimeout(waiting);
    waiting = setTimeout(refresh, 120);
  };

  /* A hidden page listens to nothing: browsers allow only six connections to one dashboard. */
  let stream = null;
  let lost = false;
  const listen = () => {
    if (document.hidden) {
      if (stream) stream.close();
      stream = null;
      lost = true;
      return;
    }
    if (stream) return;
    stream = new EventSource('/live');
    stream.onopen = () => {
      root.dataset.live = 'on';
      if (lost) soon();
      lost = false;
    };
    stream.onerror = () => {
      root.dataset.live = 'lost';
      lost = true;
    };
    stream.addEventListener('change', soon);
    stream.addEventListener('clock', soon);
  };
  document.addEventListener('visibilitychange', listen);
  addEventListener('pagehide', () => { if (stream) stream.close(); stream = null; });
  addEventListener('pageshow', (e) => { if (e.persisted) { lost = true; listen(); } });
  listen();
})();
`;

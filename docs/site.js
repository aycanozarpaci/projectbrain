import { Brain } from './brain.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---- The brain ---- */
// What the demo project holds: the numbers of the dashboard pictures further down.
const WAITING = 6;
const canvas = $('#brain-canvas');
const brain = new Brain(canvas, { decisions: 16, rules: 11, tasks: 31, memory: 16, notes: 8, waiting: WAITING }, still);
new ResizeObserver(() => brain.resize()).observe(canvas);
brain.resize();
new IntersectionObserver(([e]) => brain.play(e.isIntersecting)).observe(canvas);

// The section that crosses the middle of the reading area turns the brain to its lobe.
const narrow = matchMedia('(max-width: 900px)');
let watch;
function follow() {
  watch?.disconnect();
  watch = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        brain.show(e.target.dataset.view);
        $('.stage').classList.toggle('away', e.target.dataset.view !== 'all');
        label();
      }
    },
    { rootMargin: narrow.matches ? '-64% 0px -35% 0px' : '-50% 0px -49% 0px' },
  );
  for (const s of $$('[data-view]')) watch.observe(s);
}

// Turn it by hand.
let from = null;
canvas.addEventListener('pointerdown', (e) => {
  from = { x: e.clientX, drag: brain.drag };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!from) return;
  brain.drag = from.drag + (e.clientX - from.x) / 180;
  if (still) brain.draw(performance.now());
});
for (const end of ['pointerup', 'pointercancel']) canvas.addEventListener(end, () => (from = null));

/* ---- One record at a time, next to its light ---- */
const RECORDS = [
  ['decisions', 'D-15', 'Search inside PostgreSQL'],
  ['tasks', 'T-23', 'Route picker on the trip page'],
  ['rules', 'R-2', 'Coordinates are always longitude, latitude'],
  ['memory', 'M-13', 'The weather service allows 60 requests a minute'],
  ['waiting', 'Q-9', 'Which tile provider may we cache offline?'],
  ['decisions', 'D-17', 'Edits offline go into a queue'],
  ['notes', 'H-5', 'Tiles are 41 MB for the test area'],
];
const pin = $('#pin');
let turn = 0;
let timer;
function label() {
  clearTimeout(timer);
  pin.classList.remove('on');
  if (brain.view !== 'all' || narrow.matches) {
    brain.pin = null;
    return;
  }
  timer = setTimeout(
    () => {
      const [lobe, ref, text] = RECORDS[turn % RECORDS.length];
      const point = brain.pick(lobe, turn);
      turn += 1;
      if (!point) return label();
      pin.hidden = false;
      pin.className = `pin k-${lobe}`;
      $('b', pin).textContent = ref;
      $('span', pin).textContent = text;
      const { width, height } = pin.getBoundingClientRect();
      const left = canvas.offsetLeft;
      brain.pin = {
        point,
        place(x, y) {
          // Beside the light, on the side with more room, and joined to it by a line.
          const right = x < brain.w * 0.5;
          const px = Math.max(brain.w * 0.1, Math.min(brain.w - width - 24, right ? x + 46 : x - 46 - width));
          const py = Math.max(90, Math.min(brain.h - height - 60, y - height - 24));
          pin.style.transform = `translate(${px + left}px, ${py}px)`;
          const g = brain.g;
          const shown = Number(getComputedStyle(pin).opacity);
          g.globalAlpha = 0.85 * shown;
          g.strokeStyle = g.fillStyle = '#f1fbf6';
          g.lineWidth = 1.25;
          g.beginPath();
          g.moveTo(x, y);
          g.lineTo(right ? px + 16 : px + width - 16, py + height);
          g.stroke();
          g.beginPath();
          g.arc(x, y, 4, 0, 7);
          g.fill();
          g.globalAlpha = 1;
        },
      };
      brain.pin.place(...brain.project(point));
      requestAnimationFrame(() => pin.classList.add('on'));
      if (still) return brain.draw(performance.now());
      timer = setTimeout(label, 4200);
    },
    turn === 0 && !still ? 3200 : 450,
  );
}
follow();
narrow.addEventListener('change', follow);

/* ---- Decide on a proposal ---- */
const ask = $('#ask');
const cards = $$('.card', ask);
const said = $('.said', ask);
const approve = $('.approve', ask);
const reject = $('.reject', ask);
const again = $('.again', ask);
let card = 0;
function deal(n) {
  card = n;
  cards.forEach((c, i) => {
    c.hidden = i !== n;
    c.classList.toggle('in', i === n);
  });
  const over = n === cards.length - 1;
  approve.hidden = reject.hidden = over;
  again.hidden = !over;
}
function decide(yes) {
  const { lobe, done, refused } = cards[card].dataset;
  if (yes) brain.approve(lobe);
  else brain.reject();
  said.textContent = yes ? done : refused;
  deal(card + 1);
  if (card === cards.length - 1) again.focus({ preventScroll: true });
}
approve.addEventListener('click', () => decide(true));
reject.addEventListener('click', () => decide(false));
again.addEventListener('click', () => {
  brain.wait(WAITING);
  said.textContent = '';
  deal(0);
  approve.focus({ preventScroll: true });
});

/* ---- Copy a command ---- */
for (const button of $$('.copy')) {
  const text = $('span', button);
  const icon = $('use', button);
  let back;
  button.addEventListener('click', async () => {
    let ok = true;
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
    } catch {
      // No access to the clipboard: select the command, so Ctrl+C takes it.
      ok = false;
      getSelection().selectAllChildren($('code', button.parentElement));
    }
    text.textContent = ok ? 'Copied' : 'Selected';
    icon.setAttribute('href', ok ? '#check' : '#copy');
    clearTimeout(back);
    back = setTimeout(() => {
      text.textContent = 'Copy';
      icon.setAttribute('href', '#copy');
    }, 2000);
  });
}

/* ---- The views of the dashboard, one at a time ---- */
const views = $('#views');
const panels = $$(':scope > section', views);
const tabs = document.createElement('div');
tabs.className = 'tabs';
tabs.setAttribute('role', 'tablist');
tabs.setAttribute('aria-label', 'Pages of the dashboard');
const buttons = panels.map((panel, i) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.id = `tab-${panel.id}`;
  b.textContent = panel.dataset.tab;
  b.setAttribute('role', 'tab');
  b.setAttribute('aria-controls', panel.id);
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', b.id);
  b.addEventListener('click', () => open(i));
  tabs.append(b);
  return b;
});
function open(n) {
  panels.forEach((p, i) => (p.hidden = i !== n));
  buttons.forEach((b, i) => {
    b.setAttribute('aria-selected', String(i === n));
    b.tabIndex = i === n ? 0 : -1;
  });
}
tabs.addEventListener('keydown', (e) => {
  const now = buttons.indexOf(document.activeElement);
  const to = { ArrowRight: now + 1, ArrowLeft: now - 1, Home: 0, End: buttons.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  const n = (to + buttons.length) % buttons.length;
  open(n);
  buttons[n].focus();
});
views.classList.add('js');
views.prepend(tabs);
open(0);

// The brain of the dashboard, drawn on a canvas so the page can turn it. The shape is the one of
// packages/web/src/brain.ts: the same outline, the same lobes, the same order in which lights go on.

export const LOBES = ['decisions', 'rules', 'tasks', 'memory', 'notes', 'waiting'];
const COLORS = {
  decisions: [124, 196, 255],
  rules: [255, 145, 124],
  tasks: [95, 227, 171],
  memory: [187, 166, 255],
  notes: [255, 159, 216],
  waiting: [251, 192, 45],
};

const SLICES = 22;
const BOTTOM = -0.78;
const TOP = 0.6;

function noise(n) {
  let h = (n + 0x9e3779b9) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x21f0aaad);
  h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

function lobeAt(y, z) {
  if (z < -0.02 && y > -0.42 - z * 0.4) return y > 0.68 ? 'decisions' : 'memory';
  if (y > 0.18 + z * 0.25) return 'decisions';
  return y > -0.5 + z * 0.35 ? 'rules' : 'tasks';
}

function along(line, step, each) {
  let rest = 0;
  for (let i = 1; i < line.length; i += 1) {
    const [x0, y0] = line[i - 1];
    const [x1, y1] = line[i];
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

function hemisphere(z, side) {
  const up = z >= 0;
  const reach = (1 - Math.abs(z / (up ? 0.63 : 0.46)) ** 2.5) ** (1 / 2.5);
  if (!(reach > 0.12)) return [];
  const gap = 0.035 + Math.max(0, -z - 0.06) * 0.5;
  const back = up ? 0.96 : 0.96 - Math.min(0.42, -z * 1.1);
  const front = up ? 0.94 : 0.94 - Math.min(0.34, -z * 0.9);
  const line = [];
  const steps = 110;
  for (let i = 0; i <= steps; i += 1) {
    const a = -Math.PI / 2 + (Math.PI * i) / steps;
    const folds = 1 + 0.036 * Math.sin(8 * a + 6 * z + side) + 0.034 * Math.sin(15 * a - 9 * z + side * 2) + 0.016 * Math.sin(27 * a + 17 * z);
    const y = Math.sin(a) * (a > 0 ? front : back) * reach * folds;
    const taper = 1 - 0.16 * Math.max(0, y) ** 1.6;
    line.push([side * (gap + Math.cos(a) * 0.72 * reach * folds * taper), y]);
  }
  return line;
}

/** Points that can shine, and the outlines they sit on. */
export function shape() {
  const points = [];
  const lines = [];
  for (let s = 0; s < SLICES; s += 1) {
    const z = BOTTOM + ((TOP - BOTTOM) * s) / (SLICES - 1);
    const trace = (line, step, lobe) => {
      const thin = line.filter((_, i) => i % 2 === 0);
      if (thin.length > 1) lines.push(thin.map(([x, y]) => ({ x, y, z, lobe: lobe(y) })));
      along(line, step, (x, y) => points.push({ x, y, z, lobe: lobe(y) }));
    };
    for (const side of [1, -1]) trace(hemisphere(z, side), 0.05, (y) => lobeAt(y, z));
    const c = 1 - ((z + 0.44) / 0.22) ** 2;
    if (c > 0.05) {
      const r = Math.sqrt(c);
      for (const side of [1, -1]) {
        const line = [];
        for (let i = 0; i <= 40; i += 1) {
          const a = -Math.PI / 2 + (Math.PI * i) / 40;
          line.push([side * Math.max(0.02, Math.cos(a) * 0.48 * r), -0.62 + Math.sin(a) * 0.27 * r]);
        }
        trace(line, 0.045, () => 'notes');
      }
    }
    if (z < -0.3) {
      const r = 0.13 - 0.05 * Math.min(1, (-z - 0.3) * 2);
      const cy = -0.22 + (z + 0.3) * 0.2;
      const ring = Array.from({ length: 25 }, (_, i) => [Math.cos((i / 24) * 2 * Math.PI) * r, cy + Math.sin((i / 24) * 2 * Math.PI) * r]);
      trace(ring, 0.05, () => 'waiting');
    }
  }
  return { points, lines };
}

/** Where to stand for each view: turn, tilt and size. `all` is the opening. */
const VIEWS = {
  all: [-0.86, 0.34, 1],
  decisions: [-0.42, 0.3, 1.04],
  rules: [-1.35, 0.5, 1.04],
  tasks: [-2.35, 0.34, 1.04],
  memory: [-1.2, 0.02, 1.08],
  notes: [-2.5, -0.04, 1.12],
  waiting: [-1.72, -0.12, 1.06],
};

const ease = (t) => 1 - (1 - t) ** 3;

export class Brain {
  /**
   * @param canvas the canvas to draw on
   * @param counts how many lights of each lobe shine in the opening
   * @param still  true for people who asked their system for less motion
   */
  constructor(canvas, counts, still) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.still = still;
    const { points, lines } = shape();
    this.points = points;
    this.lines = lines;
    points.forEach((p, i) => Object.assign(p, { on: 0, want: false, late: noise(i + 7) }));
    this.order = Object.fromEntries(
      LOBES.map((l) => [l, points.map((p, i) => ({ p, k: noise(i) })).filter((e) => e.p.lobe === l).sort((a, b) => a.k - b.k).map((e) => e.p)]),
    );
    this.used = { ...counts };
    for (const l of LOBES) for (const p of this.order[l].slice(0, counts[l])) p.want = true;
    this.level = Object.fromEntries(LOBES.map((l) => [l, 0]));
    this.view = 'all';
    this.at = [...VIEWS.all];
    this.drag = 0;
    this.flights = [];
    this.rings = [];
    this.pin = null;
    this.began = null;
    this.last = 0;
    this.running = false;
    this.halos = Object.fromEntries(LOBES.map((l) => [l, this.halo(COLORS[l])]));
    this.frame = this.frame.bind(this);
  }

  halo([r, g, b]) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d');
    const fill = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    fill.addColorStop(0, `rgba(${r}, ${g}, ${b}, .75)`);
    fill.addColorStop(0.3, `rgba(${r}, ${g}, ${b}, .24)`);
    fill.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
    x.fillStyle = fill;
    x.fillRect(0, 0, 64, 64);
    return c;
  }

  resize() {
    const box = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = box.width;
    this.h = box.height;
    this.canvas.width = Math.round(box.width * dpr);
    this.canvas.height = Math.round(box.height * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.unit = Math.min(this.w * 0.43, this.h * 0.5);
    if (!this.running) this.draw(performance.now());
  }

  show(view) {
    if (view === this.view) return;
    this.view = view;
    this.drag = 0;
    if (this.still) this.settle();
  }

  settle() {
    this.at = [...VIEWS[this.view]];
    for (const l of LOBES) this.level[l] = l === this.view ? 1 : 0;
    for (const p of this.points) p.on = p.want ? 1 : 0;
    this.draw(performance.now());
  }

  play(on) {
    if (this.still) {
      if (on) this.settle();
      return;
    }
    if (on === this.running) return;
    this.running = on;
    if (on) {
      this.last = performance.now();
      requestAnimationFrame(this.frame);
    }
  }

  frame(now) {
    if (!this.running) return;
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.began ??= now;
    const pull = 1 - Math.exp(-dt * 2.6);
    VIEWS[this.view].forEach((v, i) => (this.at[i] += (v - this.at[i]) * pull));
    for (const l of LOBES) this.level[l] += ((l === this.view ? 1 : 0) - this.level[l]) * pull;
    // A project starts dark and fills up.
    const age = (now - this.began) / 1000;
    for (const p of this.points) {
      const want = p.want && age > 0.3 + p.late * 2.6 ? 1 : 0;
      p.on += (want - p.on) * (1 - Math.exp(-dt * 6));
    }
    this.draw(now);
    requestAnimationFrame(this.frame);
  }

  /** From the brain's own space to the canvas: x, y, how near (-1..1) and how large. */
  project(p) {
    const { cy, sy, ct, st } = this.cam;
    const across = p.x * cy - p.y * sy;
    const depth = p.x * sy + p.y * cy;
    const near = depth * ct + p.z * st;
    const size = 3.4 / (3.4 - near);
    const u = this.unit * this.at[2] * size;
    return [this.w / 2 + across * u, this.h / 2 - (p.z * ct - depth * st + 0.04) * u, near, size];
  }

  draw(now) {
    const g = this.g;
    if (!this.w) return;
    const sway = this.still ? 0 : Math.sin(now / 5200) * 0.24;
    const yaw = this.at[0] + sway + this.drag;
    const tilt = this.at[1];
    this.cam = { cy: Math.cos(yaw), sy: Math.sin(yaw), ct: Math.cos(tilt), st: Math.sin(tilt) };
    g.clearRect(0, 0, this.w, this.h);
    const focus = Math.max(...LOBES.map((l) => this.level[l]));

    // Outlines, in the colour of the lobe they pass through; what is behind is fainter.
    g.lineWidth = 1;
    const paths = new Map();
    for (const line of this.lines) {
      let before = null;
      for (const p of line) {
        const q = this.project(p);
        if (before) {
          const key = `${p.lobe}|${q[2] < -0.25 ? 0 : q[2] < 0.25 ? 1 : 2}`;
          let path = paths.get(key);
          if (!path) paths.set(key, (path = new Path2D()));
          path.moveTo(before[0], before[1]);
          path.lineTo(q[0], q[1]);
        }
        before = q;
      }
    }
    for (const [key, path] of paths) {
      const [lobe, depth] = key.split('|');
      const own = this.level[lobe];
      g.strokeStyle = `rgb(${COLORS[lobe].join(' ')})`;
      g.globalAlpha = [0.15, 0.32, 0.56][depth] * (1 - 0.74 * focus * (1 - own)) * (1 + own * 0.6);
      g.stroke(path);
    }

    // Points without a record, then the lights.
    const bins = new Map();
    const lights = [];
    for (const p of this.points) {
      const q = this.project(p);
      const own = this.level[p.lobe];
      const depth = Math.max(0, Math.min(1, (q[2] + 1) / 2));
      // Away from its lobe a light is dim, unless it was approved just now.
      const bright = p.on * (p.fresh ? 1 : 1 - 0.74 * focus * (1 - own));
      const shine = Math.max(bright, own * 0.55);
      if (bright > 0.03) lights.push([p, q, bright, p.fresh ? 1 : depth]);
      const step = Math.round((0.12 + depth * 0.4 + own * depth * 0.5) * (1 - 0.45 * focus * (1 - own)) * 10);
      const key = `${shine > 0.2 && own > 0.3 ? p.lobe : 'off'}|${step}`;
      let path = bins.get(key);
      if (!path) bins.set(key, (path = new Path2D()));
      const r = (own > 0.3 ? 0.9 + own * 0.75 : 0.9) * q[3];
      path.moveTo(q[0] + r, q[1]);
      path.arc(q[0], q[1], r, 0, 7);
    }
    for (const [key, path] of bins) {
      const [lobe, step] = key.split('|');
      g.fillStyle = lobe === 'off' ? 'rgb(200 240 225)' : `rgb(${COLORS[lobe].join(' ')})`;
      g.globalAlpha = Math.min(1, (step / 10) * (lobe === 'off' ? 0.55 : 1));
      g.fill(path);
    }
    lights.sort((a, b) => a[1][2] - b[1][2]);
    for (const [p, q, on, depth] of lights) this.light(q[0], q[1], p.lobe, on * (0.35 + depth * 0.65), q[3]);

    this.fly(now);
    g.globalAlpha = 1;
    if (this.pin) this.pin.place(...this.project(this.pin.point));
  }

  light(x, y, lobe, strength, size) {
    const g = this.g;
    const r = 15 * size;
    g.globalAlpha = strength;
    g.drawImage(this.halos[lobe], x - r, y - r, r * 2, r * 2);
    g.fillStyle = `rgb(${COLORS[lobe].map((v) => Math.round(v + (255 - v) * 0.35)).join(' ')})`;
    g.beginPath();
    g.arc(x, y, 2.5 * size, 0, 7);
    g.fill();
  }

  /** Something approved: its light leaves the stem and takes its place in its lobe. */
  approve(lobe) {
    const stem = this.order.waiting.findLast((p) => p.want);
    const to = this.order[lobe][this.used[lobe]++];
    to.fresh = true;
    if (stem) stem.want = false;
    if (this.still) {
      to.want = true;
      this.settle();
      return;
    }
    this.flights.push({ from: stem ?? this.order.waiting[0], to, lobe, start: performance.now() });
  }

  reject() {
    const stem = this.order.waiting.findLast((p) => p.want);
    if (stem) stem.want = false;
    if (this.still) this.settle();
  }

  /** Back to the start: what was approved here goes out and waits on the stem again. */
  wait(n) {
    this.flights = [];
    for (const p of this.points) {
      if (!p.fresh) continue;
      p.fresh = p.want = false;
      this.used[p.lobe] -= 1;
    }
    for (const p of this.order.waiting) p.want = false;
    for (const p of this.order.waiting.slice(0, n)) p.want = true;
    if (this.still) this.settle();
  }

  fly(now) {
    const g = this.g;
    this.flights = this.flights.filter((f) => {
      const t = Math.min(1, (now - f.start) / 1300);
      const at = (k) => {
        const e = ease(k);
        const out = 1 + Math.sin(e * Math.PI) * 0.42;
        return this.project({ x: (f.from.x + (f.to.x - f.from.x) * e) * out + Math.sin(e * Math.PI) * 0.3, y: (f.from.y + (f.to.y - f.from.y) * e) * out, z: f.from.z + (f.to.z - f.from.z) * e });
      };
      for (let i = 14; i >= 0; i -= 1) {
        const k = t - i * 0.016;
        if (k <= 0) continue;
        const [x, y, , size] = at(k);
        this.light(x, y, k > 0.82 ? f.lobe : 'waiting', (1 - i / 15) ** 2, size * (1.7 - i * 0.07));
      }
      if (t < 1) return true;
      f.to.want = true;
      f.to.on = 1;
      this.rings.push({ point: f.to, lobe: f.lobe, start: now });
      return false;
    });
    this.rings = this.rings.filter((r) => {
      const t = (now - r.start) / 1100;
      if (t >= 1) return false;
      const [x, y] = this.project(r.point);
      g.globalAlpha = (1 - t) * 0.9;
      g.strokeStyle = `rgb(${COLORS[r.lobe].join(' ')})`;
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(x, y, 5 + ease(t) * 44, 0, 7);
      g.stroke();
      return true;
    });
  }

  /** A light in front that has a record, for the label in the opening. */
  pick(lobe, turn) {
    const lit = this.order[lobe].filter((p) => p.want);
    const front = lit.map((p) => [p, this.project(p)]).filter(([, q]) => q[2] > 0.05);
    const from = front.length ? front : lit.map((p) => [p, this.project(p)]);
    return from.length ? from[turn % from.length][0] : null;
  }
}

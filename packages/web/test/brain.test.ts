import { describe, expect, it } from 'vitest';
import { brainModel, brainView, LOBES, recordsPerPoint, type LobeCounts } from '../src/brain.js';

const none: LobeCounts = { decisions: 0, rules: 0, tasks: 0, memory: 0, notes: 0, waiting: 0 };
/** Shining points of a lobe in the model; each is one "h0" of its path, drawn once more as its glow. */
const shining = (markup: string, lobe: string) => [...markup.matchAll(new RegExp(`<path class="b-${lobe}" d="([^"]*)"`, 'g'))].reduce((n, m) => n + m[1]!.split('h0').length - 1, 0);

describe('the brain of a project', () => {
  it('has one shining point per record while there is room', () => {
    const counts = { ...none, decisions: 3, rules: 12, waiting: 1 };
    expect(recordsPerPoint(counts)).toBe(1);
    const model = brainModel(counts).value;
    for (const lobe of LOBES) expect(shining(model, lobe), lobe).toBe(counts[lobe]);
  });

  it('gives a point more records when a lobe is full, the same for every lobe', () => {
    const counts = { ...none, decisions: 5000, memory: 40 };
    const per = recordsPerPoint(counts);
    expect(per).toBeGreaterThan(1);
    const model = brainModel(counts).value;
    expect(shining(model, 'decisions')).toBe(Math.ceil(5000 / per));
    expect(shining(model, 'memory')).toBe(Math.ceil(40 / per));
  });

  it('is the same picture every time, without styles or scripts', () => {
    const counts = { ...none, tasks: 7 };
    expect(brainModel(counts).value).toBe(brainModel(counts).value);
    for (const markup of [brainModel(counts).value, brainView(counts).value, brainView('rules').value]) expect(markup).not.toMatch(/style=|<script|NaN|undefined/);
    expect(shining(brainView('rules').value, 'rules')).toBeGreaterThan(50);
    expect(shining(brainView('rules').value, 'tasks')).toBe(0);
  });
});

import { databaseInfo, getSummary, runDoctor, type ProjectContext } from '@projectbrain/core';
import type { DoctorCheck } from '@projectbrain/shared';
import { ring } from './charts.js';
import { html, type Html } from './html.js';
import { M } from './i18n.js';
import { icon } from './icons.js';
import { bytes, cmd, num, projectPage, time, type ProjectLink } from './shell.js';


/** The checks of `projectbrain doctor`, with the ones that need a person first. */

const TONE = { ok: 'done', warn: 'in_review', error: 'blocked' } as const;

export function healthPage(ctx: ProjectContext, p: ProjectLink): Html {
  const mm = M();
  const m = mm.health;
  const r = runDoctor(ctx, { checkSources: false });
  const info = databaseInfo(ctx);
  const s = getSummary(ctx);
  // The checks are written in English for the terminal; the page has its own words for each one.
  const words = (c: DoctorCheck) => m.checks[c.name] ?? { title: c.name, what: c.message, fix: '' };
  const problems = r.checks.filter((c) => c.level !== 'ok').sort((a, b) => Number(b.level === 'error') - Number(a.level === 'error'));
  const passed = r.checks.filter((c) => c.level === 'ok');
  const cap = 12;
  const problem = (c: DoctorCheck) => {
    const w = words(c);
    return html`<li class="trouble ${c.level}"><span class="trouble-mark ${TONE[c.level]}">${icon(c.level === 'error' ? 'ban' : 'eye')}</span><div><h3>${w.title} <span class="pill ${c.level}">${mm.status[c.level]}</span></h3><p>${w.fix || c.message}</p>${
      c.items.length ? html`<ul class="plain small">${c.items.slice(0, cap).map((i) => html`<li>${i}</li>`)}${c.items.length > cap ? html`<li class="muted">${m.moreItems(c.items.length - cap)}</li>` : ''}</ul>` : ''
    }</div></li>`;
  };
  const verdict = r.errors ? m.verdictError(r.errors) : r.warnings ? m.verdictWarn(r.warnings) : m.verdictOk;
  const fact = (label: string, value: Html | string, note: string) => html`<div class="figure"><span class="figure-label">${label}</span><strong>${value}</strong><span class="figure-note">${note}</span></div>`;
  return projectPage(
    ctx,
    p,
    'health',
    m.title,
    html`<section class="card verdict ${r.errors ? 'error' : r.warnings ? 'warn' : 'ok'}">${ring(r.checks.map((c) => ({ tone: TONE[c.level], label: `${words(c).title}: ${mm.status[c.level]}` })), `${passed.length}/${r.checks.length}`, m.passedShort)}
<div><h2>${verdict}</h2><p>${r.ok && !r.warnings ? m.verdictOkText : m.verdictText}</p><p class="small muted">${m.note(cmd(p, 'doctor'))}</p></div></section>
${problems.length ? html`<h2>${m.problems}</h2><ul class="troubles card flush">${problems.map(problem)}</ul>` : ''}
<h2>${m.passed(passed.length)}</h2><ul class="passes card flush">${passed.map((c) => html`<li><span class="check yes" aria-hidden="true">${icon('check')}</span><div><strong>${words(c).title}</strong><span>${words(c).what}</span></div></li>`)}</ul>
<h2>${m.numbers}</h2><div class="figures card">${fact(m.factEvents, num(s.journal.events), m.factEventsNote)}${fact(m.factSize, bytes(info.bytes), m.factSizeNote)}${fact(m.factCheck, time(s.lastCheckAt), m.factCheckNote)}</div>`,
    { sub: mm.about.health },
  );
}



import { getContext, pageHandoffs, SAVINGS_FILE_CAP_BYTES, savingsBreakdown, tokenSavings, TOOL_DEFINITION_TOKENS, type ProjectContext, type TokenSavings } from '@projectbrain/core';
import type { ContextSavings } from '@projectbrain/shared';
import { compact, lastDays, rankBars, timeChart } from './charts.js';
import { html, join, type Html } from './html.js';
import { M } from './i18n.js';
import { icon } from './icons.js';
import { agentAvatar, agentName, num, projectPage, taskHref, time, when, view, type ProjectLink } from './shell.js';

/** Token use: what ProjectBrain put into agent sessions, and an estimate of what it saved. */

/** What a full context costs right now, measured without writing anything (sources are not re-hashed). */
export function savingsNow(ctx: ProjectContext): ContextSavings | null {
  try {
    return getContext(ctx, {}, { checkSources: false }).savings;
  } catch {
    return null;
  }
}

/** The current context right now and the files it can stand in for. */
function nowLine(now: ContextSavings | null): Html | '' {
  if (now === null) return '';
  const m = M().savings;
  if (now.savedTokens <= 0) return html`<p class="small muted">${m.rightNowNoFiles(num(now.deliveredTokens))}</p>`;
  const shown = now.sourcePaths.slice(0, 6);
  const more = now.sourcePaths.length - shown.length;
  return html`<p class="small muted">${m.rightNow(num(now.deliveredTokens), num(now.savedTokens))} ${join(shown.map((f) => html`<code>${f}</code>`), ', ')}${more > 0 ? m.more(more) : ''}</p>`;
}

const olderNote = (t: TokenSavings): Html | '' => (t.olderExcluded > 0 ? html`<p class="small muted">${M().savings.olderExcluded(t.olderExcluded)}</p>` : '');

/** Text cut into pieces of four characters, the way the estimate counts it. */
function pieces(text: string, limit: number): string[] {
  const chars = [...text.replace(/\s+/g, ' ').trim()].slice(0, limit * 4);
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += 4) out.push(chars.slice(i, i + 4).join(''));
  return out;
}

/**
 * How tokens are measured, acted out in three scenes that play once: the agent asks, the answer
 * is counted, files are checked. The checkbox only restarts the animation (its two states run
 * the same one under two names), so no script is needed; with reduced motion everything is
 * simply there. A page that refreshes itself does not play it again each time.
 */
function explainer(ctx: ProjectContext): Html {
  const m = M().savings;
  const s = m.scenes;
  const latest = pageHandoffs(ctx, {}, { limit: 1 }).items[0]?.text;
  const chips = pieces(latest ?? s.sample, 9);
  const verdict = (file: string, why: string, counted: boolean, n: number) =>
    html`<li class="d${n} ${counted ? 'yes' : 'no'}"><span class="v-mark" aria-hidden="true">${icon(counted ? 'check' : 'x')}</span><code>${file}</code><span>${why}</span></li>`;
  return html`<section class="explainer${view.live ? ' still' : ''}" aria-labelledby="how"><input type="checkbox" id="again" class="sr"><div class="section-head"><h2 id="how">${m.howTitle}</h2><label for="again" class="again">${icon('rotate-ccw')}<span>${s.again}</span></label></div>
<ol class="scenes">
<li class="scene"><div class="stage ask-stage"><span class="say d1"><code>pb_get_context</code></span><ul class="sheet">${s.parts.map((x, i) => html`<li class="d${i + 3}">${x}</li>`)}</ul></div><h3>${s.askTitle}</h3><p>${s.askText}</p></li>
<li class="scene"><div class="stage count-stage"><p class="chips4">${chips.map((c, i) => html`<span class="piece d${i + 8}"><span class="t">${c.replace(/ /g, ' ')}</span><span class="n">${i + 1}</span></span>`)}</p><p class="sum d${chips.length + 9}">${s.sum(chips.length)}</p></div><h3>${s.countTitle}</h3><p>${s.countText}</p></li>
<li class="scene"><div class="stage"><ul class="verdicts">${verdict('package.json', s.fileYes, true, 20)}${verdict('README.md', s.fileTitle, false, 22)}${verdict('Dockerfile', s.fileName, false, 24)}</ul></div><h3>${s.fileTitleHead}</h3><p>${s.fileText}</p></li>
</ol></section>`;
}

export function savingsPage(ctx: ProjectContext, p: ProjectLink): Html {
  const mm = M();
  const m = mm.savings;
  const t = tokenSavings(ctx, { recent: 15 });
  const now = savingsNow(ctx);
  const b = savingsBreakdown(ctx, 30);
  const byDay = new Map(b.days.map((d) => [d.day, d]));
  const name = (actor: string) => (actor.startsWith('agent:') ? html`<span class="by">${agentAvatar(actor, 'xs')}<span>${agentName(actor)}</span></span>` : html`<span class="by"><span>${m.briefRow}</span></span>`);
  const rows = t.recent.map(
    (r) => html`<tr><td class="nowrap">${time(r.createdAt)}</td><td>${r.kind === 'brief' ? m.briefRow : agentName(r.actor)}</td><td>${r.task ? html`<a href="${taskHref(p, r.task)}">${r.task}</a>` : '-'}</td><td class="num">${num(r.deliveredTokens)}</td><td class="num">${num(r.savedTokens)}</td><td class="num opt">${num(r.sourceFiles)}</td></tr>`,
  );
  const perContext = t.contexts > 0 ? Math.round(t.contextTokens / t.contexts) : 0;
  const figure = (value: string, label: string, note: string) => html`<div class="figure"><span class="figure-label">${label}</span><strong>${value}</strong><span class="figure-note">${note}</span></div>`;
  return projectPage(
    ctx,
    p,
    'savings',
    m.title,
    html`${t.deliveredTokens === 0
      ? html`<div class="card"><p>${m.notMeasured}</p>${nowLine(now)}</div>`
      : html`<div class="figures card">${figure(`~${compact(t.deliveredTokens)}`, m.givenLabel, m.givenNote(t.contexts, t.briefs, t.answerTokens > 0 ? num(t.answerTokens) : null))}${figure(perContext > 0 ? `~${compact(perContext)}` : '-', m.averageLabel, m.averageNote)}${figure(t.savedTokens > 0 ? `~${compact(t.savedTokens)}` : '0', m.savedLabel, t.savedTokens > 0 ? m.savedNote : m.savedNone)}</div>
<div class="duo"><div class="card chart-card">${timeChart(
          lastDays(30).map((day) => ({ day, values: [(byDay.get(day)?.contextTokens ?? 0) + (byDay.get(day)?.answerTokens ?? 0), byDay.get(day)?.briefTokens ?? 0] })),
          { title: m.chart, series: [m.seriesContext, m.seriesBrief], unit: 'token' },
        )}</div>
<div class="card chart-card"><h3>${m.byAgent}</h3>${b.agents.length ? rankBars(b.agents.map((a) => ({ label: name(a.actor), value: a.deliveredTokens, note: a.deliveries > 0 ? m.times(a.deliveries) : '' }))) : html`<p class="muted">${m.noneYet}</p>`}</div></div>`}
${explainer(ctx)}
${t.deliveredTokens === 0 ? '' : html`<p class="small muted">${m.measured(when(t.lastAt!), when(t.since!))}</p>${nowLine(now)}`}
<details class="card prose more-text"><summary>${m.detailsTitle}</summary>
<p>${m.howCost(num(TOOL_DEFINITION_TOKENS))}</p>
<p>${m.howSaved(num(SAVINGS_FILE_CAP_BYTES / 1024))}</p>
<p>${m.howNotCounted}</p>
<p class="muted">${m.howEstimate}</p>${olderNote(t)}
</details>
<h2>${m.latestTitle}</h2>
${rows.length ? html`<div class="scroll"><table><thead><tr><th>${m.when}</th><th>${m.agent}</th><th>${m.task}</th><th class="num">${m.givenCol}</th><th class="num">${m.savedCol}</th><th class="num opt">${m.files}</th></tr></thead><tbody>${rows}</tbody></table></div>` : html`<p class="empty">${m.noneYet}</p>`}`,
    { sub: mm.about.savings },
  );
}

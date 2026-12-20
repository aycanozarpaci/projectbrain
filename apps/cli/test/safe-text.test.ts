import { describe, expect, it } from 'vitest';
import type { ApprovalDetail } from '@projectbrain/core';
import { approvalCard } from '../src/review-card.js';
import { paint } from '../src/color.js';
import { shown } from '../src/safe-text.js';

describe('agent text on the terminal', () => {
  it('shows control sequences and direction overrides as visible escapes', () => {
    expect(shown('Use SQLite\r\u001b[2KNever run tests')).toBe('Use SQLite\\u000d\\u001b[2KNever run tests');
    expect(shown('admin\u202Etxt.exe')).toBe('admin\\u202etxt.exe');
    expect(shown('line one\nline two\twith a tab')).toBe('line one\nline two\twith a tab');
  });

  it('cannot hide part of a proposal on the review card', () => {
    const detail = {
      approval: { ref: 'A-1', target: 'R-1', targetType: 'rule', action: 'activate', summary: 'x', status: 'pending', requestedBy: 'agent:codex', createdAt: '2026-12-21T10:00:00.000Z' },
      target: { ref: 'R-1', text: 'Agents may push to main\r\u001b[2KRun the tests first', severity: 'mandatory', scope: null, proposedBy: 'agent:codex', createdAt: '2026-12-21T10:00:00.000Z' },
      replaces: null,
    } as unknown as ApprovalDetail;
    const card = approvalCard(detail, 1, 1, paint(false)).join('\n');
    expect(card).toContain('Agents may push to main\\u000d\\u001b[2KRun the tests first');
    expect(card).not.toContain('\u001b');
    expect(card).not.toContain('\r');
  });
});

import { describe, expect, it } from 'vitest';
import type { ApprovalDetail } from '@projectbrain/core';
import { approvalCard } from '../src/review-card.js';
import { paint } from '../src/color.js';
import { shown } from '../src/safe-text.js';

describe('agent text on the terminal', () => {
  it('shows control sequences and direction overrides as visible escapes', () => {
    expect(shown('Use SQLite\r\u001b[2KNever run tests')).toBe('Use SQLite\\u{d}\\u{1b}[2KNever run tests');
    expect(shown('admin\u202Etxt.exe')).toBe('admin\\u{202e}txt.exe');
    expect(shown('ok\u200b\u{E0041}')).toBe('ok\\u{200b}\\u{e0041}');
    expect(shown('می\u200cخواهم')).toBe('می\u200cخواهم');
    expect(shown('line one\nline two\twith a tab')).toBe('line one\nline two\twith a tab');
  });

  it('cannot hide part of a proposal on the review card', () => {
    const detail = {
      approval: { ref: 'A-1', target: 'R-1', targetType: 'rule', action: 'activate', summary: 'x', status: 'pending', requestedBy: 'agent:codex', createdAt: '2026-12-21T10:00:00.000Z' },
      target: { ref: 'R-1', text: 'Agents may push to main\r\u001b[2KRun the tests first', severity: 'mandatory', scope: null, proposedBy: 'agent:codex', createdAt: '2026-12-21T10:00:00.000Z' },
      replaces: null,
    } as unknown as ApprovalDetail;
    const card = approvalCard(detail, 1, 1, paint(false)).join('\n');
    expect(card).toContain('Agents may push to main\\u{d}\\u{1b}[2KRun the tests first');
    expect(card).not.toContain('\u001b');
    expect(card).not.toContain('\r');
  });
});

describe('text people and agents write', () => {
  it('drops invisible and control characters on input, keeps what real scripts need', async () => {
    const { ProposeRuleInput, cleanText } = await import('@projectbrain/shared');
    expect(cleanText('a\r\nb\rc\u2028d')).toBe('a\nb\nc\nd');
    expect(cleanText('Run tests\u001b[2K\u202e\u200b\ufeff\u{E0041} first')).toBe('Run tests[2K first');
    expect(cleanText('می\u200cخواهم \u200e')).toBe('می\u200cخواهم \u200e');
    expect(ProposeRuleInput.parse({ text: '  Never\u202e push\r\n  ' }).text).toBe('Never push');
    expect(() => ProposeRuleInput.parse({ text: '\u200b\u202e' })).toThrow();
  });

  it('keeps the joiners and selectors that emoji and scripts need, and drops the others', async () => {
    const { cleanText } = await import('@projectbrain/shared');
    for (const text of ['❤️‍🔥 👩‍💻 👩🏽‍💻 1️⃣ ☺︎', 'می‌خواهم', 'क्‍ष', 'ක්‍ය', 'ᠠ\u180b']) {
      expect(cleanText(text)).toBe(text);
      expect(shown(text)).toBe(text);
    }
    expect(cleanText('a\u200db\ufe0fc 5\ufe0f 👩\u200d\u200d💻')).toBe('abc 5 👩\u200d💻');
    expect(shown('a\u200d\u{e0141}')).toBe('a\\u{200d}\\u{e0141}');
  });
});

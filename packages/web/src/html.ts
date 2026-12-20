/**
 * A tiny HTML builder that escapes every interpolated value unless it is already `Html`. All
 * text in the dashboard comes from the database, which agents can write to, so nothing is
 * ever inserted unescaped.
 */

export class Html {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value;
  }
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

function render(value: unknown): string {
  if (value instanceof Html) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  if (value === null || value === undefined || value === false) return '';
  return escapeHtml(String(value));
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  let out = strings[0] ?? '';
  values.forEach((v, i) => {
    out += render(v) + (strings[i + 1] ?? '');
  });
  return new Html(out);
}

/** Joins fragments without escaping them again. */
export const join = (parts: Html[], sep = ''): Html => new Html(parts.map((p) => p.value).join(sep));

/** Inline marks inside already escaped text: **bold** and `code`. */
function inline(escaped: string): string {
  return escaped.replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
}

/**
 * A small, safe subset of Markdown for notes imported from plan files: headings, bullet and
 * numbered lists, paragraphs, **bold** and `code`. The text is escaped first, so nothing in it
 * can become markup other than these few tags.
 */
export function notes(text: string): Html {
  const out: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) out.push(`<p>${inline(escapeHtml(para.join(' ')))}</p>`);
    para = [];
  };
  const closeList = () => {
    if (list) out.push(`</li></${list}>`);
    list = null;
  };
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const bullet = /^\s{0,3}[-*]\s+(.*)$/.exec(line);
    const numbered = /^\s{0,3}\d+[.)]\s+(.*)$/.exec(line);
    if (heading) {
      flushPara();
      closeList();
      out.push(`<h4>${inline(escapeHtml(heading[1]!))}</h4>`);
    } else if (bullet || numbered) {
      flushPara();
      const kind = bullet ? 'ul' : 'ol';
      if (list !== kind) {
        closeList();
        out.push(`<${kind}><li>`);
        list = kind;
      } else out.push('</li><li>');
      out.push(inline(escapeHtml((bullet ?? numbered)![1]!)));
    } else if (line.trim() === '') {
      flushPara();
      closeList();
    } else if (list && /^\s{2,}\S/.test(raw)) {
      out.push(` ${inline(escapeHtml(line.trim()))}`);
    } else {
      closeList();
      para.push(line.trim());
    }
  }
  flushPara();
  closeList();
  return new Html(`<div class="notes">${out.join('')}</div>`);
}

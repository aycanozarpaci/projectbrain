import { describe, expect, it } from 'vitest';
import { notes } from '../src/html.js';

describe('imported notes', () => {
  it('renders headings, lists, bold and code, and escapes everything else', () => {
    const out = notes('## Sonuç (17.12.2026)\n- **Gece işi** `server/risk.ts`\n  devamı\n- ikinci\n\n1. bir\n2. iki\n\nDüz <script>alert(1)</script> metin').value;
    expect(out).toBe(
      '<div class="notes"><h4>Sonuç (17.12.2026)</h4><ul><li><strong>Gece işi</strong> <code>server/risk.ts</code> devamı</li><li>ikinci</li></ul>' +
        '<ol><li>bir</li><li>iki</li></ol><p>Düz &lt;script&gt;alert(1)&lt;/script&gt; metin</p></div>',
    );
  });

  it('cannot be tricked into markup through the marks', () => {
    const out = notes('**<img src=x onerror=alert(1)>** `<b>`').value;
    expect(out).not.toMatch(/<img|<b>/);
    expect(out).toContain('<strong>&lt;img src=x onerror=alert(1)&gt;</strong> <code>&lt;b&gt;</code>');
  });
});

/**
 * English text built from a template with {placeholders}. Core writes its errors and check
 * messages with it. The text stays English for agents, MCP and --json; the terminal matches it
 * back to its template to show it in the person's language (apps/cli/src/i18n.ts), and a test
 * checks that every template has a translation. The template must be a string literal.
 */
export function msg(template: string, params: Readonly<Record<string, string | number>> = {}): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in params ? String(params[key]) : whole));
}

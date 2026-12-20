/**
 * Escapes arbitrary text for safe embedding inside a GFM Markdown table cell:
 * 1. Normalizes CR/LF line breaks into spaces so multi-line text never splits the row.
 * 2. Applies optional length truncation BEFORE escaping so an escape sequence is never cut in half.
 * 3. Escapes both backslashes (`\`) and pipe delimiters (`|`) in a single pass.
 */
export function escapeMarkdownTableCell(value: string, maxLen?: number): string {
  const singleLine = String(value ?? '').replace(/\r?\n+/g, ' ');
  const bounded = typeof maxLen === 'number' ? singleLine.slice(0, maxLen) : singleLine;
  return bounded.replace(/[\\|]/g, '\\$&');
}

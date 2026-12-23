import { downloadFile } from "./download";

// Export CSV côté navigateur (séparateur « ; » et BOM UTF-8 pour Excel en français).

function escapeCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows].map((row) => row.map(escapeCell).join(";")).join("\r\n");
}

export function downloadCsv(filename: string, headers: string[], rows: unknown[][]) {
  downloadFile(filename, ["\ufeff", toCsv(headers, rows)], "text/csv;charset=utf-8");
}

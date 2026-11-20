// ============================================
// CSV (RFC 4180), safe to open in Excel
// ============================================

type Cell = string | number | boolean | Date | null | undefined | Record<string, unknown> | unknown[];

// A cell starting with = + - @ (or a tab/CR) is run as a formula by Excel and Sheets. Values here can come
// from an EHR (test names) or from staff (names), so neutralise them with a leading apostrophe.
const FORMULA_START = /^[=+\-@\t\r]/;

const cellText = (value: Cell): string => {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return JSON.stringify(value);
  const text = String(value);
  return typeof value === 'string' && FORMULA_START.test(text) ? `'${text}` : text;
};

const quote = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

// The BOM makes Excel read the file as UTF-8 (otherwise accented names come out garbled)
export const toCsv = (headers: string[], rows: Cell[][]): string =>
  '﻿' + [headers, ...rows].map((row) => row.map((cell) => quote(cellText(cell))).join(',')).join('\r\n') + '\r\n';

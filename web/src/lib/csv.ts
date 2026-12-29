import { saveBlob } from './api';
/** Saves rows as a spreadsheet file, in the browser. A name that starts like a formula is made harmless. */
export function saveCsv(name: string, rows: (string | null | undefined)[][]) {
  const cell = (v?: string | null) => {
    const s = v ?? '';
    return `"${(/^[=+\-@\t\r]/.test(s) && !/^-?[\d.]+$/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  saveBlob(new Blob(['\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }), name);
}

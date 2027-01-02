import { parseCsv } from "./tradebook";

/**
 * No `accept` filter on the upload pickers: iPhone greys out Console downloads whose file
 * type it doesn't recognise, even with .csv/.xlsx listed. Any file can be picked and
 * readSheetFile says plainly if it isn't a CSV or XLSX tradebook.
 */
export const SHEET_ACCEPT = undefined;

const pad = (n: number) => String(n).padStart(2, "0");

/** Excel stores wall-clock times with no zone; keep them as written (IST on Console files). */
function cellText(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) {
    return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}T${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}:${pad(v.getUTCSeconds())}`;
  }
  return String(v);
}

/** Read a CSV or XLSX upload into rows of text cells. */
export async function readSheetFile(file: File): Promise<string[][]> {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const isZip = head[0] === 0x50 && head[1] === 0x4b; // "PK": .xlsx is a zip
  if (isZip || /\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import("read-excel-file/browser");
    const data = await readSheet(file);
    return data.map((row) => row.map(cellText));
  }
  if (/\.xls$/i.test(file.name)) throw new Error(`${file.name} is an old .xls file. Download CSV or XLSX from Console instead.`);
  const text = await file.text();
  if (/[\u0000-\u0008]/.test(text.slice(0, 2000))) throw new Error(`${file.name} isn't a CSV or XLSX file`);
  return parseCsv(text.replace(/^\uFEFF/, ""));
}

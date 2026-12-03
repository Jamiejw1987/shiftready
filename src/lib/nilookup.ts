import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import ExcelJS from 'exceljs';
import { decrypt } from './crypto';
import { loadTemps, score, tokens } from './timesheets';

/**
 * Payroll: paste a list of first and last names (one person per line, straight from Excel is fine)
 * and get the same list back, in the same order, with each person's NI number beside them.
 */

export type NiOption = { id: string; name: string; ni: string };
export type NiRow = {
  line: string;            // what was pasted
  first: string;           // as pasted, tidied
  last: string;
  status: 'matched' | 'check' | 'none';
  match?: NiOption;        // when exactly one temp fits
  options: NiOption[];     // when it needs a pick (same name twice, or spelt differently)
  reason?: string;
};

const tidy = (s: string) => (s === s.toUpperCase() || s === s.toLowerCase())
  ? s.toLowerCase().replace(/(^|[\s'-])([a-z])/g, (_, a, b) => a + b.toUpperCase())
  : s;

/** "John<TAB>Smith", "John Smith", "Smith, John" all work. */
function splitName(line: string): { first: string; last: string } {
  const cells = line.split(/\t+/).map((c) => c.trim()).filter(Boolean);
  if (cells.length >= 2) return { first: tidy(cells[0]), last: tidy(cells.slice(1).join(' ')) };
  const comma = line.match(/^\s*([^,]+),\s*(.+)$/);
  if (comma) return { first: tidy(comma[2].trim()), last: tidy(comma[1].trim()) };
  const parts = line.trim().split(/\s+/);
  return { first: tidy(parts[0] ?? ''), last: tidy(parts.slice(1).join(' ')) };
}

/** A header row copied from Excel, e.g. "First Name<TAB>Last Name". */
const HEADER_WORDS = new Set(['first', 'last', 'surname', 'forename', 'forenames', 'full', 'candidate', 'worker', 'name', 'names', 'given', 'family']);
const isHeader = (line: string) => {
  const w = line.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  return w.length > 0 && w.some((x) => x.startsWith('name') || x === 'surname' || x === 'forename') && w.every((x) => HEADER_WORDS.has(x));
};

export async function lookupNi(db: SupabaseClient, text: string): Promise<NiRow[]> {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 500);
  if (!lines.length) return [];

  const temps = await loadTemps(db);

  // Decide who each line could be first, then only decrypt NI numbers for those people.
  const pre = lines.filter((l) => !isHeader(l)).map((line) => {
    const { first, last } = splitName(line);
    const f = tokens(`${first} ${last}`);
    const exact = f.length ? temps.filter((t) => score(f, t) === 'exact') : [];
    const close = exact.length || !f.length ? [] : temps.filter((t) => score(f, t) === 'close');
    return { line, first, last, exact, close };
  });

  const ids = [...new Set(pre.flatMap((p) => [...p.exact, ...p.close].slice(0, 8).map((t) => t.id)))];
  const niById = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await db.from('temp_profiles').select('temp_id,ni_enc').in('temp_id', ids.slice(i, i + 200));
    for (const r of data ?? []) {
      try { const ni = decrypt<string>(r.ni_enc); if (ni) niById.set(r.temp_id, ni.replace(/\s+/g, '').toUpperCase()); } catch { /* unreadable: treat as missing */ }
    }
  }
  const opt = (t: { id: string; name: string }): NiOption => ({ id: t.id, name: t.name, ni: niById.get(t.id) ?? '' });

  return pre.map(({ line, first, last, exact, close }) => {
    const base = { line, first, last, options: [] as NiOption[] };
    if (!last) return { ...base, status: 'none', reason: 'Add their surname too' };
    if (exact.length === 1) {
      const m = opt(exact[0]);
      return { ...base, status: 'matched', match: m, reason: m.ni ? undefined : 'No NI number in ShiftReady yet' };
    }
    if (exact.length > 1) return { ...base, status: 'check', options: exact.slice(0, 8).map(opt), reason: `${exact.length} temps share this name. Pick the right one` };
    if (close.length) return { ...base, status: 'check', options: close.slice(0, 8).map(opt), reason: 'Spelt differently in ShiftReady. Check it’s the same person' };
    return { ...base, status: 'none', reason: 'Not found in ShiftReady' };
  });
}

/** The list in the order pasted: First name, Surname, NI number. choices = temp id picked for rows that needed checking. */
export async function niWorkbook(rows: NiRow[], choices: Record<number, string>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('NI numbers');
  ws.columns = [
    { header: 'First name', key: 'first', width: 18 },
    { header: 'Surname', key: 'last', width: 22 },
    { header: 'NI number', key: 'ni', width: 14 },
    { header: 'Note', key: 'note', width: 40 },
  ];
  ws.columns.forEach((c) => { c.numFmt = '@'; });
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  rows.forEach((r, i) => {
    const pick = r.status === 'matched' ? r.match : r.options.find((o) => o.id === choices[i]);
    ws.addRow({
      first: r.first, last: r.last, ni: pick?.ni ?? '',
      note: pick ? (pick.ni ? '' : 'No NI number in ShiftReady yet') : (r.status === 'check' ? 'Not checked: pick who it is' : r.reason ?? ''),
    });
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

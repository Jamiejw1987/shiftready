import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { londonToDate } from './when';
import { sendEmail, clientStream, esc } from './email';
import { siteDays, type Supervisor } from './siteAuth';
import { sameClient } from './siteData';

/**
 * Digital sign-in sheets: the client's "Agency Staff (Pre-Alerted) - Booking In/Out Sheet", filled from ShiftReady.
 * - Pre-alert: due 2 hours before the shift starts. The office checks the names (adding anyone missing) and sends it.
 * - On site, workers sign in and out on the supervisor's tablet (/site/signin).
 * - Completed: once everyone has signed out, the office checks the sheet and sends it, choosing who it goes to.
 * Nothing is ever sent automatically. Per site (on its pool): the client's usual emails and the site name printed on the sheet.
 */

export const AGENCY = 'Staff Selection UK';
export const TRAVEL = ['Walk', 'Cycle', 'Car', 'Passenger', 'Taxi', 'Other'] as const;
export const DEFAULT_AREA = 'TO BE DEPLOYED ON SITE';
export const PRE_ALERT_MINS = 120; // pre-alert is due 2 hours before start (the office checks and sends it)

type Shift = { id: string; client: string; client_id: string | null; site: string; site_postcode: string; shift_date: string; start_time: string; end_time: string; status: string };
export type SitePool = { id: string; signin_emails: string | null; signin_name: string | null; site: string; client: string };

export type SheetRow = {
  /** tempId for booked people, "w:<entry id>" for someone the supervisor added on site by name. */
  key: string; tempId: string | null; addedOnSite: boolean; name: string; weeks: number; workArea: string; travel: string; vehicle: string;
  inSig: string | null; inAt: string | null; outSig: string | null; outAt: string | null; breakMins: number | null;
  /** Office corrected a time or break: shown with a * on the sheet. */
  edited: boolean;
};
export type SheetData = {
  shift: Shift; pool: SitePool | null; siteName: string; dateLabel: string; shiftLabel: string;
  start: Date; end: Date; rows: SheetRow[];
  /** Booked but taken off the sheet as not coming (by the site or the office). Not on the client's sheet. */
  removed: { key: string; name: string }[];
};
export type SheetStatus = { prealert_sent_at: string | null; prealert_to: string | null; final_sent_at: string | null; final_to: string | null; last_error: string | null };

// ---------- small helpers ----------

const clientKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const postcodeKey = (s: string) => s.replace(/\s/g, '').toUpperCase();

/** 18:30 -> "6:30pm", 03:00 -> "3:00am". */
export function ampm(t: string) {
  const [h, m] = t.slice(0, 5).split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')}${h < 12 ? 'am' : 'pm'}`;
}
export const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) : '');
const addDay = (d: string) => new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);

/** When the shift really starts and ends (night shifts end the next day). */
export function shiftTimes(s: Pick<Shift, 'shift_date' | 'start_time' | 'end_time'>) {
  const start = londonToDate(s.shift_date, s.start_time.slice(0, 5));
  const end = londonToDate(s.end_time <= s.start_time ? addDay(s.shift_date) : s.shift_date, s.end_time.slice(0, 5));
  return { start, end };
}

export const emailList = (raw: string | null | undefined) =>
  Array.from(new Set((raw ?? '').split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))));

/** The site (pool) a shift belongs to: same client name and site postcode, following merges. */
export async function poolForShift(db: SupabaseClient, s: Pick<Shift, 'client' | 'site_postcode'>): Promise<SitePool | null> {
  const cols = 'id,client,site,merged_into,signin_emails,signin_name';
  const { data } = await db.from('pools').select(cols).eq('client_key', clientKey(s.client)).eq('postcode_key', postcodeKey(s.site_postcode)).maybeSingle();
  let p = data as (SitePool & { merged_into: string | null }) | null;
  for (let i = 0; p?.merged_into && i < 5; i++) {
    const { data: next } = await db.from('pools').select(cols).eq('id', p.merged_into).maybeSingle();
    p = next as typeof p;
  }
  return p;
}

// ---------- the sheet's contents ----------

export async function loadSheet(db: SupabaseClient, shiftId: string): Promise<SheetData | null> {
  const { data: s } = await db.from('shifts').select('id,client,client_id,site,site_postcode,shift_date,start_time,end_time,status').eq('id', shiftId).maybeSingle();
  if (!s) return null;
  const shift = s as Shift;
  const [pool, { data: offers }, { data: entries }] = await Promise.all([
    poolForShift(db, shift),
    db.from('offers').select('temp_id,responded_at,temps(first_name,last_name)').eq('shift_id', shift.id).eq('status', 'accepted'),
    db.from('signin_entries').select('*').eq('shift_id', shift.id),
  ]);
  const booked = ((offers ?? []) as unknown as { temp_id: string; responded_at: string | null; temps: { first_name: string; last_name: string } | null }[]).filter((o) => o.temps);
  const allEnt = (entries ?? []) as Record<string, unknown>[];
  const ent = new Map(allEnt.filter((e) => e.temp_id).map((e) => [e.temp_id as string, e]));
  const ids = booked.map((o) => o.temp_id);

  // Weeks each person has already worked at this site, and how they travelled last time.
  const weeks = new Map<string, Set<string>>();
  const lastTravel = new Map<string, { travel: string | null; vehicle: string | null }>();
  if (ids.length) {
    const [{ data: past }, { data: prev }] = await Promise.all([
      db.from('offers').select('temp_id,shifts!inner(shift_date,client,site_postcode)').in('temp_id', ids).eq('status', 'accepted').lt('shifts.shift_date', shift.shift_date),
      db.from('signin_entries').select('temp_id,travel,vehicle,in_at').in('temp_id', ids).not('travel', 'is', null).order('in_at', { ascending: false }),
    ]);
    for (const o of (past ?? []) as unknown as { temp_id: string; shifts: { shift_date: string; client: string; site_postcode: string } }[]) {
      if (postcodeKey(o.shifts.site_postcode) !== postcodeKey(shift.site_postcode) || !sameClient(o.shifts.client, shift.client)) continue;
      const d = new Date(o.shifts.shift_date + 'T12:00:00Z');
      const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10);
      if (!weeks.has(o.temp_id)) weeks.set(o.temp_id, new Set());
      weeks.get(o.temp_id)!.add(monday);
    }
    for (const p of (prev ?? []) as { temp_id: string; travel: string | null; vehicle: string | null }[]) if (!lastTravel.has(p.temp_id)) lastTravel.set(p.temp_id, p);
  }

  const shiftLabel = `${ampm(shift.start_time)} - ${ampm(shift.end_time)}`;
  // Taken off the sheet as not coming: kept apart so they can be put back, never sent to the client.
  const isRemoved = (tempId: string) => !!(ent.get(tempId) as { removed_at?: string } | undefined)?.removed_at;
  const removed = booked.filter((o) => isRemoved(o.temp_id)).map((o) => ({ key: o.temp_id, name: `${o.temps!.first_name} ${o.temps!.last_name}`.trim() })).sort((a, b) => a.name.localeCompare(b.name));
  const rows: SheetRow[] = booked.filter((o) => !isRemoved(o.temp_id)).map((o) => {
    const e = ent.get(o.temp_id) as { travel?: string; vehicle?: string; work_area?: string; in_sig?: string; in_at?: string; out_sig?: string; out_at?: string; break_mins?: number; edited_at?: string } | undefined;
    const last = lastTravel.get(o.temp_id);
    return {
      key: o.temp_id, tempId: o.temp_id, addedOnSite: false, name: `${o.temps!.first_name} ${o.temps!.last_name}`.trim(),
      weeks: weeks.get(o.temp_id)?.size ?? 0, workArea: e?.work_area || DEFAULT_AREA,
      travel: e?.travel ?? last?.travel ?? '', vehicle: e?.vehicle ?? last?.vehicle ?? '',
      inSig: e?.in_sig ?? null, inAt: e?.in_at ?? null, outSig: e?.out_sig ?? null, outAt: e?.out_at ?? null, breakMins: e?.break_mins ?? null, edited: !!e?.edited_at,
    };
  });
  // People the supervisor added on site by name (walk-ins, not booked in ShiftReady).
  for (const e of allEnt.filter((x) => !x.temp_id) as { id: string; name: string; travel?: string; vehicle?: string; work_area?: string; in_sig?: string; in_at?: string; out_sig?: string; out_at?: string; break_mins?: number; edited_at?: string }[]) {
    rows.push({
      key: `w:${e.id}`, tempId: null, addedOnSite: true, name: e.name, weeks: 0, workArea: e.work_area || DEFAULT_AREA, travel: e.travel ?? '', vehicle: e.vehicle ?? '',
      inSig: e.in_sig ?? null, inAt: e.in_at ?? null, outSig: e.out_sig ?? null, outAt: e.out_at ?? null, breakMins: e.break_mins ?? null, edited: !!e.edited_at,
    });
  }
  rows.sort((a, b) => Number(a.addedOnSite) - Number(b.addedOnSite) || a.name.localeCompare(b.name));
  const { start, end } = shiftTimes(shift);
  const [y, m, d] = shift.shift_date.split('-');
  return { shift, pool, siteName: pool?.signin_name?.trim() || `${shift.client} ${shift.site}`.trim(), dateLabel: `${d}.${m}.${y}`, shiftLabel, start, end, rows, removed };
}

// ---------- PDF (A4 landscape, same columns as the paper sheet) ----------

const COLS: { h: string; w: number }[] = [
  { h: '#', w: 18 }, { h: 'Name', w: 110 }, { h: 'Weeks worked', w: 40 }, { h: 'Admin use only', w: 44 }, { h: 'Badge number', w: 46 },
  { h: 'Work area', w: 70 }, { h: 'Shift', w: 58 }, { h: 'Walk / cycle / car / passenger / taxi / other', w: 58 }, { h: 'Registration / make / model', w: 62 },
  { h: 'Signature in', w: 80 }, { h: 'Time in', w: 36 }, { h: 'Signature out', w: 80 }, { h: 'Time out', w: 36 }, { h: 'Break', w: 34 },
];

function fit(text: string, font: PDFFont, size: number, w: number) {
  if (font.widthOfTextAtSize(text, size) <= w) return text;
  let t = text;
  while (t.length > 1 && font.widthOfTextAtSize(t + '…', size) > w) t = t.slice(0, -1);
  return t + '…';
}
function lines(text: string, font: PDFFont, size: number, w: number, max = 3) {
  const out: string[] = [];
  let cur = '';
  for (const word of text.split(/\s+/)) {
    const next = cur ? `${cur} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= w) cur = next;
    else { if (cur) out.push(cur); cur = word; }
  }
  if (cur) out.push(cur);
  return out.slice(0, max).map((l) => fit(l, font, size, w));
}

export async function sheetPdf(d: SheetData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Sign in sheet - ${d.siteName} - ${d.dateLabel}`);
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 842, H = 595, M = 20, rowH = 34, headH = 38;
  const tableW = COLS.reduce((a, c) => a + c.w, 0);
  const x0 = (W - tableW) / 2;
  const black = rgb(0, 0, 0), grey = rgb(0.93, 0.93, 0.93), yellow = rgb(1, 1, 0.6), line = rgb(0.4, 0.4, 0.4);
  const sigs = new Map<string, Awaited<ReturnType<typeof pdf.embedPng>>>();
  const sig = async (u: string | null) => {
    if (!u || !u.startsWith('data:image/png;base64,')) return null;
    if (!sigs.has(u)) { try { sigs.set(u, await pdf.embedPng(Buffer.from(u.slice(22), 'base64'))); } catch { return null; } }
    return sigs.get(u)!;
  };
  const cell = (p: PDFPage, x: number, y: number, w: number, h: number, fill?: ReturnType<typeof rgb>) =>
    p.drawRectangle({ x, y, width: w, height: h, borderColor: line, borderWidth: 0.6, color: fill });

  const perPage = Math.floor((H - M * 2 - 120 - headH) / rowH);
  // Everyone on the sheet, then 5 blank rows for anyone who turns up and is kept that we didn't know about.
  const BLANKS = 5;
  const all: (SheetRow | null)[] = [...d.rows, ...Array<null>(BLANKS).fill(null)];
  const pages = Math.max(1, Math.ceil(all.length / perPage));
  for (let pg = 0; pg < pages; pg++) {
    const p = pdf.addPage([W, H]);
    let y = H - M;
    const title = 'Agency Staff (Pre-Alerted) - Booking In/Out Sheet';
    p.drawText(title, { x: (W - bold.widthOfTextAtSize(title, 16)) / 2, y: y - 16, size: 16, font: bold, color: black });
    y -= 28;
    // Header block: labels left, values right, warning box.
    const info: [string, string][] = [['Agency Name:', AGENCY], ['Shift:', d.shiftLabel], ['Date:', d.dateLabel], ['Site:', d.siteName]];
    info.forEach(([l, v], i) => {
      const yy = y - (i + 1) * 20;
      cell(p, x0, yy, 110, 20, grey); cell(p, x0 + 110, yy, 220, 20);
      p.drawText(l, { x: x0 + 5, y: yy + 6, size: 10, font: bold });
      p.drawText(fit(v, bold, 11, 210), { x: x0 + 115, y: yy + 6, size: 11, font: bold });
    });
    const bx = x0 + 360, bw = 300, bh = 80;
    cell(p, bx, y - bh, bw, bh, rgb(1, 0.92, 0.92));
    ['PLEASE SIGN IN AND OUT.', 'RECENT CASES HAVE CAUSED PAYMENT ISSUES.'].forEach((t, i) =>
      p.drawText(t, { x: bx + (bw - bold.widthOfTextAtSize(t, 11)) / 2, y: y - 34 - i * 16, size: 11, font: bold, color: rgb(0.7, 0, 0) }));
    if (pages > 1) p.drawText(`Page ${pg + 1} of ${pages}`, { x: W - M - 70, y: M - 8 + 4, size: 8, font, color: line });
    y -= 100;
    // Column headings.
    let x = x0;
    for (const c of COLS) {
      cell(p, x, y - headH, c.w, headH, grey);
      const ls = lines(c.h.toUpperCase(), bold, 6.5, c.w - 4, 4);
      ls.forEach((l, i) => p.drawText(l, { x: x + (c.w - bold.widthOfTextAtSize(l, 6.5)) / 2, y: y - headH / 2 + (ls.length - 1) * 4 - i * 8 - 2, size: 6.5, font: bold }));
      x += c.w;
    }
    y -= headH;
    // Rows.
    const slice = all.slice(pg * perPage, (pg + 1) * perPage);
    for (let i = 0; i < slice.length; i++) {
      const r = slice[i], n = pg * perPage + i + 1;
      if (!r) {
        x = x0;
        for (let c = 0; c < COLS.length; c++) { cell(p, x, y - rowH, COLS[c].w, rowH, c === 5 ? yellow : undefined); x += COLS[c].w; }
        p.drawText(String(n), { x: x0 + (COLS[0].w - font.widthOfTextAtSize(String(n), 8)) / 2, y: y - rowH / 2 - 3, size: 8, font });
        y -= rowH;
        continue;
      }
      const star = r.edited ? '*' : '';
      const vals = [String(n), r.name, String(r.weeks), '', '', r.workArea, d.shiftLabel.replace(/:00/g, '').replace(' - ', '-'), r.travel, r.vehicle, '', r.inAt ? clock(r.inAt) + star : '', '', r.outAt ? clock(r.outAt) + star : '', r.breakMins != null ? `${r.breakMins}m${star}` : ''];
      x = x0;
      for (let c = 0; c < COLS.length; c++) {
        const w = COLS[c].w;
        cell(p, x, y - rowH, w, rowH, c === 5 ? yellow : undefined);
        const img = c === 9 ? await sig(r.inSig) : c === 11 ? await sig(r.outSig) : null;
        if (img) {
          const s = Math.min((w - 6) / img.width, (rowH - 6) / img.height);
          p.drawImage(img, { x: x + (w - img.width * s) / 2, y: y - rowH + (rowH - img.height * s) / 2, width: img.width * s, height: img.height * s });
        } else if (vals[c]) {
          const f = c === 1 ? bold : font, size = c === 1 ? 9 : c === 5 ? 6 : 8;
          const ls = c === 5 || c === 7 || c === 8 ? lines(vals[c], f, size, w - 4, 3) : [fit(vals[c], f, size, w - 4)];
          ls.forEach((l, k) => p.drawText(l, { x: c === 1 ? x + 4 : x + (w - f.widthOfTextAtSize(l, size)) / 2, y: y - rowH / 2 + (ls.length - 1) * 4 - k * 8 - 3, size, font: f }));
        }
        x += w;
      }
      y -= rowH;
    }
    p.drawText(`Filled in by ShiftReady (Staff Selection UK). Signatures and times recorded on site at sign in and sign out.${d.rows.some((r) => r.edited) ? ' * Time or break corrected by Staff Selection UK.' : ''}`, { x: x0, y: M - 8 + 4, size: 7, font, color: line });
  }
  return pdf.save();
}

// ---------- Excel (same layout as the paper sheet) ----------

export async function sheetXlsx(d: SheetData): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ShiftReady';
  const ws = wb.addWorksheet('Sign In sheet', { pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  const widths: Record<string, number> = { A: 2, B: 5, C: 34, D: 12, E: 12, F: 12, G: 24, H: 16, I: 16, J: 18, K: 24, L: 10, M: 24, N: 10, O: 9 };
  for (const [k, w] of Object.entries(widths)) ws.getColumn(k).width = w;
  const thin = { style: 'thin' as const, color: { argb: 'FF000000' } };
  const box = { top: thin, left: thin, bottom: thin, right: thin };
  const grey = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFE7E6E6' } };

  ws.mergeCells('C2:O2');
  Object.assign(ws.getCell('C2'), { value: 'Agency Staff (Pre-Alerted) - Booking In/Out Sheet' });
  ws.getCell('C2').font = { bold: true, size: 18 };
  ws.getCell('C2').alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(2).height = 30;
  const info: [string, string][] = [['Agency Name:', AGENCY], ['Shift:', d.shiftLabel], ['Date:', d.dateLabel], ['Site:', d.siteName]];
  info.forEach(([l, v], i) => {
    const r = 3 + i;
    ws.getRow(r).height = 26;
    ws.mergeCells(`E${r}:H${r}`);
    const a = ws.getCell(`C${r}`), b = ws.getCell(`E${r}`);
    a.value = l; a.font = { bold: true, size: 14 }; a.border = box; a.fill = grey; a.alignment = { vertical: 'middle' };
    ws.getCell(`D${r}`).border = box; ws.getCell(`D${r}`).fill = grey;
    b.value = v; b.font = { bold: true, size: 16 }; b.border = box; b.alignment = { horizontal: 'center', vertical: 'middle' };
  });
  ws.mergeCells('J3:K5');
  const warn = ws.getCell('J3');
  warn.value = 'PLEASE SIGN IN AND OUT.\nRECENT CASES HAVE CAUSED PAYMENT ISSUES.';
  warn.font = { bold: true, size: 12, color: { argb: 'FFC00000' } };
  warn.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  warn.border = box;

  const heads = ['Name', 'Number of weeks worked', 'ADMIN USE ONLY!', 'BADGE NUMBER', 'WORK AREA', 'SHIFT', 'Walk / cycle / car / passenger / taxi / other', 'Registration / make / model', 'SIGNATURE IN', 'TIME IN', 'SIGNATURE OUT', 'TIME OUT', 'BREAK'];
  const hr = ws.getRow(8);
  hr.height = 45;
  heads.forEach((h, i) => {
    const c = hr.getCell(3 + i);
    c.value = h; c.font = { bold: true, size: 11 }; c.border = box; c.fill = grey; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
  ws.getCell('B8').border = box; ws.getCell('B8').fill = grey;

  const rowShift = d.shiftLabel.replace(/:00/g, '').replace(' - ', '-');
  const pic = (u: string | null) => (u && u.startsWith('data:image/png;base64,') ? wb.addImage({ base64: u, extension: 'png' }) : null);
  d.rows.forEach((r, i) => {
    const n = 9 + i, row = ws.getRow(n);
    row.height = 48;
    const star = r.edited ? '*' : '';
    const vals: (string | number)[] = [i + 1, r.name, r.weeks, '', '', r.workArea, rowShift, r.travel, r.vehicle, '', r.inAt ? clock(r.inAt) + star : '', '', r.outAt ? clock(r.outAt) + star : '', r.breakMins != null ? `${r.breakMins} mins${star}` : ''];
    vals.forEach((v, k) => {
      const c = row.getCell(2 + k);
      c.value = v === '' ? null : v;
      c.border = box;
      c.alignment = { horizontal: k === 1 ? 'left' : 'center', vertical: 'middle', wrapText: true };
      c.font = { bold: k === 1, size: k === 1 ? 14 : 10 };
    });
    row.getCell(7).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
    // Signatures: pictures sitting in the signature cells (K and M), with a little padding.
    const put = (id: number | null, col: number) => { if (id != null) ws.addImage(id, { tl: { col: col + 0.1, row: n - 1 + 0.1 }, ext: { width: 150, height: 52 }, editAs: 'oneCell' }); };
    put(pic(r.inSig), 10); put(pic(r.outSig), 12);
  });
  // A few blank rows for anyone added on the day by hand.
  for (let i = 0; i < 5; i++) {
    const n = 9 + d.rows.length + i, row = ws.getRow(n);
    row.height = 48;
    for (let k = 2; k <= 15; k++) row.getCell(k).border = box;
    row.getCell(2).value = d.rows.length + i + 1; row.getCell(2).alignment = { horizontal: 'center', vertical: 'middle' };
  }
  if (d.rows.some((r) => r.edited)) {
    const n = 9 + d.rows.length + 6;
    ws.getCell(`C${n}`).value = '* Time or break corrected by Staff Selection UK.';
    ws.getCell(`C${n}`).font = { italic: true, size: 10 };
  }
  ws.views = [{ state: 'frozen', ySplit: 8 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------- sending ----------

export type SendKind = 'prealert' | 'final';

export function fileBase(d: SheetData, kind: SendKind) {
  return `Sign in sheet - ${d.siteName} - ${d.dateLabel}${kind === 'prealert' ? ' - pre-alert' : ''}`.replace(/[\\/:*?"<>|]/g, '-');
}

/** Emails the sheet (PDF + Excel) to the site's contacts and records it. */
/** `to` chosen by the office at send time; otherwise the site's contacts. */
export async function sendSheet(db: SupabaseClient, shiftId: string, kind: SendKind, chosen?: string[]): Promise<{ ok: boolean; error?: string; to?: string[]; status?: string }> {
  const d = await loadSheet(db, shiftId);
  if (!d) return { ok: false, error: 'Shift not found.' };
  const to = chosen ? emailList(chosen.join(',')) : emailList(d.pool?.signin_emails);
  if (!to.length) return { ok: false, error: chosen ? 'Add at least one email address to send it to.' : 'No client email set for this site. Add one on the site’s Pools page (Sign-in sheet).' };
  if (!d.rows.length) return { ok: false, error: 'Nobody is booked on this shift.' };
  const [pdf, xlsx] = await Promise.all([sheetPdf(d), sheetXlsx(d)]);
  const base = fileBase(d, kind);
  const when = `${d.start.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Europe/London' })}, ${d.shiftLabel}`;
  const signedIn = d.rows.filter((r) => r.inAt), out = d.rows.filter((r) => r.outAt);
  const subject = kind === 'prealert'
    ? `${AGENCY} pre-alert: ${d.siteName}, ${when} (${d.rows.length} booked)`
    : `${AGENCY} completed sign-in sheet: ${d.siteName}, ${when}`;
  const intro = kind === 'prealert'
    ? `Please find attached the pre-alert sign-in sheet for ${d.siteName}, ${when}. ${d.rows.length} ${d.rows.length === 1 ? 'person is' : 'people are'} booked:`
    : `Please find attached the completed sign-in sheet for ${d.siteName}, ${when}. ${signedIn.length} of ${d.rows.length} booked signed in and ${out.length} signed out. Signatures and times were recorded on site.`;
  const list = kind === 'prealert' ? d.rows.map((r) => r.name) : d.rows.map((r) => `${r.name}: ${r.inAt ? `in ${clock(r.inAt)}` : 'did not sign in'}${r.outAt ? `, out ${clock(r.outAt)}` : r.inAt ? ', not signed out' : ''}`);
  const text = ['Hi,', '', intro, '', ...list.map((l) => `- ${l}`), '', 'The sheet is attached as a PDF and an Excel file.', '', 'Kind regards,', AGENCY].join('\n');
  const html = `<p>Hi,</p><p>${esc(intro)}</p><ul>${list.map((l) => `<li>${esc(l)}</li>`).join('')}</ul><p>The sheet is attached as a PDF and an Excel file.</p><p>Kind regards,<br>${AGENCY}</p>`;
  const errors: string[] = [];
  let status = 'sent';
  for (const addr of to) {
    const r = await sendEmail({
      to: addr, subject, text, html, tag: `signin-${kind}`, stream: clientStream(),
      attachments: [
        { name: `${base}.pdf`, content: pdf, type: 'application/pdf' },
        { name: `${base}.xlsx`, content: xlsx, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      ],
    });
    if (!r.ok) errors.push(`${addr}: ${r.error}`);
    status = r.status;
  }
  const now = new Date().toISOString();
  const sent = errors.length < to.length;
  await db.from('signin_sheets').upsert({
    shift_id: shiftId, updated_at: now, last_error: errors.length ? errors.join('; ').slice(0, 500) : null,
    ...(sent ? (kind === 'prealert' ? { prealert_sent_at: now, prealert_to: to.join(', ') } : { final_sent_at: now, final_to: to.join(', ') }) : {}),
  }, { onConflict: 'shift_id' });
  await db.from('audit_log').insert({ actor: null, action: `signin.${kind}_sent`, detail: `${kind === 'prealert' ? 'Pre-alert' : 'Completed'} sign-in sheet for ${d.siteName} ${d.dateLabel} ${sent ? `emailed to ${to.join(', ')}` : 'failed'}${status === 'dry-run' ? ' (email not set up: dry run)' : ''}${errors.length ? `. Errors: ${errors.join('; ')}` : ''}` });
  return sent ? { ok: true, to, status } : { ok: false, error: errors.join('; ') };
}

// ---------- site supervisor ----------

/** Shifts a supervisor can run the sign-in sheet for: today's, plus last night's if it ran past midnight. */
export async function supervisorShifts(db: SupabaseClient, sup: Supervisor) {
  const { today, yesterday } = siteDays();
  const { data } = await db.from('shifts').select('id,client,client_id,site,site_postcode,shift_date,start_time,end_time,status').in('shift_date', [yesterday, today]).neq('status', 'cancelled').eq('signin_sheet', true).order('start_time');
  const { data: myClient } = sup.client_id ? await db.from('clients').select('name').eq('id', sup.client_id).maybeSingle() : { data: null };
  const forMe = (s: Shift) => !sup.client_id || s.client_id === sup.client_id || (!s.client_id && sameClient(s.client, myClient?.name));
  return ((data ?? []) as Shift[]).filter((s) => forMe(s) && (s.shift_date === today || s.end_time <= s.start_time));
}

// ---------- admin alert: who's missing 15 minutes after the start ----------

const MISSING_AFTER_MINS = 15;

/** Run every 5 minutes: for each sign-in sheet shift that started 15+ minutes ago, tell admins once who's in and who isn't. */
export async function runMissingAlerts(db: SupabaseClient, now = new Date()) {
  const { pushAdmins } = await import('./push');
  const { today, yesterday } = siteDays();
  const { data: shifts } = await db.from('shifts').select('id,client,client_id,site,site_postcode,shift_date,start_time,end_time,status')
    .in('shift_date', [yesterday, today]).neq('status', 'cancelled').eq('signin_sheet', true);
  let alerts = 0;
  for (const s of (shifts ?? []) as Shift[]) {
    const { start, end } = shiftTimes(s);
    const t = now.getTime();
    if (t < start.getTime() + MISSING_AFTER_MINS * 6e4 || t >= end.getTime()) continue;
    // Once per shift: claim it first so two runs can't both alert.
    await db.from('signin_sheets').upsert({ shift_id: s.id }, { onConflict: 'shift_id', ignoreDuplicates: true });
    const { data: claimed } = await db.from('signin_sheets').update({ missing_alert_at: now.toISOString() }).eq('shift_id', s.id).is('missing_alert_at', null).select('shift_id');
    if (!claimed?.length) continue;
    const [{ data: offers }, { data: ents }] = await Promise.all([
      db.from('offers').select('temp_id,temps(first_name,last_name)').eq('shift_id', s.id).eq('status', 'accepted'),
      db.from('signin_entries').select('*').eq('shift_id', s.id),
    ]);
    const all = (ents ?? []) as { temp_id: string | null; in_at: string | null; removed_at?: string | null }[];
    const signedIn = new Set(all.filter((e) => e.temp_id && e.in_at).map((e) => e.temp_id as string));
    const notComing = new Set(all.filter((e) => e.temp_id && e.removed_at).map((e) => e.temp_id as string));
    const extra = all.filter((e) => !e.temp_id && e.in_at).length;
    const booked = ((offers ?? []) as unknown as { temp_id: string; temps: { first_name: string; last_name: string } | null }[]).filter((o) => o.temps && !notComing.has(o.temp_id));
    if (!booked.length && !extra) continue;
    const missing = booked.filter((o) => !signedIn.has(o.temp_id)).map((o) => `${o.temps!.first_name} ${o.temps!.last_name}`).sort();
    const inCount = booked.length - missing.length;
    const where = `${s.client} ${s.site}`;
    const title = missing.length ? `${where}: ${inCount} of ${booked.length} in, ${missing.length} missing` : `${where}: all ${booked.length} signed in`;
    const list = missing.length > 8 ? `${missing.slice(0, 8).join(', ')} and ${missing.length - 8} more` : missing.join(', ');
    const body = `${missing.length ? `Not in yet: ${list}.` : 'Everyone booked is on site.'}${extra ? ` Plus ${extra} added on site.` : ''}`;
    if (await pushAdmins(db, 'missing', { title, body, url: `/signin/${s.id}`, tag: `missing-${s.id}` })) alerts++;
  }
  return { alerts };
}

// ---------- not coming: take someone off the sheet (stays booked; client never sees them) ----------

/**
 * Take a booked person off the sheet as not coming, or put them back. Only before they've signed in.
 * `by` is who did it, for the note on their file. Returns an error message, or null when done.
 */
export async function setNotComing(db: SupabaseClient, shiftId: string, tempId: string, off: boolean, by: { siteId?: string; profileId?: string; name: string }): Promise<string | null> {
  const { data: e, error: readErr } = await db.from('signin_entries').select('*').eq('shift_id', shiftId).eq('temp_id', tempId).maybeSingle();
  if (readErr) return 'Couldn’t save. Has supabase/2026-11-30-signin-not-coming.sql been run in Supabase?';
  const row = e as { in_at?: string | null; removed_at?: string | null } | null;
  if (off && row?.in_at) return 'They’ve already signed in. Undo that first.';
  const now = new Date().toISOString();
  const when = clock(now);
  const change = off
    ? { removed_at: now, removed_note: `Taken off at site by ${by.name} at ${when}`, removed_by_site: by.siteId ?? null, removed_by: by.profileId ?? null, updated_at: now }
    : { removed_at: null, removed_note: null, removed_by_site: null, removed_by: null, updated_at: now };
  const { error } = row
    ? await db.from('signin_entries').update(change).eq('shift_id', shiftId).eq('temp_id', tempId)
    : await db.from('signin_entries').insert({ shift_id: shiftId, temp_id: tempId, ...change });
  return error ? 'Couldn’t save. Has supabase/2026-11-30-signin-not-coming.sql been run in Supabase?' : null;
}

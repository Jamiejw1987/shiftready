import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { sameClient } from './siteData';
import { shiftTimes, clock } from './signinSheet';
import { addDays } from './poolWeek';
import { appUrl } from './texts';

/**
 * Hours worked, from the sign-in sheets (QR clock-ins, the site tablet, or office corrections).
 * One row per worker per shift that has a clock-in. Used by the Hours tab, reports and the weekly timesheet.
 */

export type HourRow = {
  entryId: string; shiftId: string; tempId: string | null; name: string; date: string; client: string; site: string; postcode: string;
  poolId: string | null; inAt: string; outAt: string | null; breakMins: number; hours: number | null; shiftEnd: string;
  flag: string | null; flagNote: string | null; flagCleared: boolean; inPhoto: string | null; outPhoto: string | null; inVia: string | null; outVia: string | null;
};
export type Site = { id: string; client: string; site: string; site_postcode: string; label: string };

const pcKey = (s: string) => s.replace(/\s/g, '').toUpperCase();

/** Every site (pool), following merges, so each shift's hours land on one site. */
export async function loadSites(db: SupabaseClient): Promise<Site[]> {
  const { data, error } = await db.from('pools').select('id,client,site,site_postcode,merged_into,signin_name,clock_label');
  const rows = (error ? (await db.from('pools').select('id,client,site,site_postcode')).data ?? [] : data ?? []) as { id: string; client: string; site: string; site_postcode: string; merged_into?: string | null; signin_name?: string | null; clock_label?: string | null }[];
  return rows.filter((p) => !p.merged_into).map((p) => ({ id: p.id, client: p.client, site: p.site, site_postcode: p.site_postcode, label: p.clock_label || p.signin_name || `${p.client} ${p.site}` }));
}
export const siteFor = (sites: Site[], s: { client: string; site_postcode: string }) =>
  sites.find((p) => pcKey(p.site_postcode) === pcKey(s.site_postcode) && sameClient(p.client, s.client)) ?? null;

type Raw = {
  id: string; shift_id: string; temp_id: string | null; name: string | null; in_at: string; out_at: string | null; break_mins: number | null;
  flag?: string | null; flag_note?: string | null; flag_cleared_at?: string | null; in_photo?: string | null; out_photo?: string | null; in_via?: string | null; out_via?: string | null;
  shifts: { shift_date: string; client: string; site: string; site_postcode: string; start_time: string; end_time: string };
  temps: { first_name: string; last_name: string } | null;
};

/** Clock-ins on shifts dated from..to (inclusive). */
export async function loadHours(db: SupabaseClient, from: string, to: string, sites?: Site[]): Promise<HourRow[]> {
  const all = sites ?? (await loadSites(db));
  const base = 'id,shift_id,temp_id,name,in_at,out_at,break_mins,removed_at,shifts!inner(shift_date,client,site,site_postcode,start_time,end_time),temps(first_name,last_name)';
  const full = `${base},flag,flag_note,flag_cleared_at,in_photo,out_photo,in_via,out_via`;
  const out: HourRow[] = [];
  let cols = full;
  for (let page = 0; page < 50; page++) {
    const q = () => db.from('signin_entries').select(cols).gte('shifts.shift_date', from).lte('shifts.shift_date', to).is('removed_at', null).not('in_at', 'is', null).order('id').range(page * 1000, page * 1000 + 999);
    let { data, error } = await q();
    if (error && cols === full) { cols = base; ({ data, error } = await q()); }   // before the QR clock-in SQL is run
    if (error || !data) break;
    for (const r of data as unknown as Raw[]) {
      const s = r.shifts;
      const brk = r.break_mins ?? 0;
      const hours = r.out_at ? Math.max(0, (Date.parse(r.out_at) - Date.parse(r.in_at)) / 36e5 - brk / 60) : null;
      out.push({
        entryId: r.id, shiftId: r.shift_id, tempId: r.temp_id, name: r.temps ? `${r.temps.first_name} ${r.temps.last_name}` : r.name ?? 'Unknown',
        date: s.shift_date, client: s.client, site: s.site, postcode: s.site_postcode, poolId: siteFor(all, s)?.id ?? null,
        inAt: r.in_at, outAt: r.out_at, breakMins: brk, hours, shiftEnd: shiftTimes(s).end.toISOString(),
        flag: r.flag ?? null, flagNote: r.flag_note ?? null, flagCleared: !!r.flag_cleared_at, inPhoto: r.in_photo ?? null, outPhoto: r.out_photo ?? null, inVia: r.in_via ?? null, outVia: r.out_via ?? null,
      });
    }
    if (data.length < 1000) break;
  }
  return out;
}

export const sum = (rows: HourRow[]) => rows.reduce((n, r) => n + (r.hours ?? 0), 0);
export const people = (rows: HourRow[]) => new Set(rows.map((r) => r.tempId ?? `n:${r.name}`)).size;
export const fmtH = (h: number) => (Math.round(h * 100) / 100).toLocaleString('en-GB', { maximumFractionDigits: 2 });

// ---------- the standard Staff Selection UK weekly timesheet ----------

export type Timesheet = {
  site: Site; week: string; weekLabel: string; days: string[];
  workers: { name: string; days: ({ in: string; out: string; hours: number | null } | null)[]; total: number }[];
  total: number;
};

export async function buildTimesheet(db: SupabaseClient, siteId: string, monday: string): Promise<Timesheet | null> {
  const sites = await loadSites(db);
  const site = sites.find((s) => s.id === siteId);
  if (!site) return null;
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const rows = (await loadHours(db, monday, days[6], sites)).filter((r) => r.poolId === siteId);
  const byWorker = new Map<string, HourRow[]>();
  for (const r of rows) { const k = r.tempId ?? `n:${r.name}`; byWorker.set(k, [...(byWorker.get(k) ?? []), r]); }
  const workers = [...byWorker.values()].map((rs) => ({
    name: rs[0].name,
    days: days.map((d) => { const r = rs.find((x) => x.date === d); return r ? { in: clock(r.inAt), out: r.outAt ? clock(r.outAt) : '', hours: r.hours } : null; }),
    total: sum(rs),
  })).sort((a, b) => a.name.localeCompare(b.name));
  return {
    site, week: monday, days,
    weekLabel: new Date(monday + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }),
    workers, total: workers.reduce((n, w) => n + w.total, 0),
  };
}

const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const dayHead = (d: string, i: number) => `${DAY[i]} ${Number(d.slice(8))}/${Number(d.slice(5, 7))}`;
export const timesheetName = (t: Timesheet) => `Timesheet - ${t.site.label} - w-c ${t.week}`.replace(/[\\/:*?"<>|]/g, '-');

/** A4 landscape: SSUK logo, client and site, week commencing, then one row per worker with Mon to Sun across. */
export async function timesheetPdf(t: Timesheet): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(timesheetName(t));
  const bold = await doc.embedFont(StandardFonts.HelveticaBold), reg = await doc.embedFont(StandardFonts.Helvetica);
  const W = 841.89, H = 595.28, M = 30;
  const nameW = 150, totalW = 60, dayW = (W - 2 * M - nameW - totalW) / 7, rowH = 34;
  let logo: Awaited<ReturnType<typeof doc.embedPng>> | null = null;
  try { const res = await fetch(`${appUrl()}/logo.png`, { cache: 'force-cache' }); logo = await doc.embedPng(new Uint8Array(await res.arrayBuffer())); } catch { /* name only */ }
  const black = rgb(0.043, 0.051, 0.063), blue = rgb(0.322, 0.439, 1), line = rgb(0.8, 0.82, 0.86), grey = rgb(0.36, 0.4, 0.46);
  const fit = (s: string, size: number, w: number, f = reg) => { let x = s; while (x.length > 1 && f.widthOfTextAtSize(x, size) > w) x = x.slice(0, -1); return x; };
  let page = doc.addPage([W, H]), y = 0;
  const header = () => {
    page.drawRectangle({ x: 0, y: H - 70, width: W, height: 70, color: black });
    page.drawRectangle({ x: 0, y: H - 73, width: W, height: 3, color: blue });
    if (logo) page.drawImage(logo, { x: M, y: H - 60, width: 50, height: 50 });
    page.drawText('STAFF SELECTION UK', { x: M + 62, y: H - 34, size: 18, font: bold, color: rgb(1, 1, 1) });
    page.drawText('TIMESHEET', { x: M + 62, y: H - 52, size: 11, font: bold, color: blue });
    const info: [string, string][] = [['Client', t.site.client], ['Site', t.site.label], ['Week commencing', t.weekLabel]];
    info.forEach(([l, v], i) => {
      const x = M + i * 260;
      page.drawText(l, { x, y: H - 98, size: 9, font: bold, color: grey });
      page.drawText(fit(v, 13, 250, bold), { x, y: H - 114, size: 13, font: bold, color: black });
    });
    y = H - 140;
    page.drawRectangle({ x: M, y: y - 22, width: W - 2 * M, height: 22, color: rgb(0.95, 0.96, 0.98) });
    page.drawText('Name', { x: M + 6, y: y - 15, size: 9, font: bold, color: black });
    t.days.forEach((d, i) => page.drawText(dayHead(d, i), { x: M + nameW + i * dayW + 6, y: y - 15, size: 9, font: bold, color: black }));
    page.drawText('Total hrs', { x: W - M - totalW + 6, y: y - 15, size: 9, font: bold, color: black });
    y -= 22;
  };
  header();
  for (const w of t.workers) {
    if (y - rowH < 60) { page = doc.addPage([W, H]); header(); }
    page.drawLine({ start: { x: M, y: y - rowH }, end: { x: W - M, y: y - rowH }, thickness: 0.6, color: line });
    page.drawText(fit(w.name, 10, nameW - 10, bold), { x: M + 6, y: y - 20, size: 10, font: bold, color: black });
    w.days.forEach((d, i) => {
      if (!d) return;
      const x = M + nameW + i * dayW + 6;
      page.drawText(`${d.in}-${d.out || '?'}`, { x, y: y - 14, size: 8.5, font: reg, color: black });
      page.drawText(d.hours != null ? `${fmtH(d.hours)} hrs` : 'not out', { x, y: y - 26, size: 8.5, font: bold, color: d.hours != null ? black : rgb(0.7, 0.18, 0.14) });
    });
    page.drawText(fmtH(w.total), { x: W - M - totalW + 6, y: y - 20, size: 11, font: bold, color: black });
    y -= rowH;
  }
  if (y - 30 < 40) { page = doc.addPage([W, H]); header(); }
  page.drawText(`Total: ${fmtH(t.total)} hours, ${t.workers.length} ${t.workers.length === 1 ? 'person' : 'people'}`, { x: W - M - 260, y: y - 24, size: 11, font: bold, color: black });
  return doc.save();
}

export async function timesheetXlsx(t: Timesheet): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ShiftReady';
  const ws = wb.addWorksheet('Timesheet', { pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  ws.getColumn(1).width = 28;
  for (let i = 0; i < 7; i++) { ws.getColumn(2 + i * 2).width = 13; ws.getColumn(3 + i * 2).width = 8; }
  ws.getColumn(16).width = 11;
  ws.getCell('A1').value = 'Staff Selection UK timesheet'; ws.getCell('A1').font = { bold: true, size: 16 };
  ws.getCell('A2').value = `Client: ${t.site.client}`; ws.getCell('A3').value = `Site: ${t.site.label}`; ws.getCell('A4').value = `Week commencing: ${t.weekLabel}`;
  ['A2', 'A3', 'A4'].forEach((c) => (ws.getCell(c).font = { bold: true, size: 12 }));
  const head = ws.getRow(6), sub = ws.getRow(7);
  head.getCell(1).value = 'Name';
  t.days.forEach((d, i) => {
    ws.mergeCells(6, 2 + i * 2, 6, 3 + i * 2);
    head.getCell(2 + i * 2).value = dayHead(d, i);
    sub.getCell(2 + i * 2).value = 'In - out'; sub.getCell(3 + i * 2).value = 'Hrs';
  });
  head.getCell(16).value = 'Total hrs';
  [head, sub].forEach((r) => { r.font = { bold: true }; r.alignment = { horizontal: 'center' }; r.eachCell((c) => (c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF1FF' } })); });
  t.workers.forEach((w, n) => {
    const r = ws.getRow(8 + n);
    r.getCell(1).value = w.name; r.getCell(1).font = { bold: true };
    w.days.forEach((d, i) => {
      if (!d) return;
      r.getCell(2 + i * 2).value = `${d.in} - ${d.out || '?'}`;
      r.getCell(3 + i * 2).value = d.hours != null ? Math.round(d.hours * 100) / 100 : null;
    });
    r.getCell(16).value = Math.round(w.total * 100) / 100; r.getCell(16).font = { bold: true };
  });
  const tr = ws.getRow(8 + t.workers.length + 1);
  tr.getCell(1).value = 'Total'; tr.getCell(16).value = Math.round(t.total * 100) / 100; tr.font = { bold: true };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

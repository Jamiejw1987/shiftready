import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { addDays, monday, nice, rangeReport, weekReport, rate, change, movers, type Row } from '@/lib/reports';

const pct = (r: Row) => { const p = rate(r); return p == null ? '-' : `${p}%`; };
const pts = (n: number) => `${n > 0 ? '+' : ''}${n} pts`;
const line = (r: Row) => `${r.label}: ${r.shifts} shift${r.shifts === 1 ? '' : 's'}, ${r.filled}/${r.needed} filled${r.extras ? ` +${r.extras} extra${r.extras === 1 ? '' : 's'}` : ''} · ${pct(r)}${r.noshows ? ` · ${r.noshows} no-show${r.noshows === 1 ? '' : 's'}` : ''}${r.clocked ? ` · ${r.clocked} clocked in` : ''}`;

/**
 * Tonight's report: today's shifts (London date) by the consultant who put them on. A place counts as delivered
 * when someone is booked on it in ShiftReady; no-shows marked on the shift come off.
 */
export async function dailyFillMessage(db: SupabaseClient, day: string) {
  const r = await rangeReport(db, day, day);
  const t = r.total;
  const label = nice(day, { weekday: 'short', day: 'numeric', month: 'short' });
  if (!t.shifts && !t.upcoming) return { title: `${label}: no shifts on ShiftReady`, body: 'Nobody had a shift on ShiftReady today.', url: `/reports?w=${monday(day)}` };
  const people = r.byUser.filter((u) => u.shifts > 0);
  const body = [
    ...people.map(line),
    t.upcoming ? `${t.upcoming} shift${t.upcoming === 1 ? '' : 's'} still to start tonight (not counted).` : '',
  ].filter(Boolean).join('\n');
  return { title: `${label}: ${pct(t)} filled (${t.filled}/${t.needed})`, body: body || 'Today’s shifts haven’t started yet.', url: `/reports?w=${monday(day)}` };
}

/** Monday morning: last week against the week before, with the biggest drops and lifts. */
export async function weeklyFillMessage(db: SupabaseClient, today: string) {
  const lastWeek = addDays(monday(today), -7);
  const [now, before] = await Promise.all([weekReport(db, lastWeek), weekReport(db, addDays(lastWeek, -7))]);
  const d = change(now.total, before.total);
  const title = `Last week: ${now.total.filled} places filled, ${pct(now.total)} fill rate${d == null ? '' : ` (${d === 0 ? 'same as' : pts(d) + ' on'} the week before)`}`;
  const all = (rows: { row: Row; delta: number }[]) => rows.slice(0, 2).map((m) => `${m.row.label} ${pts(m.delta)} (${pct(m.row)})`);
  const users = movers(now.byUser, before.byUser), clients = movers(now.byClient, before.byClient);
  const drops = [...all(users.drops), ...all(clients.drops)], lifts = [...all(users.lifts), ...all(clients.lifts)];
  const body = [
    `${now.total.shifts} shifts, ${now.total.needed} needed${now.total.extras ? ` (+${now.total.extras} extras delivered)` : ''}, ${now.total.unfilled} unfilled, ${now.total.noshows} no-shows${now.total.clocked ? `, ${now.total.clocked} clocked in` : ''}.`,
    drops.length ? `Down: ${drops.join('; ')}` : '',
    lifts.length ? `Up: ${lifts.join('; ')}` : '',
  ].filter(Boolean).join('\n');
  return { title, body, url: `/reports?w=${lastWeek}` };
}

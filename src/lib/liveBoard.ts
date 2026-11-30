import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { londonToDate } from './when';

/**
 * The live labour board: for one day, every shift at each site with how many were asked for, how many are booked
 * and how many are on site right now (from the digital sign-in sheet). Clients see first name + surname initial only.
 */

export type PersonState = 'onsite' | 'done' | 'confirmed' | 'booked' | 'noshow';
export type LivePerson = { key: string; name: string; state: PersonState; inAt: string | null; outAt: string | null; walkIn: boolean };
export type LiveShift = {
  id: string; client: string; site: string; postcode: string; role: string;
  date: string; start: string; end: string; startAt: number; endAt: number;
  phase: 'upcoming' | 'live' | 'finished';
  requested: number; booked: number; confirmed: number; onSite: number; signedOut: number; noShows: number;
  tracked: boolean; people: LivePerson[];
};
export type LiveSite = { key: string; client: string; site: string; postcode: string; shifts: LiveShift[] };
export type LiveBoardData = { day: string; generatedAt: number; sites: LiveSite[] };

type Offer = { id: string; temp_id: string; status: string; awaiting_confirm: boolean | null; checkin_reply: string | null; phone_confirmed_at?: string | null; temps: { first_name: string; last_name: string } | null };
type Shift = {
  id: string; client: string; client_id: string | null; site: string; site_postcode: string; job_type: string;
  shift_date: string; start_time: string; end_time: string; heads: number; status: string; signin_sheet?: boolean | null; offers: Offer[] | null;
};
type Entry = { shift_id: string; temp_id: string | null; name: string | null; in_at: string | null; out_at: string | null };

const addDays = (s: string, n: number) => { const d = new Date(`${s}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const londonToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const postcodeKey = (s: string) => s.replace(/\s/g, '').toUpperCase();
const clientKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** "Daniel Kowalski" -> "Daniel K." */
export const shortName = (first: string, last: string) => `${first.trim()}${last.trim() ? ` ${last.trim()[0].toUpperCase()}.` : ''}`.trim() || 'Worker';
const shortFree = (full: string) => { const p = full.trim().split(/\s+/); return shortName(p[0] ?? '', p.length > 1 ? p[p.length - 1] : ''); };

/** Evri and DHL are one client: any shift whose client name mentions either. */
export const isEvriDhl = (client: string) => /\b(evri|dhl|hermes)\b/i.test(client);

export async function loadLiveBoard(db: SupabaseClient, day: string, match: (s: { client: string; client_id: string | null }) => boolean): Promise<LiveBoardData> {
  const now = Date.now();
  const today = londonToday();
  const from = day === today ? addDays(day, -1) : day; // last night's shifts can still be running this morning
  const cols = 'id,client,client_id,site,site_postcode,job_type,shift_date,start_time,end_time,heads,status';
  const rel = 'offers(id,temp_id,status,awaiting_confirm,checkin_reply,phone_confirmed_at,temps(first_name,last_name))';
  const pull = (select: string) => db.from('shifts').select(select).gte('shift_date', from).lte('shift_date', day).neq('status', 'cancelled').order('start_time');
  let res: { data: unknown; error: unknown } = await pull(`${cols},signin_sheet,${rel}`);
  // Older databases without the sign-in sheet or phone-confirm columns.
  if (res.error) res = await pull(`${cols},offers(id,temp_id,status,awaiting_confirm,checkin_reply,temps(first_name,last_name))`);

  const shifts = ((res.data ?? []) as unknown as Shift[]).filter(match).map((s) => {
    const startAt = londonToDate(s.shift_date, s.start_time.slice(0, 5)).getTime();
    const endAt = londonToDate(s.end_time <= s.start_time ? addDays(s.shift_date, 1) : s.shift_date, s.end_time.slice(0, 5)).getTime();
    return { s, startAt, endAt };
  }).filter(({ s, endAt }) => s.shift_date === day || endAt > now);

  const ids = shifts.map(({ s }) => s.id);
  const entries: Entry[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await db.from('signin_entries').select('shift_id,temp_id,name,in_at,out_at').in('shift_id', ids.slice(i, i + 100));
    entries.push(...((data ?? []) as Entry[]));
  }
  // People who signed in without being booked on the shift: look up their names.
  const known = new Set(shifts.flatMap(({ s }) => (s.offers ?? []).map((o) => o.temp_id)));
  const extra = [...new Set(entries.map((e) => e.temp_id).filter((t): t is string => !!t && !known.has(t)))];
  const extraNames = new Map<string, string>();
  if (extra.length) {
    const { data } = await db.from('temps').select('id,first_name,last_name').in('id', extra);
    (data ?? []).forEach((t) => extraNames.set(t.id, shortName(t.first_name, t.last_name)));
  }

  const live: LiveShift[] = shifts.map(({ s, startAt, endAt }) => {
    const mine = entries.filter((e) => e.shift_id === s.id);
    const byTemp = new Map(mine.filter((e) => e.temp_id).map((e) => [e.temp_id as string, e]));
    const people: LivePerson[] = [];
    for (const o of s.offers ?? []) {
      if (o.status !== 'accepted' && o.status !== 'noshow') continue;
      const e = byTemp.get(o.temp_id);
      const name = o.temps ? shortName(o.temps.first_name, o.temps.last_name) : 'Worker';
      const confirmed = !o.awaiting_confirm && (o.checkin_reply === 'yes' || o.checkin_reply === 'phone' || !!o.phone_confirmed_at);
      const state: PersonState = e?.out_at ? 'done' : e?.in_at ? 'onsite' : o.status === 'noshow' ? 'noshow' : confirmed ? 'confirmed' : 'booked';
      people.push({ key: o.temp_id, name, state, inAt: e?.in_at ?? null, outAt: e?.out_at ?? null, walkIn: false });
      byTemp.delete(o.temp_id);
    }
    for (const e of [...byTemp.values(), ...mine.filter((x) => !x.temp_id)]) {
      if (!e.in_at) continue;
      people.push({ key: e.temp_id ?? `w:${e.name}`, name: e.temp_id ? extraNames.get(e.temp_id) ?? 'Worker' : shortFree(e.name ?? ''), state: e.out_at ? 'done' : 'onsite', inAt: e.in_at, outAt: e.out_at, walkIn: true });
    }
    const order: Record<PersonState, number> = { onsite: 0, done: 1, confirmed: 2, booked: 3, noshow: 4 };
    people.sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name));
    const count = (...st: PersonState[]) => people.filter((p) => st.includes(p.state)).length;
    return {
      id: s.id, client: s.client, site: s.site, postcode: s.site_postcode, role: s.job_type,
      date: s.shift_date, start: s.start_time.slice(0, 5), end: s.end_time.slice(0, 5), startAt, endAt,
      phase: now < startAt ? 'upcoming' : now < endAt ? 'live' : 'finished',
      requested: s.heads,
      booked: people.filter((p) => !p.walkIn && p.state !== 'noshow').length,
      confirmed: count('confirmed', 'onsite', 'done'),
      onSite: count('onsite'), signedOut: count('done'), noShows: count('noshow'),
      tracked: s.signin_sheet === true || mine.length > 0,
      people,
    };
  });

  const sites = new Map<string, LiveSite>();
  for (const sh of live) {
    const key = `${clientKey(sh.client)}|${postcodeKey(sh.postcode)}`;
    if (!sites.has(key)) sites.set(key, { key, client: sh.client, site: sh.site, postcode: sh.postcode, shifts: [] });
    sites.get(key)!.shifts.push(sh);
  }
  const list = [...sites.values()];
  list.forEach((x) => x.shifts.sort((a, b) => a.startAt - b.startAt));
  list.sort((a, b) => a.site.localeCompare(b.site));
  return { day, generatedAt: now, sites: list };
}

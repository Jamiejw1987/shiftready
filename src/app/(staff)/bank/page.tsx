import { requireStaff } from '@/lib/auth';
import { BankClient, type BankRow, type Working } from './BankClient';

export const dynamic = 'force-dynamic';

/** How far back a shift counts as "worked" for chasing bank details (covers a few pay weeks). */
const LOOKBACK_DAYS = 56;

type Profile = { bank_last4: string | null; bank_added_at: string | null; address1: string | null; address2: string | null; town: string | null };
type TempRow = { id: string; first_name: string; last_name: string; mobile: string; status: string; registered_at: string | null; bank_on_file: boolean; postcode: string | null; temp_profiles: unknown };

const TEMP_COLS = 'id,first_name,last_name,mobile,status,registered_at,bank_on_file,postcode,temp_profiles(bank_last4,bank_added_at,address1,address2,town)';

export default async function BankPage() {
  const { supabase } = await requireStaff({ admin: true });
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const since = new Date(Date.now() - LOOKBACK_DAYS * 864e5).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });

  const [{ data }, { data: shifts }, { data: ongoing }] = await Promise.all([
    supabase.from('temps').select(TEMP_COLS).not('registered_at', 'is', null).neq('status', 'out').order('last_name'),
    supabase.from('shifts').select('id,shift_date,client').gte('shift_date', since).neq('status', 'cancelled'),
    supabase.from('client_workers').select('temp_id,clients(name)').is('end_date', null),
  ]);

  // Who is booked on, or has worked, a shift recently, or is an ongoing worker at a client.
  const working = new Map<string, Working>();
  const shiftById = new Map((shifts ?? []).map((s) => [s.id, s]));
  const note = (tempId: string, date: string, client: string) => {
    const w = working.get(tempId) ?? { next: null, last: null, client: '', ongoing: false };
    if (date >= today) { if (!w.next || date < w.next) { w.next = date; w.client = client; } }
    else if (!w.last || date > w.last) { w.last = date; if (!w.next) w.client = client; }
    working.set(tempId, w);
  };
  const ids = [...shiftById.keys()];
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const [{ data: offers }, { data: signins }] = await Promise.all([
      supabase.from('offers').select('temp_id,shift_id').in('shift_id', chunk).eq('status', 'accepted'),
      supabase.from('signin_entries').select('temp_id,shift_id').in('shift_id', chunk).not('temp_id', 'is', null).not('in_at', 'is', null),
    ]);
    for (const o of [...(offers ?? []), ...(signins ?? [])]) {
      const s = shiftById.get(o.shift_id);
      if (s && o.temp_id) note(o.temp_id, s.shift_date, s.client);
    }
  }
  for (const c of ongoing ?? []) {
    const w = working.get(c.temp_id) ?? { next: null, last: null, client: '', ongoing: false };
    w.ongoing = true;
    if (!w.client) w.client = (c.clients as unknown as { name: string } | null)?.name ?? '';
    working.set(c.temp_id, w);
  }

  // People working who never did the online registration (e.g. imported) aren't in the list above, so fetch them too.
  const temps = (data ?? []) as TempRow[];
  const have = new Set(temps.map((t) => t.id));
  const extra = [...working.keys()].filter((id) => !have.has(id));
  for (let i = 0; i < extra.length; i += 200) {
    const { data: more } = await supabase.from('temps').select(TEMP_COLS).in('id', extra.slice(i, i + 200)).eq('bank_on_file', false);
    temps.push(...((more ?? []) as TempRow[]));
  }

  // Messages switched off (e.g. ongoing workers): a text won't reach them, so the office needs to ring.
  const missingIds = temps.filter((t) => !t.bank_on_file && working.has(t.id)).map((t) => t.id);
  const noComms = new Set<string>();
  for (let i = 0; i < missingIds.length; i += 200) {
    const { data: nc, error } = await supabase.from('temps').select('id').in('id', missingIds.slice(i, i + 200)).eq('no_comms', true);
    if (error) break;
    for (const r of nc ?? []) noComms.add(r.id);
  }

  const rows: BankRow[] = temps.map((t) => {
    const raw = t.temp_profiles;
    const p = (Array.isArray(raw) ? raw[0] : raw) as Profile | null;
    return {
      id: t.id, first: t.first_name, last: t.last_name, mobile: t.mobile, status: t.status,
      onFile: !!t.bank_on_file && !!p?.bank_last4, last4: p?.bank_last4 ?? null, addedAt: p?.bank_added_at ?? null,
      address: [p?.address1, p?.address2, p?.town, t.postcode].filter(Boolean) as string[],
      registered: !!t.registered_at, working: working.get(t.id) ?? null, noComms: noComms.has(t.id) || t.status === 'out',
    };
  });

  return <BankClient rows={rows} lookbackWeeks={LOOKBACK_DAYS / 7} />;
}

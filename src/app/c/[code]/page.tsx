import { cookies } from 'next/headers';
import { createAdminClient } from '@/lib/supabase/admin';
import { siteByCode, whoFromCookie, siteShifts, bookingNow, othersToClock, WHO_COOKIE } from '@/lib/clock';
import { shiftWhen } from '@/lib/format';
import { ClockView } from './ClockView';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Clock in | Staff Selection UK', robots: { index: false, follow: false } };

/** What a worker sees when they scan a site's QR poster. */
export default async function ClockPage({ params }: { params: { code: string } }) {
  const db = createAdminClient();
  const site = await siteByCode(db, params.code.toLowerCase());
  if (!site) return <ClockView code={params.code} state={{ kind: 'nosite' }} />;
  const who = await whoFromCookie(db, cookies().get(WHO_COOKIE)?.value);
  if (!who) return <ClockView code={params.code} site={site.label} state={{ kind: 'unknown' }} />;

  const booked = await bookingNow(db, who.id, await siteShifts(db, site));
  let state: Parameters<typeof ClockView>[0]['state'];
  if (booked && !booked.early) {
    const { data: e } = await db.from('signin_entries').select('in_at,out_at').eq('shift_id', booked.shift.id).eq('temp_id', who.id).maybeSingle();
    state = { kind: 'booked', shift: shiftWhen(booked.shift), stage: e?.out_at ? 'done' : e?.in_at ? 'out' : 'in', inAt: e?.in_at ?? null };
  } else if (booked?.early) {
    state = { kind: 'early', shift: shiftWhen(booked.shift), from: booked.early.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) };
  } else {
    state = { kind: 'notbooked' };
  }
  const others = await othersToClock(db, site, who.id);
  return <ClockView code={params.code} site={site.label} first={who.first_name} fullName={`${who.first_name} ${who.last_name}`} state={state} others={others} />;
}

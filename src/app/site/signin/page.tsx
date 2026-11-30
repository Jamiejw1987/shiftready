import Link from 'next/link';
import { Logo } from '@/components/Logo';
import { requireSupervisor } from '@/lib/siteAuth';
import { createAdminClient } from '@/lib/supabase/admin';
import { supervisorShifts, loadSheet, ampm } from '@/lib/signinSheet';
import { siteSignOut } from '../actions';
import { SigninList, type SigninPerson } from './SigninClient';
import { AutoRefresh } from '../../(staff)/shifts/[id]/BoardActions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sign-in sheet | ShiftReady', robots: { index: false } };

export default async function SigninPage({ searchParams }: { searchParams: { shift?: string } }) {
  const sup = await requireSupervisor();
  const db = createAdminClient();
  const shifts = await supervisorShifts(db, sup);
  const chosen = shifts.find((s) => s.id === searchParams.shift) ?? (shifts.length === 1 ? shifts[0] : null);
  const sheet = chosen ? await loadSheet(db, chosen.id) : null;
  const people: SigninPerson[] = (sheet?.rows ?? []).map((r) => ({ key: r.key, addedOnSite: r.addedOnSite, name: r.name, travel: r.travel, vehicle: r.vehicle, inAt: r.inAt, outAt: r.outAt, breakMins: r.breakMins }));
  const label = (s: (typeof shifts)[number]) => `${s.client} · ${s.site} · ${ampm(s.start_time)} to ${ampm(s.end_time)}`;

  return (
    <main className="tpage"><AutoRefresh seconds={30} /><div className="tbar"><Logo small /></div><div className="tbody">
      <div className="ind-head">
        <span className="note">Signed in as {sup.full_name} · <Link href="/site">Day one sign-off</Link> · <form action={siteSignOut} style={{ display: 'inline' }}><button style={{ background: 'none', border: 0, padding: 0, color: 'var(--blue-deep)', textDecoration: 'underline', cursor: 'pointer', font: 'inherit' }}>sign out</button></form></span>
        <span className="doc">Sign-in sheet</span>
        <span className="note">Hand the tablet to each worker as they arrive: they tap their name, say how they got here and sign. Same at the end of the shift to sign out. The office sees every sign in and sign out as it happens.</span>
      </div>

      {shifts.length > 1 && (
        <nav className="chips" aria-label="Which shift">
          {shifts.map((s) => <Link key={s.id} href={`/site/signin?shift=${s.id}`} className={`chip${chosen?.id === s.id ? ' on' : ''}`}>{label(s)}</Link>)}
        </nav>
      )}
      {!shifts.length && <div className="state"><div className="badge mute">–</div><div className="big">No shifts today</div><p>There are no shifts for your site today. If people are here, call the office.</p></div>}
      {shifts.length > 1 && !chosen && <p className="note">Pick the shift above.</p>}
      {chosen && <>
        <h2 className="sech" style={{ margin: 0 }}>{label(chosen)}</h2>
        {!people.length && <p className="alert">Nobody is booked on this shift yet. Add people by hand below, or call the office.</p>}
        <SigninList shiftId={chosen.id} people={people} removed={sheet?.removed ?? []} />
        <p className="note">If the office books someone on, they appear here within 30 seconds.</p>
      </>}
    </div></main>
  );
}

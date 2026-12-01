import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireStaff } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { loadSheet, clock, AGENCY } from '@/lib/signinSheet';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'View sign-in sheet | ShiftReady' };

/**
 * The sign-in sheet on screen, inside the app, with a Back button that's always there.
 * (On iPhone, opening the PDF from the home-screen app covers ShiftReady with no way back.)
 * Same columns as the PDF and paper sheet; the PDF and Excel are downloads from here.
 */
export default async function ViewSheet({ params }: { params: { shiftId: string } }) {
  const { supabase } = await requireStaff();
  const { data: ok } = await supabase.from('shifts').select('id').eq('id', params.shiftId).maybeSingle();
  if (!ok) notFound();
  const d = await loadSheet(createAdminClient(), params.shiftId);
  if (!d) notFound();
  const rowShift = d.shiftLabel.replace(/:00/g, '').replace(' - ', '-');
  const edited = d.rows.some((r) => r.edited);
  const cell: React.CSSProperties = { border: '1px solid #8a93a3', padding: '6px 8px', textAlign: 'center', verticalAlign: 'middle', fontSize: 13 };
  const head: React.CSSProperties = { ...cell, background: '#eceef2', fontWeight: 700, fontSize: 11, textTransform: 'uppercase' };
  const sig = (u: string | null) => (u ? <img src={u} alt="Signature" style={{ height: 40, maxWidth: 140, objectFit: 'contain', display: 'block', margin: '0 auto' }} /> : null);

  return (
    <>
      <div style={{ position: 'sticky', top: 'env(safe-area-inset-top, 0px)', zIndex: 20, background: 'var(--bg, #f3f5f9)', padding: '10px 0', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Link href={`/signin/${d.shift.id}`} className="btn blue" style={{ fontSize: 17, padding: '12px 18px' }}>← Back</Link>
        <a className="btn ghost small" href={`/api/signin/${d.shift.id}?dl=1`}>Download PDF</a>
        <a className="btn ghost small" href={`/api/signin/${d.shift.id}?f=xlsx`}>Download Excel</a>
      </div>

      <section className="panel" style={{ background: '#fff' }}>
        <h1 style={{ textAlign: 'center', margin: '0 0 12px', fontSize: 22 }}>Agency Staff (Pre-Alerted) - Booking In/Out Sheet</h1>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'stretch', marginBottom: 14 }}>
          <table style={{ borderCollapse: 'collapse', minWidth: 0, flex: '1 1 300px', maxWidth: 460 }}>
            <tbody>
              {([['Agency Name:', AGENCY], ['Shift:', d.shiftLabel], ['Date:', d.dateLabel], ['Site:', d.siteName]] as const).map(([l, v]) => (
                <tr key={l}><td style={{ ...head, textAlign: 'left', width: 120, fontSize: 13, textTransform: 'none' }}>{l}</td><td style={{ ...cell, fontWeight: 700, fontSize: 15 }}>{v}</td></tr>
              ))}
            </tbody>
          </table>
          <div style={{ flex: '1 1 220px', border: '1px solid #8a93a3', background: '#fdecec', color: '#a40000', fontWeight: 700, display: 'grid', placeItems: 'center', textAlign: 'center', padding: 12 }}>
            PLEASE SIGN IN AND OUT.<br />RECENT CASES HAVE CAUSED PAYMENT ISSUES.
          </div>
        </div>
        <div className="tablewrap" style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 1000, fontVariantNumeric: 'tabular-nums' }}>
            <thead><tr>
              {['#', 'Name', 'Weeks worked', 'Admin use only', 'Badge number', 'Work area', 'Shift', 'Walk / cycle / car / passenger / taxi / other', 'Registration / make / model', 'Signature in', 'Time in', 'Signature out', 'Time out', 'Break'].map((h) => <th key={h} style={head}>{h}</th>)}
            </tr></thead>
            <tbody>
              {d.rows.map((r, i) => {
                const star = r.edited ? '*' : '';
                return (
                  <tr key={r.key}>
                    <td style={cell}>{i + 1}</td>
                    <td style={{ ...cell, textAlign: 'left', fontWeight: 700, fontSize: 14 }}>{r.name}</td>
                    <td style={cell}>{r.weeks}</td>
                    <td style={cell}></td>
                    <td style={cell}></td>
                    <td style={{ ...cell, background: '#ffff9e', fontSize: 11 }}>{r.workArea}</td>
                    <td style={cell}>{rowShift}</td>
                    <td style={cell}>{r.travel}</td>
                    <td style={cell}>{r.vehicle}</td>
                    <td style={cell}>{sig(r.inSig)}</td>
                    <td style={cell}>{r.inAt ? clock(r.inAt) + star : ''}</td>
                    <td style={cell}>{sig(r.outSig)}</td>
                    <td style={cell}>{r.outAt ? clock(r.outAt) + star : ''}</td>
                    <td style={cell}>{r.breakMins != null ? `${r.breakMins}m${star}` : ''}</td>
                  </tr>
                );
              })}
              {!d.rows.length && <tr><td colSpan={14} style={{ ...cell, textAlign: 'left' }}>Nobody is booked on this shift yet.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="note" style={{ marginTop: 8 }}>Filled in by ShiftReady ({AGENCY}). Signatures and times recorded on site at sign in and sign out.{edited ? ` * Time or break corrected by ${AGENCY}.` : ''}{d.removed.length ? ` ${d.removed.length} taken off as not coming (not on the client’s sheet).` : ''}</p>
      </section>
    </>
  );
}

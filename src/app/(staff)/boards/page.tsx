import Link from 'next/link';
import { requireStaff } from '@/lib/auth';
import { boardUrl, stillOpen } from '@/lib/boards';
import { NewBoard } from './NewBoard';

export const dynamic = 'force-dynamic';

type Row = { id: string; slug: string; title: string; active: boolean; updated_at: string; board_shifts: { shifts: { shift_date: string; start_time: string; status: string } | null }[] | null };

export default async function BoardsPage() {
  const { supabase } = await requireStaff();
  const { data, error } = await supabase.from('boards').select('id,slug,title,active,updated_at,board_shifts(shifts(shift_date,start_time,status))').order('active', { ascending: false }).order('updated_at', { ascending: false });
  const boards = (data ?? []) as unknown as Row[];
  return (
    <>
      <section className="panel">
        <h1>Shift boards</h1>
        <p className="lede">One short link that shows a set of shifts, e.g. all of today’s Coventry shifts. Text it in one bulk text instead of one text per shift. Temps tap <b>I want this one</b>, check the details and go under <b>Interested</b> on that shift. Nobody is booked until you ring them and confirm.</p>
        {error && <p className="alert">Run <b>supabase/2026-12-03-shift-boards.sql</b> in Supabase (SQL Editor) to switch this on.</p>}
        <NewBoard />
      </section>
      <section className="panel">
        <h2 style={{ marginTop: 0 }}>Your boards</h2>
        {!boards.length && <p className="note">No boards yet. Create one above, e.g. “Coventry”.</p>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 14 }}>
          {boards.map((b) => {
            const live = (b.board_shifts ?? []).filter((r) => r.shifts && stillOpen(r.shifts)).length;
            return (
              <Link key={b.id} href={`/boards/${b.id}`} className="jobcard">
                <span className="jobcard-top"><b>{b.title}</b><span className={`pill ${!b.active ? 'mute' : live ? 'ok' : 'warn'}`}>{!b.active ? 'Closed' : live ? `${live} shift${live === 1 ? '' : 's'} showing` : 'No shifts showing'}</span></span>
                <span className="note mono">{boardUrl(b.slug).replace(/^https?:\/\//, '')}</span>
              </Link>
            );
          })}
        </div>
      </section>
    </>
  );
}

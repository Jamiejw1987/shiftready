import { notFound } from 'next/navigation';
import { createAdminClient } from '@/lib/supabase/admin';
import { boardShifts } from '@/lib/boards';
import { fmtDate, hhmm } from '@/lib/format';
import { BoardView, type CardShift } from './BoardView';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Shifts | Staff Selection UK', robots: { index: false, follow: false } };

const CODE = /^[A-Za-z0-9-]{3,31}$/;

/**
 * A shift board. /v/<code> is a temp's own link (from a bulk text with {board}); /v/<slug> is the board's
 * plain link, which asks for their mobile number before they can pick.
 */
export default async function BoardPage({ params }: { params: { code: string } }) {
  if (!CODE.test(params.code)) notFound();
  const db = createAdminClient();

  let boardId: string | null = null;
  type Temp = { id: string; first_name: string; last_name: string; status: string };
  let temp: Temp | null = null;
  const { data: link } = await db.from('board_links').select('code,board_id,opened_at,temps(id,first_name,last_name,status)').eq('code', params.code).maybeSingle();
  if (link) {
    boardId = link.board_id;
    temp = link.temps as unknown as Temp | null;
    if (!link.opened_at) await db.from('board_links').update({ opened_at: new Date().toISOString() }).eq('code', link.code);
  } else {
    const { data: b } = await db.from('boards').select('id').eq('slug', params.code.toLowerCase()).maybeSingle();
    if (!b) notFound();
    boardId = b.id;
  }
  const { data: board } = await db.from('boards').select('id,slug,title,intro,active').eq('id', boardId).maybeSingle();
  if (!board) notFound();

  const shifts = board.active ? await boardShifts(db, board.id) : [];
  // This temp's own picks and bookings, so the page shows where they stand.
  const mine = new Map<string, string>();
  const busyDays = new Set<string>();
  if (temp && shifts.length) {
    const { data: offers } = await db.from('offers').select('shift_id,status,decline_reason').eq('temp_id', temp.id).in('shift_id', shifts.map((s) => s.id));
    for (const o of offers ?? []) mine.set(o.shift_id, o.status === 'declined' && (o.decline_reason === 'Removed by office' || o.decline_reason === 'Passed over by office') ? 'closed' : o.status);
    // Any shift they hold that day, on this board or not, means they can't pick another that day.
    const dates = [...new Set(shifts.map((s) => s.shift_date))];
    const { data: held } = await db.from('offers').select('shifts!inner(shift_date,status)').eq('temp_id', temp.id).in('status', ['accepted', 'interested']).in('shifts.shift_date', dates).neq('shifts.status', 'cancelled');
    for (const h of held ?? []) busyDays.add((h.shifts as unknown as { shift_date: string }).shift_date);
  }

  const cards: CardShift[] = shifts.map((s) => ({
    id: s.id, client: s.client, logo: s.logo, site: s.site, postcode: s.site_postcode, date: s.shift_date, dateLabel: fmtDate(s.shift_date),
    time: `${hhmm(s.start_time)} to ${hhmm(s.end_time)}`, pay: `£${s.pay_rate.toFixed(2)}`, role: s.job_type, ppe: s.ppe,
    left: Math.max(0, s.heads - s.filled), mine: mine.get(s.id) ?? null,
  }));

  return (
    <BoardView
      code={params.code}
      boardSlug={board.slug}
      title={board.title}
      intro={board.intro}
      closed={!board.active}
      first={temp?.first_name ?? null}
      fullName={temp ? `${temp.first_name} ${temp.last_name}` : null}
      tempActive={temp ? temp.status === 'active' : true}
      personal={!!temp}
      busyDays={[...busyDays]}
      shifts={cards}
    />
  );
}

import { NextResponse, type NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { pushAdmins } from '@/lib/push';
import { weeklyFillMessage } from '@/lib/fillPush';

/** Runs Monday mornings (see vercel.json): pushes last week's fill rate against the week before, with drops and lifts. */
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`)
    return new NextResponse('Forbidden', { status: 403 });
  const db = createAdminClient();
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const msg = await weeklyFillMessage(db, today);
  const sent = await pushAdmins(db, 'report', { ...msg, tag: `fill-week-${today}` });
  return NextResponse.json({ ok: true, sent, ...msg });
}

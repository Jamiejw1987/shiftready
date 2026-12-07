import { NextResponse, type NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { pushAdmins } from '@/lib/push';
import { dailyFillMessage } from '@/lib/fillPush';

/** Runs every evening (see vercel.json): pushes today's fill rate by consultant to admins' phones. */
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`)
    return new NextResponse('Forbidden', { status: 403 });
  const db = createAdminClient();
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const msg = await dailyFillMessage(db, today);
  const sent = await pushAdmins(db, 'report', { ...msg, tag: `fill-${today}` });
  return NextResponse.json({ ok: true, sent, ...msg });
}

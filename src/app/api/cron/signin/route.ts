import { NextResponse, type NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { runSignin } from '@/lib/signinSheet';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Called every 10 minutes by the database (pg_cron). Sign-in sheets for sites that have them switched on:
 * - 2 hours before a shift starts: the pre-alert sheet with everyone booked goes to the client.
 * - Once everyone who signed in on the tablet has signed out (or 3 hours after the end): the completed sheet goes.
 */
export async function GET(req: NextRequest) {
  const db = createAdminClient();
  const bearer = process.env.CRON_SECRET && req.headers.get('authorization') === `Bearer ${process.env.CRON_SECRET}`;
  const key = req.headers.get('x-cron-key');
  let allowed = !!bearer;
  if (!allowed && key) {
    const { data } = await db.from('app_secrets').select('value').eq('name', 'cron_key').maybeSingle();
    allowed = !!data?.value && data.value === key;
  }
  if (!allowed) return new NextResponse('Forbidden', { status: 403 });
  try {
    return NextResponse.json({ ok: true, ...(await runSignin(db)) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}

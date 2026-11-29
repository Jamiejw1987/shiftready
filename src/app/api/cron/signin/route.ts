import { NextResponse, type NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { runMissingAlerts } from '@/lib/signinSheet';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Called every 5 minutes by the database (pg_cron). Admin phone alert, once per sign-in sheet shift,
 * 15 minutes after it starts: who's signed in and who's missing. Nothing is ever sent to clients from here.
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
    return NextResponse.json({ ok: true, ...(await runMissingAlerts(db)) });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }
}

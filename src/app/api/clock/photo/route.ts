import { NextResponse, type NextRequest } from 'next/server';
import { requireStaff } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { photoUrl } from '@/lib/clock';

export const dynamic = 'force-dynamic';

/** Opens a clock-in selfie (office only): ?entry=<id>&which=in|out, or ?pending=<id>. */
export async function GET(req: NextRequest) {
  const { supabase } = await requireStaff();
  const q = req.nextUrl.searchParams;
  const id = q.get('entry') ?? q.get('pending') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse('Bad request', { status: 400 });
  let path: string | null = null;
  if (q.get('pending')) {
    const { data } = await supabase.from('clock_pending').select('photo').eq('id', id).maybeSingle();
    path = data?.photo ?? null;
  } else {
    const { data } = await supabase.from('signin_entries').select('in_photo,out_photo').eq('id', id).maybeSingle();
    path = (q.get('which') === 'out' ? data?.out_photo : data?.in_photo) ?? null;
  }
  const url = await photoUrl(createAdminClient(), path);
  return url ? NextResponse.redirect(url) : new NextResponse('No photo', { status: 404 });
}

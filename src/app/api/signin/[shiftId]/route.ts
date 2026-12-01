import { NextResponse, type NextRequest } from 'next/server';
import { requireStaff } from '@/lib/auth';
import { createAdminClient } from '@/lib/supabase/admin';
import { loadSheet, sheetPdf, sheetXlsx, fileBase } from '@/lib/signinSheet';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** The shift's sign-in sheet as it stands now. ?f=xlsx for Excel, otherwise PDF. Office only. */
export async function GET(req: NextRequest, { params }: { params: { shiftId: string } }) {
  const { supabase } = await requireStaff();
  const { data: ok } = await supabase.from('shifts').select('id').eq('id', params.shiftId).maybeSingle();
  if (!ok) return new NextResponse('Not found', { status: 404 });
  const d = await loadSheet(createAdminClient(), params.shiftId);
  if (!d) return new NextResponse('Not found', { status: 404 });
  const done = d.rows.some((r) => r.inAt);
  const base = fileBase(d, done ? 'final' : 'prealert').replace(/[^\w .()-]+/g, '');
  if (req.nextUrl.searchParams.get('f') === 'xlsx') {
    return new NextResponse(await sheetXlsx(d), { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${base}.xlsx"`, 'Cache-Control': 'no-store' } });
  }
  return new NextResponse(Buffer.from(await sheetPdf(d)), { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `${req.nextUrl.searchParams.get('dl') ? 'attachment' : 'inline'}; filename="${base}.pdf"`, 'Cache-Control': 'no-store' } });
}

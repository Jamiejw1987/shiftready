import { NextResponse, type NextRequest } from 'next/server';
import { requireStaff } from '@/lib/auth';
import { posterPdf } from '@/lib/clockPoster';

export const dynamic = 'force-dynamic';

/** A site's QR clock-in poster as a PDF, to print or check before emailing. */
export async function GET(_req: NextRequest, { params }: { params: { poolId: string } }) {
  const { supabase } = await requireStaff();
  const { data: p } = await supabase.from('pools').select('client,site,clock_code,clock_label,signin_name').eq('id', params.poolId).maybeSingle();
  if (!p?.clock_code) return new NextResponse('No QR code for this site yet', { status: 404 });
  const label = p.clock_label || p.signin_name || `${p.client} ${p.site}`;
  const pdf = await posterPdf({ code: p.clock_code, label });
  return new NextResponse(Buffer.from(pdf), {
    headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="Clock-in poster - ${label.replace(/[\\/:*?"<>|]/g, '-')}.pdf"`, 'Cache-Control': 'no-store' },
  });
}

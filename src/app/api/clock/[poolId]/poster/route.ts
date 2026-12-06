import { NextResponse, type NextRequest } from 'next/server';
import { requireStaff } from '@/lib/auth';
import { posterPdf } from '@/lib/clockPoster';

export const dynamic = 'force-dynamic';

/** A site's QR clock-in poster as a PDF, to print or check before emailing. */
export async function GET(req: NextRequest, { params }: { params: { poolId: string } }) {
  const { supabase } = await requireStaff();
  const { data: p } = await supabase.from('pools').select('client,site,clock_code,clock_label,signin_name').eq('id', params.poolId).maybeSingle();
  if (!p) return new NextResponse('Site not found', { status: 404 });
  // ?preview=1&label=…: see the poster with the name as typed, before saving or turning QR clock-in on.
  const preview = req.nextUrl.searchParams.get('preview') === '1';
  if (!p.clock_code && !preview) return new NextResponse('No QR code for this site yet', { status: 404 });
  const typed = (req.nextUrl.searchParams.get('label') ?? '').trim().slice(0, 60);
  const label = (preview && typed) || p.clock_label || p.signin_name || `${p.client} ${p.site}`;
  const pdf = await posterPdf({ code: p.clock_code || 'PREVIEW', label, sample: !p.clock_code });
  return new NextResponse(Buffer.from(pdf), {
    headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${preview ? 'Preview - ' : ''}Clock-in poster - ${label.replace(/[\\/:*?"<>|]/g, '-')}.pdf"`, 'Cache-Control': 'no-store' },
  });
}

import { NextResponse, type NextRequest } from 'next/server';
import { requireStaff } from '@/lib/auth';
import { buildTimesheet, timesheetPdf, timesheetXlsx, timesheetName } from '@/lib/hours';
import { mondayOf } from '@/lib/poolWeek';

export const dynamic = 'force-dynamic';

/** The standard Staff Selection UK weekly timesheet for one site, as PDF or Excel. */
export async function GET(req: NextRequest) {
  const { supabase } = await requireStaff();
  const site = req.nextUrl.searchParams.get('site') ?? '';
  const w = req.nextUrl.searchParams.get('w') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(site) || !/^\d{4}-\d{2}-\d{2}$/.test(w)) return new NextResponse('Bad request', { status: 400 });
  const t = await buildTimesheet(supabase, site, mondayOf(w));
  if (!t) return new NextResponse('Not found', { status: 404 });
  const xlsx = req.nextUrl.searchParams.get('f') === 'xlsx';
  const body = xlsx ? await timesheetXlsx(t) : Buffer.from(await timesheetPdf(t));
  return new NextResponse(body, { headers: {
    'Content-Type': xlsx ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf',
    'Content-Disposition': `${xlsx ? 'attachment' : 'inline'}; filename="${timesheetName(t)}.${xlsx ? 'xlsx' : 'pdf'}"`, 'Cache-Control': 'no-store',
  } });
}

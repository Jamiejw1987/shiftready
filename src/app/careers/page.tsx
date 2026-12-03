import { createAdminClient } from '@/lib/supabase/admin';
import { publicJobs, referrer } from '@/lib/publicJobs';
import { appUrl } from '@/lib/texts';
import { CareersView } from './CareersView';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Temp jobs | Staff Selection UK',
  description: 'Temporary warehouse, production and driving jobs with Staff Selection UK. Apply in a minute and get shifts sent to your phone.',
  alternates: { canonical: `${appUrl()}/careers` },
};

export default async function Careers({ searchParams }: { searchParams: { ref?: string; q?: string; town?: string } }) {
  const db = createAdminClient();
  const [all, ref] = await Promise.all([publicJobs(db), referrer(db, searchParams.ref)]);
  return <CareersView all={all} referred={ref} searchParams={searchParams} />;
}

import { notFound } from 'next/navigation';
import { createAdminClient } from '@/lib/supabase/admin';
import { publicJob, referrer } from '@/lib/publicJobs';
import { appUrl } from '@/lib/texts';
import { AdvertView } from './AdvertView';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: { id: string } }) {
  const j = await publicJob(createAdminClient(), params.id);
  if (!j) return { title: 'Job not found | Staff Selection UK' };
  return {
    title: `${j.role}${j.town ? `, ${j.town}` : ''} | Staff Selection UK`,
    description: j.advert.slice(0, 155),
    alternates: { canonical: `${appUrl()}/careers/${j.id}` },
  };
}

export default async function JobAdvert({ params, searchParams }: { params: { id: string }; searchParams: { ref?: string } }) {
  const db = createAdminClient();
  const j = await publicJob(db, params.id);
  if (!j) notFound();
  const ref = await referrer(db, searchParams.ref);
  return <AdvertView j={j} refId={ref?.id ?? null} referrer={ref?.first ?? null} />;
}

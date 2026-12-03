import type { MetadataRoute } from 'next';
import { appUrl } from '@/lib/texts';
import { createAdminClient } from '@/lib/supabase/admin';
import { publicJobs } from '@/lib/publicJobs';

export const dynamic = 'force-dynamic';

/** The jobs page and every job on it, so Google finds new jobs quickly. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const jobs = await publicJobs(createAdminClient()).catch(() => []);
  return [
    { url: `${appUrl()}/careers`, changeFrequency: 'daily', priority: 1 },
    ...jobs.map((j) => ({ url: `${appUrl()}/careers/${j.id}`, lastModified: j.publishedAt, changeFrequency: 'daily' as const, priority: 0.8 })),
  ];
}

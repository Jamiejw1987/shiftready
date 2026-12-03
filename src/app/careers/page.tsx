import Link from 'next/link';
import { Logo } from '@/components/Logo';
import { createAdminClient } from '@/lib/supabase/admin';
import { publicJobs, referrer } from '@/lib/publicJobs';
import { appUrl } from '@/lib/texts';
import css from './careers.module.css';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Temp jobs | Staff Selection UK',
  description: 'Temporary warehouse, production and driving jobs with Staff Selection UK. Apply in a minute and get shifts sent to your phone.',
  alternates: { canonical: `${appUrl()}/careers` },
};

export default async function Careers({ searchParams }: { searchParams: { ref?: string } }) {
  const db = createAdminClient();
  const jobs = await publicJobs(db);
  const ref = await referrer(db, searchParams.ref);
  return (
    <main className={css.page}>
      <header className={css.head}><div className={css.wrap}><Logo small /><h1 className={css.title}>Temp jobs</h1><p className={css.sub}>{ref ? `${ref.first} thought you might like to work with us. ` : ''}Apply in a minute. We text you a link to register, then send shifts straight to your phone.</p></div></header>
      <div className={css.wrap} style={{ paddingTop: 18, paddingBottom: 40 }}>
        {!jobs.length && <p className={css.card}>No jobs listed right now. You can still <Link href={`/join${ref ? '?from=referral' : ''}`}>register with us</Link> and we’ll text you shifts as they come in.</p>}
        <div className={css.list}>
          {jobs.map((j) => (
            <Link key={j.id} href={`/careers/${j.id}${ref ? `?ref=${ref.id}` : ''}`} className={`${css.card} ${css.cardLink}`}>
              <h2 className={css.role}>{j.role}</h2>
              <span className={css.meta}>{[j.town, j.client].filter(Boolean).join(' · ')}</span>
              <span className={css.facts}>
                {j.pay != null && <b>£{j.pay.toFixed(2)}/hr</b>}
                {j.pattern && <span>{j.pattern}</span>}
              </span>
              <span className={css.go}>View and apply →</span>
            </Link>
          ))}
        </div>
      </div>
    </main>
  );
}

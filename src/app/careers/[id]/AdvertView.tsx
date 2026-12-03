import Link from 'next/link';
import { Logo } from '@/components/Logo';
import { jobPostingLd, type PublicJob } from '@/lib/publicJobs';
import { ApplyForm } from './ApplyForm';
import { ShareJob } from '@/components/ShareJob';
import { appUrl } from '@/lib/texts';
import css from '../careers.module.css';

const day = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/London' });

/** One job's advert with the apply form, as people see it. */
export function AdvertView({ j, refId = null, referrer = null }: { j: PublicJob; refId?: string | null; referrer?: string | null }) {
  return (
    <main className={css.page}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jobPostingLd(j) }} />
      <header className={css.head}><div className={`${css.wrap} ${css.topbar}`}>
          <Link href={`/careers${refId ? `?ref=${refId}` : ''}`} className={css.home}><Logo small /></Link>
          <Link href={`/join${refId ? '?from=referral' : ''}`} className={css.topBtn}>Register</Link>
        </div><div className={css.wrap}>
        <Link href={`/careers${refId ? `?ref=${refId}` : ''}`} className={css.back}>← All jobs</Link>
        <h1 className={css.title}>{j.role}</h1>
        <p className={css.sub}>{[j.town, j.client].filter(Boolean).join(' · ')}{j.pay != null ? ` · £${j.pay.toFixed(2)} an hour` : ''}</p>
      </div></header>
      <div className={css.wrap} style={{ paddingTop: 18, paddingBottom: 40 }}>
        <div className={css.cols}>
          <section className={css.card}>
            <span className={css.tags}>
              {j.pay != null && <span className={`${css.tag} ${css.tagPay}`}>£{j.pay.toFixed(2)} an hour</span>}
              <span className={css.tag}>Temporary</span>
              {j.town && <span className={css.tag}>{j.town}</span>}
            </span>
            <dl className={css.kv}>
              {j.pay != null && <><dt>Pay</dt><dd>£{j.pay.toFixed(2)} an hour</dd></>}
              {j.pattern && <><dt>Shifts</dt><dd>{j.pattern}</dd></>}
              {j.town && <><dt>Where</dt><dd>{j.town}{j.postcode ? `, ${j.postcode}` : ''}</dd></>}
              {j.startDate && <><dt>Starts</dt><dd>{day(j.startDate)}</dd></>}
              {j.requirements && <><dt>You’ll need</dt><dd>{j.requirements}</dd></>}
            </dl>
            <h2 className={css.h2}>About the job</h2>
            <p className={css.advert}>{j.advert}</p>
          </section>
          <div className={css.side}>
            {referrer && <p className={css.ok} style={{ background: 'var(--blue-soft)', color: 'var(--blue-deep)' }}>{referrer} thought you might like this job.</p>}
            <ApplyForm jobId={j.id} role={j.role} refId={refId} />
            <section className={css.card}>
              <h2 className={css.h2}>Know someone who wants work?</h2>
              <ShareJob url={`${appUrl()}/careers/${j.id}${refId ? `?ref=${refId}` : ''}`} text={`${j.role}${j.town ? ` in ${j.town}` : ''}${j.pay != null ? `, £${j.pay.toFixed(2)}/hr` : ''} with Staff Selection UK`} />
            </section>
          </div>
        </div>
      </div>
      <footer className={css.foot}><div className={css.wrap}>Staff Selection UK · Temp work, shifts sent to your phone · <Link href={`/careers${refId ? `?ref=${refId}` : ''}`}>See all our jobs</Link></div></footer>
    </main>
  );

}

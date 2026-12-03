import Link from 'next/link';
import { Logo } from '@/components/Logo';
import type { PublicJob } from '@/lib/publicJobs';
import css from './careers.module.css';


const ago = (iso: string) => {
  const d = Math.floor((Date.now() - Date.parse(iso)) / 864e5);
  return d <= 0 ? 'Posted today' : d === 1 ? 'Posted yesterday' : d < 30 ? `Posted ${d} days ago` : 'Posted over a month ago';
};

/** The jobs list with search, as people see it. */
export function CareersView({ all, referred: ref, searchParams }: { all: PublicJob[]; referred: { id: string; first: string } | null; searchParams: { q?: string; town?: string } }) {
  const q = (searchParams.q ?? '').trim().toLowerCase();
  const town = (searchParams.town ?? '').trim();
  const towns = [...new Set(all.map((j) => j.town).filter(Boolean) as string[])].sort();
  const jobs = all.filter((j) => (!q || `${j.role} ${j.advert} ${j.pattern ?? ''} ${j.requirements ?? ''}`.toLowerCase().includes(q)) && (!town || (j.town ?? '').toLowerCase() === town.toLowerCase()));
  const keep = ref ? `?ref=${ref.id}` : '';

  return (
    <main className={css.page}>
      <header className={css.head}>
        <div className={`${css.wrap} ${css.topbar}`}>
          <Link href={`/careers${keep}`} className={css.home}><Logo small /></Link>
          <Link href={`/join${ref ? '?from=referral' : ''}`} className={css.topBtn}>Register</Link>
        </div>
        <div className={css.wrap}>
          <h1 className={css.title}>Find temp work near you</h1>
          <p className={css.sub}>{ref ? `${ref.first} thought you might like to work with us. ` : ''}Apply in a minute. We text you a link to register, then send shifts straight to your phone.</p>
          <form className={css.search} action="/careers" role="search">
            {ref && <input type="hidden" name="ref" value={ref.id} />}
            <label className={css.vh} htmlFor="sq">Job title or keyword</label>
            <input id="sq" name="q" defaultValue={searchParams.q ?? ''} placeholder="Job title or keyword" className={css.searchIn} />
            <label className={css.vh} htmlFor="st">Town</label>
            <select id="st" name="town" defaultValue={town} className={css.searchIn}>
              <option value="">All locations</option>
              {towns.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <button className={css.searchBtn}>Search jobs</button>
          </form>
        </div>
      </header>

      <div className={css.wrap} style={{ paddingTop: 22, paddingBottom: 40 }}>
        <p className={css.count}>{jobs.length} job{jobs.length === 1 ? '' : 's'}{town ? ` in ${town}` : ''}{q ? ` matching “${searchParams.q}”` : ''}</p>
        {!jobs.length && <div className={css.card}><p style={{ margin: 0 }}>{all.length ? 'No jobs match that search. ' : 'No jobs listed right now. '}You can still <Link href={`/join${ref ? '?from=referral' : ''}`}>register with us</Link> and we’ll text you shifts as they come in.</p></div>}
        <div className={css.list}>
          {jobs.map((j) => (
            <Link key={j.id} href={`/careers/${j.id}${keep}`} className={`${css.card} ${css.cardLink} ${css.jobRow}`}>
              <div className={css.jobMain}>
                <h2 className={css.role}>{j.role}</h2>
                <span className={css.meta}>
                  {j.town && <span className={css.loc}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></svg>{j.town}</span>}
                  {j.client && <span>{j.client}</span>}
                </span>
                <span className={css.tags}>
                  {j.pay != null && <span className={`${css.tag} ${css.tagPay}`}>£{j.pay.toFixed(2)} an hour</span>}
                  <span className={css.tag}>Temporary</span>
                  {j.pattern && <span className={css.tag}>{j.pattern}</span>}
                </span>
                <span className={css.snippet}>{j.advert.replace(/\s+/g, ' ').slice(0, 140)}{j.advert.length > 140 ? '…' : ''}</span>
              </div>
              <div className={css.jobSide}>
                <span className={css.applyBtn}>View and apply</span>
                <span className={css.posted}>{ago(j.publishedAt)}</span>
              </div>
            </Link>
          ))}
        </div>
      </div>
      <footer className={css.foot}><div className={css.wrap}>Staff Selection UK · Temp work, shifts sent to your phone · <Link href={`/join${ref ? '?from=referral' : ''}`}>Register with us</Link></div></footer>
    </main>
  );
}

/* eslint-disable @next/next/no-img-element */
import Link from 'next/link';
import type { LiveBoardData, LiveShift, LivePerson } from '@/lib/liveBoard';
import { londonToday } from '@/lib/liveBoard';
import { LiveTicker } from './LiveTicker';
import s from './LiveBoard.module.css';

const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const nice = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' }) : '');
const untilLabel = (ms: number) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 60 ? `Starts in ${m} min` : `Starts in ${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };

function verdict(sh: LiveShift): { tone: 'ok' | 'warn' | 'bad' | 'over' | 'muted'; text: string } {
  const req = sh.requested;
  if (sh.phase === 'finished') {
    const worked = sh.tracked ? sh.onSite + sh.signedOut : sh.booked;
    return { tone: 'muted', text: `Finished · ${worked} worked` };
  }
  if (sh.phase === 'live' && sh.tracked) {
    const here = sh.onSite + sh.signedOut;
    if (here > req) return { tone: 'over', text: `${here - req} over · keep or send home?` };
    if (here === req) return { tone: 'ok', text: 'On target' };
    return { tone: here >= req * 0.9 ? 'warn' : 'bad', text: `${req - here} short on site` };
  }
  if (sh.booked >= req) return { tone: 'ok', text: sh.booked > req ? `Fully booked · ${sh.booked - req} spare` : 'Fully booked' };
  return { tone: sh.booked >= req * 0.9 ? 'warn' : 'bad', text: `${req - sh.booked} still to fill` };
}

const STATE_LABEL: Record<LivePerson['state'], string> = { onsite: 'On site', done: 'Signed out', confirmed: 'Confirmed', booked: 'Booked', noshow: 'No-show' };

function Bar({ sh }: { sh: LiveShift }) {
  const here = sh.onSite + sh.signedOut;
  const showSite = sh.phase !== 'upcoming' && sh.tracked;
  const seg = showSite
    ? [{ k: 'onsite', n: here, label: 'On site' }, { k: 'coming', n: Math.max(0, sh.confirmed - here), label: 'Confirmed, not in yet' }, { k: 'booked', n: Math.max(0, sh.booked - Math.max(sh.confirmed, here)), label: 'Booked' }]
    : [{ k: 'coming', n: sh.confirmed, label: 'Confirmed' }, { k: 'booked', n: Math.max(0, sh.booked - sh.confirmed), label: 'Booked, to confirm' }];
  const filled = seg.reduce((a, x) => a + x.n, 0);
  const total = Math.max(sh.requested, filled, 1);
  const gap = Math.max(0, sh.requested - filled);
  return (
    <div className={s.bar} role="img" aria-label={`${filled} of ${sh.requested} requested`}>
      {seg.filter((x) => x.n > 0).map((x) => <span key={x.k} className={s[`seg_${x.k}`]} style={{ flexGrow: x.n }} title={`${x.label}: ${x.n}`} />)}
      {gap > 0 && <span className={s.seg_gap} style={{ flexGrow: gap }} title={`Still to fill: ${gap}`} />}
      <i className={s.target} style={{ left: `${(sh.requested / total) * 100}%` }} aria-hidden="true" />
    </div>
  );
}

function ShiftRow({ sh, now }: { sh: LiveShift; now: number }) {
  const v = verdict(sh);
  const here = sh.onSite + sh.signedOut;
  const overnight = sh.end <= sh.start;
  const isYesterday = sh.date !== londonToday() && sh.phase !== 'upcoming';
  return (
    <article className={`${s.shift} ${s[`phase_${sh.phase}`]}`}>
      <div className={s.when}>
        <div className={s.time}>{sh.start}<span>–</span>{sh.end}</div>
        <div className={s.role}>{sh.role}{overnight ? ' · nights' : ''}{isYesterday ? ' · from last night' : ''}</div>
        <div className={s.phase}>
          {sh.phase === 'live' ? <><span className={s.pulse} aria-hidden="true" />Live now</> : sh.phase === 'upcoming' ? untilLabel(sh.startAt - now) : 'Finished'}
        </div>
      </div>

      <div className={s.mid}>
        <div className={s.nums}>
          <div><b>{sh.requested}</b><span>Requested</span></div>
          <div><b>{sh.booked}</b><span>Booked</span></div>
          <div className={s.hl}><b>{sh.tracked && sh.phase !== 'upcoming' ? here : '–'}</b><span>{sh.phase === 'finished' ? 'Worked' : 'On site'}</span></div>
          {sh.noShows > 0 && <div className={s.bad}><b>{sh.noShows}</b><span>No-show</span></div>}
        </div>
        <Bar sh={sh} />
        <span className={`${s.pill} ${s[`pill_${v.tone}`]}`}>{v.text}</span>
      </div>

      {sh.people.length > 0 && (
        <details className={s.people} open={sh.phase !== 'finished'}>
          <summary>Workers ({sh.people.length})</summary>
          <ul>
            {sh.people.map((p) => (
              <li key={p.key} className={s[`p_${p.state}`]}>
                <span className={s.dot} aria-hidden="true" />
                <span className={s.pname}>{p.name}</span>
                <span className={s.pstate}>{STATE_LABEL[p.state]}{p.inAt ? ` ${clock(p.inAt)}` : ''}{p.outAt ? `–${clock(p.outAt)}` : ''}{p.walkIn ? ' · added on site' : ''}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}

export function LiveBoard({ data, basePath, audience }: { data: LiveBoardData; basePath: string; audience: 'client' | 'staff' }) {
  const today = londonToday();
  const all = data.sites.flatMap((x) => x.shifts);
  const active = all.filter((x) => x.phase !== 'finished');
  const requested = active.reduce((a, x) => a + x.requested, 0);
  const booked = active.reduce((a, x) => a + Math.min(x.booked, x.requested), 0);
  const onSite = all.reduce((a, x) => a + x.onSite, 0);
  const liveNow = all.filter((x) => x.phase === 'live').length;
  const toFill = Math.max(0, requested - booked);
  const link = (d: string) => (d === today ? basePath : `${basePath}?d=${d}`);

  return (
    <div className={s.board}>
      <header className={s.head}>
        <div className={s.brand}>
          <img src="/brand/evri-dhl.jpg" alt="Evri and DHL" className={s.logo} />
          <div>
            <p className={s.eyebrow}>Agency labour · Network view</p>
            <h1 className={s.title}>Live Labour Board</h1>
            <p className={s.sub}>Every Evri and DHL shift supplied by Staff Selection UK, updating as workers book, arrive and sign out.</p>
          </div>
        </div>
        <div className={s.controls}>
          <LiveTicker at={data.generatedAt} />
          <nav className={s.days} aria-label="Day">
            <Link href={link(addDays(data.day, -1))} aria-label="Previous day">‹</Link>
            <Link href={link(today)} aria-current={data.day === today ? 'page' : undefined}>Today</Link>
            <Link href={link(addDays(today, 1))} aria-current={data.day === addDays(today, 1) ? 'page' : undefined}>Tomorrow</Link>
            <Link href={link(addDays(data.day, 1))} aria-label="Next day">›</Link>
          </nav>
        </div>
      </header>
      <div className={s.stripe} aria-hidden="true" />

      <section className={s.kpis} aria-label="Summary">
        <div className={s.kpi}><span>Requested{data.day === today ? ' (open shifts)' : ''}</span><b>{requested}</b><em>{active.length} shift{active.length === 1 ? '' : 's'} across {new Set(active.map((x) => `${x.client}|${x.postcode}`)).size} site{data.sites.length === 1 ? '' : 's'}</em></div>
        <div className={s.kpi}><span>Booked</span><b>{booked}</b><em>{requested ? `${requested - toFill} of ${requested} places` : 'Nothing requested'}</em></div>
        <div className={`${s.kpi} ${s.kpiGreen}`}><span>On site now</span><b>{onSite}</b><em>{liveNow ? `${liveNow} shift${liveNow === 1 ? '' : 's'} running` : 'No shift running'}</em></div>
        <div className={`${s.kpi} ${toFill ? s.kpiRed : ''}`}><span>Still to fill</span><b>{toFill}</b><em>{toFill ? 'We’re working on these' : 'All places covered'}</em></div>
      </section>

      <h2 className={s.dayTitle}>{data.day === today ? 'Today · ' : data.day === addDays(today, 1) ? 'Tomorrow · ' : ''}{nice(data.day)}</h2>

      {data.sites.length === 0 ? (
        <div className={s.empty}><b>No Evri or DHL shifts on this day.</b><span>Shifts appear here as soon as they’re booked{audience === 'staff' ? ' in ShiftReady' : ''}.</span></div>
      ) : (
        <div className={s.sites}>
          {data.sites.map((site) => {
            const req = site.shifts.reduce((a, x) => a + x.requested, 0);
            const bk = site.shifts.reduce((a, x) => a + x.booked, 0);
            return (
              <section key={site.key} className={s.site}>
                <header className={s.siteHead}>
                  <div>
                    <h3>{site.site}</h3>
                    <p>{site.client} · {site.postcode.toUpperCase()}</p>
                  </div>
                  <div className={s.siteTot}><b>{bk}</b>/<span>{req}</span><em>booked</em></div>
                </header>
                {site.shifts.map((sh) => <ShiftRow key={sh.id} sh={sh} now={data.generatedAt} />)}
              </section>
            );
          })}
        </div>
      )}

      <footer className={s.foot}>
        <div className={s.legend}>
          <span><i className={s.seg_onsite} />On site</span>
          <span><i className={s.seg_coming} />Confirmed</span>
          <span><i className={s.seg_booked} />Booked, to confirm</span>
          <span><i className={s.seg_gap} />Still to fill</span>
        </div>
        <p>Supplied and managed by <b>Staff Selection UK</b>. Workers shown by first name and initial. Updates every 20 seconds.</p>
      </footer>
    </div>
  );
}

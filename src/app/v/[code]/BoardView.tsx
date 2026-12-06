'use client';
/* eslint-disable @next/next/no-img-element */
import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Logo } from '@/components/Logo';
import { pickShift, cancelPick, findMe } from './actions';
import { AcceptPromises } from '@/components/AcceptPromises';
import css from './BoardView.module.css';

export type CardShift = {
  id: string; client: string; logo: string | null; site: string; postcode: string; date: string; dateLabel: string;
  time: string; pay: string; role: string; ppe: string[]; left: number; mine: string | null;
};

const longDate = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/London' });
const initials = (n: string) => n.split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
const KEY = (slug: string) => `board:${slug}`;

function ClientLogo({ name, logo, small = false }: { name: string; logo: string | null; small?: boolean }) {
  return (
    <span className={small ? `${css.logo} ${css.logoSm}` : css.logo}>
      {logo ? <img src={logo} alt={`${name} logo`} /> : <span aria-hidden="true">{initials(name)}</span>}
    </span>
  );
}

export function BoardView(p: {
  code: string; boardSlug: string; title: string; intro: string | null; closed: boolean;
  first: string | null; fullName: string | null; tempActive: boolean; personal: boolean; busyDays: string[]; shifts: CardShift[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState<CardShift | null>(null);
  // Can get to the postcode, has boots and hi-vis, understands the no-show rule: all ticked before picking.
  const [promised, setPromised] = useState([false, false, false]);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [mobile, setMobile] = useState('');
  const [needMobile, setNeedMobile] = useState(false);
  const [notReg, setNotReg] = useState(false);

  // Plain link on a phone that's used it before: go straight to their own link.
  useEffect(() => {
    if (p.personal) {
      try { localStorage.setItem(KEY(p.boardSlug), p.code); } catch { /* private mode */ }
      return;
    }
    try { const c = localStorage.getItem(KEY(p.boardSlug)); if (c) router.replace(`/v/${c}`); } catch { /* private mode */ }
  }, [p.personal, p.boardSlug, p.code, router]);

  // Keep places-left fresh while they look.
  useEffect(() => { const t = setInterval(() => router.refresh(), 30000); return () => clearInterval(t); }, [router]);

  // Escape closes the pop-up.
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open]);

  const picked = new Set(p.shifts.filter((s) => s.mine === 'interested' || s.mine === 'accepted').map((s) => s.date));
  const busy = new Set([...p.busyDays, ...picked]);
  const days = [...new Set(p.shifts.map((s) => s.date))];

  function choose(s: CardShift) {
    setErr(''); setMsg(''); setPromised([false, false, false]);
    if (!p.personal) { setNeedMobile(true); setOpen(s); return; }
    setOpen(s);
  }
  function confirm() {
    if (!open || promised.some((t) => !t)) return;
    const s = open;
    start(async () => {
      const r = await pickShift(p.code, s.id);
      setOpen(null);
      if (!r.ok) { setErr(r.error); router.refresh(); return; }
      setMsg(r.status === 'booked' ? `You’re already booked on ${s.client}.` : `Thanks${p.first ? ` ${p.first}` : ''}. You’re down as interested in ${s.client}, ${s.dateLabel} ${s.time}. We’ll ring you to confirm. You’re not booked until then.`);
      router.refresh();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }
  function cancel(s: CardShift) {
    setErr(''); setMsg('');
    start(async () => {
      const r = await cancelPick(p.code, s.id);
      if (!r.ok) setErr(r.error); else setMsg(`Cancelled. You can pick a different shift for ${s.dateLabel} now.`);
      router.refresh();
    });
  }
  function identify() {
    setErr(''); setNotReg(false);
    start(async () => {
      const r = await findMe(p.boardSlug, mobile);
      if (!r.ok) { setErr(r.error); setNotReg(!!('notRegistered' in r && r.notRegistered)); return; }
      try { localStorage.setItem(KEY(p.boardSlug), r.code); } catch { /* private mode */ }
      router.replace(`/v/${r.code}`);
    });
  }

  return (
    <main className={css.page}>
      <header className={css.head}>
        <Logo small />
        {p.first && <p className={css.hi}>Hi {p.first},</p>}
        <h1 className={css.title}>{p.title}</h1>
        {days.length === 1 && <div><span className={css.datePill}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></svg>
          {longDate(days[0])}</span></div>}
        <p className={css.intro}>{p.intro || 'Pick the shift you want. You won’t be booked straight away: we’ll ring you to confirm.'}</p>
      </header>

      <div className={css.body}>
        {msg && <p className={css.ok} role="status">{msg}</p>}
        {err && !open && <p className={css.err} role="alert">{err}{notReg && <> <a href="/join">Register here</a>.</>}</p>}
        {!p.tempActive && <p className={css.err}>Your profile isn’t active at the moment, so you can’t pick shifts. Please call the office.</p>}
        {p.closed && <p className={css.empty}>This list is closed. Keep an eye on your texts for new shifts.</p>}
        {!p.closed && !p.shifts.length && <p className={css.empty}>All the shifts on this list have gone or started. Keep an eye on your texts for new ones.</p>}

        {days.map((d) => (
          <section key={d} className={css.day} aria-label={longDate(d)}>
            {days.length > 1 && <h2 className={css.dayHead}>{longDate(d)}</h2>}
            {p.shifts.filter((s) => s.date === d).map((s) => {
              const isMine = s.mine === 'interested';
              const booked = s.mine === 'accepted';
              const closed = s.mine === 'closed' || s.mine === 'noshow';
              const full = s.left <= 0 && !booked;
              const locked = !isMine && !booked && busy.has(s.date);
              const dim = (full || locked || closed) && !isMine && !booked;
              return (
                <article key={s.id} className={`${css.card} ${isMine || booked ? css.cardMine : ''} ${dim ? css.cardDim : ''}`}>
                  <div className={css.cardTop}>
                    <span className={css.role}>{s.role}</span>
                    <span className={css.left}>{full ? 'No places left' : s.left === 1 ? '1 place left' : `${s.left} places left`}</span>
                  </div>
                  <div className={css.who}>
                    <ClientLogo name={s.client} logo={s.logo} />
                    <h3 className={css.client}>{s.client}</h3>
                  </div>
                  <div className={css.place}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></svg>
                    <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.postcode)}`} target="_blank" rel="noreferrer">{s.postcode}</a>
                  </div>
                  <div className={css.facts}>
                    <div><span>Shift time</span><b>{s.time}</b></div>
                    <div><span>Pay</span><b>{s.pay}/hr</b></div>
                  </div>
                  {booked ? <p className={css.mine}>You’re booked on this shift.</p>
                    : isMine ? <>
                        <p className={css.mine}>
                          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
                          You’re interested. We’ll call you to confirm.</p>
                        <button className={css.linkBtn} disabled={pending} onClick={() => cancel(s)}>Changed your mind? Cancel</button>
                      </>
                    : closed ? <button className={css.off} disabled>Not available</button>
                    : full ? <button className={css.off} disabled>Full</button>
                    : locked ? <button className={css.off} disabled>You’ve already picked a shift this day</button>
                    : <button className={css.want} disabled={pending || !p.tempActive || p.closed} onClick={() => choose(s)}>I want this one</button>}
                </article>
              );
            })}
          </section>
        ))}
        <p className={css.foot}>Questions? Call the office. Staff Selection UK</p>
      </div>

      {open && (
        <div className={css.veil} onClick={(e) => { if (e.target === e.currentTarget) setOpen(null); }}>
          <div className={css.sheet} role="dialog" aria-modal="true" aria-labelledby="pickTitle">
            {needMobile && !p.personal ? <>
              <h2 id="pickTitle" className={css.sheetTitle}>What’s your mobile number?</h2>
              <p className={css.note}>So we know who you are. Use the number you gave us when you registered.</p>
              <label className={css.label} htmlFor="mob">Mobile number</label>
              <input id="mob" className={css.input} type="tel" inputMode="tel" autoComplete="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="07700 900123" />
              {err && <p className={css.err} role="alert">{err}{notReg && <> <a href="/join">Register here</a>.</>}</p>}
              <button className={css.want} disabled={pending || !mobile.trim()} onClick={identify}>{pending ? 'Checking…' : 'Continue'}</button>
              <button className={css.back} onClick={() => setOpen(null)}>Go back</button>
            </> : <>
              <h2 id="pickTitle" className={css.sheetTitle}>Is this the right shift?</h2>
              <div className={css.recap}>
                <div className={css.who}><ClientLogo name={open.client} logo={open.logo} small /><b className={css.recapClient}>{open.client}</b></div>
                <span className={css.recapPlace}>{open.site}, {open.postcode}</span>
                <b>{longDate(open.date)}</b>
                <b>{open.time} · {open.pay}/hr</b>
                {open.ppe.length > 0 && <span className={css.recapPlace}>You’ll need: {open.ppe.join(', ').toLowerCase()}</span>}
              </div>
              {p.fullName && <p className={css.note}>Picking as <b>{p.fullName}</b></p>}
              <p className={css.note}>You’re not booked yet. We’ll ring you to confirm. Before you pick it, please tick to confirm:</p>
              <AcceptPromises postcode={open.postcode} ticked={promised} onChange={setPromised} />
              <button className={css.want} disabled={pending || promised.some((t) => !t)} onClick={confirm}>{pending ? 'Saving…' : promised.some((t) => !t) ? 'Tick all three to continue' : 'Yes, I’m interested'}</button>
              <button className={css.back} disabled={pending} onClick={() => setOpen(null)}>Go back</button>
            </>}
          </div>
        </div>
      )}
    </main>
  );
}

'use client';
import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { FullscreenSign } from '@/components/FullscreenSign';
import { DAY_ONE_POINTS, DAY_ONE_DECLARATION, SOM_CONFIRMATION, type DayOneInput } from '@/lib/dayOneItems';

type R = { ok: boolean; error?: string; message?: string };

/** DHL's day-one sign-off on screen: footwear question, the worker initials points 1 to 4, then both sign. */
export function DayOneForm({ candidate, rep, save }: { candidate: string; rep: string; save: (p: DayOneInput) => Promise<R> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [footwear, setFootwear] = useState<boolean | null>(null);
  const [initials, setInitials] = useState<Record<string, string>>({});
  const [workerSig, setWorkerSig] = useState<string | null>(null);
  const [somSig, setSomSig] = useState<string | null>(null);
  const [repName, setRepName] = useState(rep);
  const [repSig, setRepSig] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [sameForSom, setSameForSom] = useState(true);
  const first = candidate.split(' ')[0];
  // The site rep signs every worker's form: remember their signature on this tablet for the shift.
  const repKey = `shiftready-rep-sig:${repName.trim().toLowerCase()}`;
  useEffect(() => {
    try { const v = sessionStorage.getItem(repKey); if (v) setRepSig(v); } catch { /* private mode */ }
  /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const saveRepSig = (v: string | null) => {
    setRepSig(v);
    try { if (v) sessionStorage.setItem(repKey, v); else sessionStorage.removeItem(repKey); } catch { /* private mode */ }
  };
  const somFinal = sameForSom ? workerSig : somSig;
  const setIni = (n: number, v: string | null) => setInitials((x) => { const y = { ...x }; if (v) y[n] = v; else delete y[n]; return y; });
  const left = [footwear === true, ...[1, 2, 3, 4].map((n) => !!initials[n]), !!workerSig, !!somFinal, !!repName.trim(), !!repSig].filter((x) => !x).length;
  const copyInitials = () => { const v = initials[1]; if (v) setInitials({ 1: v, 2: v, 3: v, 4: v }); };

  if (msg?.ok) return <p className="okmsg">{msg.text}</p>;
  return (
    <div className="form" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <p className="note" style={{ margin: 0 }}>Go through each point with {first} on site. After each one, {first} initials it with their finger. Then you both sign at the bottom.</p>

      <div style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
        <b>Part 2. Is the temporary worker in possession of appropriate safety footwear?</b>
        <div className="btnrow" style={{ marginTop: 8 }}>
          <button type="button" className={`btn small ${footwear === true ? 'blue' : 'ghost'}`} aria-pressed={footwear === true} onClick={() => setFootwear(true)}>Yes</button>
          <button type="button" className={`btn small ${footwear === false ? 'danger' : 'ghost'}`} aria-pressed={footwear === false} onClick={() => setFootwear(false)}>No</button>
        </div>
        {footwear === false && <p className="alert bad" style={{ marginTop: 8 }}>If the temporary worker does not possess appropriate safety footwear they are not authorised to work.</p>}
      </div>

      {DAY_ONE_POINTS.map((p) => (
        <div key={p.n} style={{ borderTop: '1px solid var(--line)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <b>{p.n}. {p.title}{'bullets' in p ? ':' : ''}</b>
          {'bullets' in p && <ul style={{ margin: 0, paddingLeft: 20, fontSize: 14 }}>{p.bullets.map((b) => <li key={b}>{b}</li>)}</ul>}
          <FullscreenSign onChange={(v) => setIni(p.n, v)} value={initials[p.n] ?? null} title={`${candidate}: initial point ${p.n}`} resetKey={`ini-${p.n}`} />
          {p.n === 1 && initials[1] && !(initials[2] && initials[3] && initials[4]) && (
            <button type="button" className="btn blue small" style={{ alignSelf: 'flex-start' }} onClick={copyInitials}>Use these initials for points 2, 3 and 4 too</button>
          )}
        </div>
      ))}

      <div style={{ borderTop: '1px solid var(--line)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <b>Part 3</b>
        <p style={{ margin: 0, fontSize: 14 }}>{DAY_ONE_DECLARATION}</p>
        <FullscreenSign onChange={setWorkerSig} value={workerSig} title={`${candidate}: sign Part 3`} />
      </div>

      <div style={{ borderTop: '1px solid var(--line)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <b>Confirmation of Safe Operating Method Briefings</b>
        <p style={{ margin: 0, fontSize: 14 }}>{SOM_CONFIRMATION}</p>
        <label className="chip" style={{ alignSelf: 'flex-start' }}><input type="checkbox" checked={sameForSom} onChange={(e) => setSameForSom(e.target.checked)} /> {first} uses the same signature as Part 3</label>
        {!sameForSom && <FullscreenSign onChange={setSomSig} value={somSig} title={`${candidate}: sign the briefings confirmation`} />}
      </div>

      <div style={{ borderTop: '1px solid var(--line)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <b>Site Representative (Competent Person)</b>
        <div className="f"><label className="l">Name</label><input value={repName} onChange={(e) => setRepName(e.target.value)} /></div>
        <FullscreenSign onChange={saveRepSig} value={repSig} title={`${repName || 'Site representative'}: sign`} resetKey="rep" />
        {repSig && <span className="note">Your signature is remembered on this tablet for the shift, so you won’t need to sign again for the next worker.</span>}
      </div>

      {msg && !msg.ok && <p className="err">{msg.text}</p>}
      <button className="btn blue" disabled={!!left || pending} onClick={() => start(async () => {
        const r = await save({ footwear, initials, repName, workerSig: workerSig!, repSig: repSig!, somSig: somFinal! });
        setMsg({ ok: r.ok, text: r.ok ? r.message ?? 'Saved.' : r.error ?? 'Couldn’t save.' });
        if (r.ok) router.refresh();
      })}>{pending ? 'Saving…' : left ? `${left} still to do` : 'Save day one to their file'}</button>
    </div>
  );
}

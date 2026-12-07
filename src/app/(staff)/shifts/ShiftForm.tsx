'use client';
import { useEffect, useState, useTransition } from 'react';
import { JOB_TYPES, PPE_OPTIONS } from '@/lib/format';
import { createAndSendShift, previewReach, shiftOwners, sitesAtPostcode, activeBoards } from './actions';
import { RecipientPicker, type PickTemp } from '@/components/RecipientPicker';

const tomorrow = () => new Date(Date.now() + 864e5).toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const label = (iso: string) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const weekdaysFrom = (iso: string) => Array.from({ length: 7 }, (_, i) => addDays(iso, i)).filter((x) => ![0, 6].includes(new Date(x + 'T12:00:00Z').getUTCDay()));

type Prefill = { client: string; site: string; sitePostcode: string; date: string; start: string; end: string; jobType: string; duties: string; heads: string };

/** Create a shift. With a requestId it's made from a client's request: filled in from it, one day only. */
export function ShiftForm({ prefill, requestId, boardId }: { prefill?: Prefill; requestId?: string; boardId?: string } = {}) {
  const [pending, start] = useTransition();
  const [f, setF] = useState({
    client: '', site: '', sitePostcode: '', date: tomorrow(), start: '06:00', end: '14:00',
    jobType: 'Warehouse', duties: '', pay: '', heads: '1', radius: '15', ppe: ['Safety boots', 'Hi-vis vest'] as string[],
    ...(prefill ?? {}),
  });
  const [multi, setMulti] = useState(false);
  // How it goes out: texted now, onto a shift board (texted later in one go), or nobody (people added by hand).
  const [outMode, setOutMode] = useState<'text' | 'board' | 'none'>('text');
  const [boards, setBoards] = useState<{ id: string; title: string }[]>([]);
  const [pickBoard, setPickBoard] = useState('');
  useEffect(() => { if (!boardId && !requestId) activeBoards().then((b) => { setBoards(b); if (b.length === 1) setPickBoard(b[0].id); }).catch(() => null); }, [boardId, requestId]);
  const onBoard = boardId ?? (outMode === 'board' ? pickBoard || undefined : undefined);
  const boardMode = !!boardId || outMode === 'board';
  // More times on the same days (e.g. days, afters and nights), board shifts only.
  const [moreTimes, setMoreTimes] = useState<{ start: string; end: string }[]>([]);
  // On a shift board nobody is texted: temps see it when the board is texted.
  const noSend = outMode === 'none' || boardMode;
  const [firstCome, setFirstCome] = useState(false);
  const [signinSheet, setSigninSheet] = useState(false);
  const [days, setDays] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const [reach, setReach] = useState<string>('');
  const [confirming, setConfirming] = useState(false);
  const [temps, setTemps] = useState<PickTemp[]>([]);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  // Whose shift it is: defaults to me, or to whoever usually looks after this client.
  const [owners, setOwners] = useState<Awaited<ReturnType<typeof shiftOwners>> | null>(null);
  const [owner, setOwner] = useState('');
  const [ownerPicked, setOwnerPicked] = useState(false);
  useEffect(() => { shiftOwners().then((o) => { setOwners(o); setOwner((x) => x || o.me); }).catch(() => null); }, []);
  useEffect(() => {
    if (!owners || ownerPicked) return;
    const usual = owners.lastByClient[f.client.trim().toLowerCase()];
    setOwner(usual && owners.staff.some((s) => s.id === usual) ? usual : owners.me);
  }, [f.client, owners, ownerPicked]);
  // Same postcode as a site we already have: ask if it's that site, so the pool and planner don't split
  // (e.g. "Coventry nights" when DHL Coventry is already at CV8 3BB). Days/afters/nights come from the start time.
  const [known, setKnown] = useState<{ client: string; site: string }[]>([]);
  const [differentOk, setDifferentOk] = useState('');
  useEffect(() => {
    const t = setTimeout(() => { sitesAtPostcode(f.sitePostcode).then(setKnown).catch(() => setKnown([])); }, 500);
    return () => clearTimeout(t);
  }, [f.sitePostcode]);
  const norm = (x: string) => x.trim().replace(/\s+/g, ' ').toLowerCase();
  const siteQuestion = !!f.client.trim() && known.length > 0 && !known.some((k) => norm(k.client) === norm(f.client)) && differentOk !== `${norm(f.client)}|${f.sitePostcode}`;
  const going = temps.filter((t) => !excluded.has(t.id)).length;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => { setF({ ...f, [k]: e.target.value }); setConfirming(false); };

  useEffect(() => {
    const t = setTimeout(async () => {
      if (!f.sitePostcode.trim()) { setTemps([]); return setReach(''); }
      const r = await previewReach(f.sitePostcode, f.jobType, parseFloat(f.radius) || 0, requestId, multi ? undefined : { date: f.date, start: f.start, end: f.end }, { date: f.date, start: f.start });
      setTemps(r.ok ? r.temps : []);
      setReach(r.ok ? `${r.count} active temp${r.count === 1 ? '' : 's'} cleared for ${f.jobType} within ${f.radius} miles${r.busy ? ` (${r.busy} left out: already have a shift that day)` : ''}` : r.error);
    }, 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.sitePostcode, f.jobType, f.radius, f.date, f.start, f.end, multi]);

  function send() {
    setErr('');
    if (outMode === 'board' && !pickBoard) return setErr('Pick which shift board to add it to.');
    if (siteQuestion) return setErr(`There’s already a site at ${f.sitePostcode.toUpperCase()}. Answer the question under the postcode first.`);
    if (!noSend && temps.length && !going) return setErr('Everyone is unticked. Tick at least one person, or choose “Don’t send it out”.');
    if (!confirming && !noSend) return setConfirming(true);
    start(async () => {
      const r = await createAndSendShift({ ...f, date: multi && days.length ? days[0] : f.date, pay: parseFloat(f.pay), heads: parseInt(f.heads), radius: parseFloat(f.radius), dates: multi ? days : undefined, noSend, requestId, boardId: onBoard, times: boardMode ? moreTimes : undefined, exclude: [...excluded], firstCome: !requestId && firstCome, signinSheet, forUser: owner || undefined });
      if (r && !r.ok) { setErr(r.error); setConfirming(false); }
    });
  }

  return (
    <section className="panel">
      {boardId ? <h2 style={{ marginTop: 0 }}>Create a new shift for this board</h2> : requestId ? <h2>Create the shift</h2> : <h1>Create shift</h1>}
      <p className="lede">{boardId
        ? 'It goes straight onto this board. Nobody is texted: temps see it when you text the board, and anyone who picks it shows under Interested for you to ring and book.'
        : requestId
        ? 'Filled in from the client’s request. Add the pay rate, check the details and send it. Temps can only say they’re interested: nobody is booked until you confirm them on the board.'
        : 'Offers go by text to active temps cleared for the job type, within the radius of the site.'}</p>
      <div className="form">
        <div className="f w2"><label className="l" htmlFor="client">Client</label><input id="client" type="text" value={f.client} onChange={set('client')} /></div>
        {owners && owners.staff.length > 1 && (
          <div className="f"><label className="l" htmlFor="owner">Whose shift is this?</label>
            <select id="owner" value={owner} onChange={(e) => { setOwner(e.target.value); setOwnerPicked(true); }}>
              {owners.staff.map((s) => <option key={s.id} value={s.id}>{s.name}{s.id === owners.me ? ' (me)' : ''}</option>)}
            </select>
            {owner !== owners.me && <span className="note">Counts as {owners.staff.find((s) => s.id === owner)?.name}’s shift in reports, and booking alerts go to them.</span>}</div>
        )}
        <div className="f"><label className="l" htmlFor="site">Site address</label><input id="site" type="text" placeholder="Unit 4, Euroway Estate" value={f.site} onChange={set('site')} /></div>
        <div className="f"><label className="l" htmlFor="sitePostcode">Site postcode</label><input id="sitePostcode" type="text" value={f.sitePostcode} onChange={set('sitePostcode')} /></div>
        {siteQuestion && (
          <div className="f w4" style={{ background: 'var(--warn-soft)', border: '1px solid var(--warn)', borderRadius: 'var(--r)', padding: 12 }}>
            <b>Is this the same site?</b>
            <span>{f.sitePostcode.toUpperCase()} is already set up as {known.map((k) => `“${k.client}”`).join(' or ')}. If it’s the same place, use that name so its pool, planner row and reports stay together. You don’t need days, afters or nights in the name: ShiftReady works that out from the start time.</span>
            <div className="btnrow">
              {known.map((k) => <button key={k.client} type="button" className="btn blue small" onClick={() => { setF({ ...f, client: k.client, site: f.site.trim() ? f.site : k.site }); setErr(''); }}>Yes, it’s {k.client}</button>)}
              <button type="button" className="btn ghost small" onClick={() => { setDifferentOk(`${norm(f.client)}|${f.sitePostcode}`); setErr(''); }}>No, it’s a different client</button>
            </div>
          </div>
        )}
        <div className="f"><label className="l" htmlFor="date">{multi ? 'First day' : 'Date'}</label><input id="date" type="date" value={f.date} onChange={(e) => { set('date')(e); if (multi) setDays(weekdaysFrom(e.target.value)); }} /></div>
        <div className="f"><label className="l" htmlFor="start">Start</label><input id="start" type="time" value={f.start} onChange={set('start')} /></div>
        <div className="f"><label className="l" htmlFor="end">Finish</label><input id="end" type="time" value={f.end} onChange={set('end')} /></div>
        <div className="f"><label className="l" htmlFor="jobType">Job type</label>
          <select id="jobType" value={f.jobType} onChange={set('jobType')}>{JOB_TYPES.map((t) => <option key={t}>{t}</option>)}</select></div>
        {!requestId && <div className="f w4">
          <label className="chip" style={{ alignSelf: 'flex-start' }}><input type="checkbox" checked={multi} onChange={(e) => { setMulti(e.target.checked); setDays(e.target.checked ? weekdaysFrom(f.date) : []); setConfirming(false); }} /> {boardMode ? 'Same shift on several days (each day is its own shift on the board)' : 'Same shift on several days (one text, temps choose their days)'}</label>
          {multi && (
            <>
              <div className="btnrow" style={{ marginTop: 8 }}>
                <button type="button" className="btn ghost small" onClick={() => setDays(weekdaysFrom(f.date))}>Weekdays</button>
                <button type="button" className="btn ghost small" onClick={() => setDays(Array.from({ length: 7 }, (_, i) => addDays(f.date, i)))}>All 7 days</button>
                {boardMode && <button type="button" className="btn ghost small" onClick={() => setDays(Array.from({ length: 14 }, (_, i) => addDays(f.date, i)))}>2 weeks</button>}
                <button type="button" className="btn ghost small" onClick={() => setDays([])}>Clear</button>
              </div>
              <div className="chips" style={{ marginTop: 8 }}>{Array.from({ length: boardMode ? 14 : 7 }, (_, i) => addDays(f.date, i)).map((x) => (
                <label className="chip" key={x}><input type="checkbox" checked={days.includes(x)} onChange={() => { setDays(days.includes(x) ? days.filter((y) => y !== x) : [...days, x].sort()); setConfirming(false); }} /> {label(x)}</label>
              ))}</div>
            </>
          )}
          {multi && !boardMode && <span className="note">Heads needed is per day. Temps reply with the days they can do, then you book people from the week view.</span>}
        </div>}
        {boardMode && (
          <div className="f w4"><span className="l">More times on the same days</span>
            <span className="note">E.g. afters and nights at the same site. Each day gets a shift at {f.start}–{f.end}{moreTimes.map((t) => ` and ${t.start}–${t.end}`).join('')}.</span>
            {moreTimes.map((t, i) => (
              <div key={i} className="btnrow" style={{ alignItems: 'center' }}>
                <input type="time" aria-label="Start" value={t.start} onChange={(e) => setMoreTimes(moreTimes.map((x, j) => j === i ? { ...x, start: e.target.value } : x))} style={{ maxWidth: 140 }} />
                <span>to</span>
                <input type="time" aria-label="Finish" value={t.end} onChange={(e) => setMoreTimes(moreTimes.map((x, j) => j === i ? { ...x, end: e.target.value } : x))} style={{ maxWidth: 140 }} />
                <button type="button" className="btn ghost small" onClick={() => setMoreTimes(moreTimes.filter((_, j) => j !== i))}>Remove</button>
              </div>
            ))}
            {moreTimes.length < 3 && <button type="button" className="btn ghost small" style={{ alignSelf: 'flex-start' }} onClick={() => setMoreTimes([...moreTimes, moreTimes.length ? { start: '22:00', end: '06:00' } : { start: '14:00', end: '22:00' }])}>+ Add another time</button>}
          </div>
        )}
        <div className="f w4"><label className="l" htmlFor="duties">Duties (one per line)</label><textarea id="duties" value={f.duties} onChange={set('duties')} /></div>
        <div className="f"><label className="l" htmlFor="pay">Pay (£/hr)</label><input id="pay" type="number" step="0.05" min="0" value={f.pay} onChange={set('pay')} /></div>
        <div className="f"><label className="l" htmlFor="heads">Heads needed</label><input id="heads" type="number" min="1" value={f.heads} onChange={set('heads')} /></div>
        <div className="f"><label className="l" htmlFor="radius">Within (miles)</label><input id="radius" type="number" min="1" max="100" value={f.radius} onChange={set('radius')} /></div>
        <div className="f w4"><span className="l">Temp must confirm they have</span>
          <div className="chips">{PPE_OPTIONS.map((p) => (
            <label className="chip" key={p}><input type="checkbox" checked={f.ppe.includes(p)}
              onChange={(e) => setF({ ...f, ppe: e.target.checked ? [...f.ppe, p] : f.ppe.filter((x) => x !== p) })} /> {p}</label>))}</div></div>
      </div>
      <div className="bar">
        <span className="note" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <label className="chip" style={{ alignSelf: 'flex-start' }}><input type="checkbox" checked={signinSheet} onChange={(e) => setSigninSheet(e.target.checked)} /> Include a sign-in sheet (bigger sites: names go on as people are booked, signed in and out on the site tablet)</label>
          {!boardId && !requestId && (
            <span style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span className="l">How should it go out?</span>
              <label className="tick"><input type="radio" name="outMode" checked={outMode === 'text'} onChange={() => { setOutMode('text'); setConfirming(false); }} /> Text it to temps now</label>
              <label className="tick"><input type="radio" name="outMode" checked={outMode === 'board'} onChange={() => { setOutMode('board'); setConfirming(false); }} /> Add to a shift board: nobody is texted, then text the board in one go</label>
              {outMode === 'board' && (boards.length
                ? <select aria-label="Shift board" value={pickBoard} onChange={(e) => setPickBoard(e.target.value)} style={{ maxWidth: 360 }}>
                    <option value="">Choose a board…</option>
                    {boards.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
                  </select>
                : <span className="note">No shift boards yet. Make one under Boards first.</span>)}
              <label className="tick"><input type="radio" name="outMode" checked={outMode === 'none'} onChange={() => { setOutMode('none'); setConfirming(false); }} /> Just create it: I’ll add people myself</label>
            </span>
          )}
          {requestId && <label className="chip" style={{ alignSelf: 'flex-start' }}><input type="checkbox" checked={outMode === 'none'} onChange={(e) => { setOutMode(e.target.checked ? 'none' : 'text'); setConfirming(false); }} /> Don’t send it out: I’ll add people myself</label>}
          {!noSend && !requestId && !multi && <label className="chip" style={{ alignSelf: 'flex-start' }}><input type="checkbox" checked={firstCome} onChange={(e) => setFirstCome(e.target.checked)} /> Urgent: let temps book themselves (first to accept gets it)</label>}
          {!noSend && !requestId && !multi && <span className="note">{firstCome ? 'Temps who accept are booked straight away.' : 'Temps who say yes show as Interested. You call them, then book them on and they get a text to confirm.'}</span>}
          {!noSend && reach}
        </span>
        <div className="btnrow" style={{ alignItems: 'center' }}>
          {err && <p className="err">{err}</p>}
          {confirming && <button className="btn ghost" onClick={() => setConfirming(false)}>Back</button>}
          <button className="btn blue" disabled={pending || (multi && !days.length)} onClick={send}>{pending ? (noSend ? 'Creating…' : 'Sending…') : boardMode ? (() => { const n = (multi ? days.length : 1) * (1 + moreTimes.length); return n > 1 ? `Create ${n} shifts and add to board` : 'Create and add to board'; })() : noSend ? (multi ? `Create ${days.length}-day shift` : 'Create shift') : confirming ? `Confirm and text ${going} ${going === 1 ? 'person' : 'people'}` : multi ? `Send ${days.length}-day shift offer` : 'Send shift offer'}</button>
        </div>
      </div>
      {!noSend && temps.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <span className="l">Who it goes to</span>
          <RecipientPicker temps={temps} excluded={excluded} setExcluded={(x) => { setExcluded(x); setConfirming(false); }} startOpen={confirming} key={confirming ? 'c' : 'n'} />
          <p className="note" style={{ margin: '6px 0 0' }}>Nearest first. Untick anyone who shouldn’t get this one. Anyone already booked elsewhere at the same time is skipped automatically.</p>
        </div>
      )}
    </section>
  );
}

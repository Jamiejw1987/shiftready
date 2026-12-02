'use client';
import { useMemo, useState } from 'react';
import { TempLink } from './TempLink';

export type PickTemp = {
  id: string; name: string; miles: number; leftOut?: boolean; worked?: number; offers?: number; replied?: boolean;
  /** Pattern of their most recent shift (last 3 weeks), and whether it's different from this one. */
  lastType?: 'Days' | 'Afters' | 'Nights'; otherShift?: boolean;
};

/**
 * "Who it goes to": the temps a shift offer would be sent to, nearest first, each with a tick.
 * Untick anyone who shouldn't get it. `excluded` holds the unticked temps.
 */
export function RecipientPicker({ temps, excluded, setExcluded, startOpen = false }: {
  temps: PickTemp[]; excluded: Set<string>; setExcluded: (s: Set<string>) => void; startOpen?: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const [q, setQ] = useState('');
  const going = temps.filter((t) => !excluded.has(t.id)).length;
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? temps.filter((t) => t.name.toLowerCase().includes(s)) : temps;
  }, [q, temps]);
  if (!temps.length) return null;

  const toggle = (id: string) => {
    const next = new Set(excluded);
    if (next.has(id)) next.delete(id); else next.add(id);
    setExcluded(next);
  };
  // Never worked for us / never replied to a shift text: the people who cost texts and don't respond.
  const never = temps.filter((t) => t.worked === 0);
  const silent = temps.filter((t) => !t.replied && (t.offers ?? 0) > 0);
  // Last worked a different pattern (e.g. on nights, and this is a days shift).
  const other = temps.filter((t) => t.otherShift);
  const untick = (list: PickTemp[]) => { const next = new Set(excluded); list.forEach((t) => next.add(t.id)); setExcluded(next); };
  const setAll = (on: boolean) => {
    const next = new Set(excluded);
    for (const t of shown) if (on) next.delete(t.id); else next.add(t.id);
    setExcluded(next);
  };

  return (
    <div className="pick">
      <button type="button" className="pick-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span><b>{going}</b> of {temps.length} ticked{excluded.size ? ` · ${temps.length - going} left out` : ''}</span>
        <span className="pick-toggle">{open ? 'Hide names' : 'See names'}</span>
      </button>
      {open && (
        <>
          <div className="pick-tools">
            {temps.length > 8 && <input type="search" placeholder="Find a name" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />}
            <div className="btnrow">
              <button type="button" className="btn ghost small" onClick={() => setAll(true)}>Tick all{q ? ' shown' : ''}</button>
              <button type="button" className="btn ghost small" onClick={() => setAll(false)}>Untick all{q ? ' shown' : ''}</button>
              {never.length > 0 && <button type="button" className="btn ghost small" onClick={() => untick(never)}>Untick never worked for us ({never.length})</button>}
              {silent.length > 0 && <button type="button" className="btn ghost small" onClick={() => untick(silent)}>Untick never replied ({silent.length})</button>}
              {other.length > 0 && <button type="button" className="btn ghost small" onClick={() => untick(other)} title="Their last shift (past 3 weeks) was days, afters or nights, different from this one">Untick on a different shift ({other.length})</button>}
            </div>
          </div>
          <ul className="pick-list">
            {shown.map((t) => (
              <li key={t.id}>
                <label className={excluded.has(t.id) ? 'off' : ''}>
                  <input type="checkbox" checked={!excluded.has(t.id)} onChange={() => toggle(t.id)} />
                  <span className="pick-name"><TempLink id={t.id} newTab>{t.name}</TempLink>{t.leftOut && <span className="pill mute" style={{ marginLeft: 6 }}>left out last time</span>}
                    {t.worked != null && (t.worked > 0 ? <span className="pill ok" style={{ marginLeft: 6 }} title="Shifts worked for us">Worked {t.worked}</span>
                      : <span className="pill mute" style={{ marginLeft: 6 }}>Never worked</span>)}
                    {t.replied === false && (t.offers ?? 0) > 0 && <span className="pill warn" style={{ marginLeft: 6 }} title={`Sent ${t.offers} shift text${t.offers === 1 ? '' : 's'}, never replied`}>No replies ({t.offers})</span>}
                    {t.lastType && <span className={`pill ${t.otherShift ? 'warn' : 'mute'}`} style={{ marginLeft: 6 }} title="Their most recent shift in the past 3 weeks">On {t.lastType.toLowerCase()}</span>}</span>
                  <span className="pick-mi">{t.miles} mi</span>
                </label>
              </li>
            ))}
            {!shown.length && <li className="note" style={{ padding: 8 }}>Nobody matches that name.</li>}
          </ul>
        </>
      )}
    </div>
  );
}

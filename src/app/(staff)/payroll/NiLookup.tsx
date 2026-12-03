'use client';
import { useState, useTransition } from 'react';
import { lookupNiNumbers, downloadNiNumbers } from './actions';
import type { NiRow } from '@/lib/nilookup';
import { TempLink } from '@/components/TempLink';

const fmtNi = (ni: string) => ni.replace(/^([A-Z]{2})(\d{2})(\d{2})(\d{2})([A-D])$/, '$1 $2 $3 $4 $5');

export function NiLookup() {
  const [text, setText] = useState('');
  const [checked, setChecked] = useState('');
  const [rows, setRows] = useState<NiRow[] | null>(null);
  const [choices, setChoices] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const picked = (r: NiRow, i: number) => (r.status === 'matched' ? r.match : r.options.find((o) => o.id === choices[i]));

  function look() {
    setMsg(null);
    start(async () => {
      const r = await lookupNiNumbers(text);
      if (!r.ok) { setRows(null); return setMsg({ ok: false, text: r.error! }); }
      setRows(r.rows!); setChecked(text); setChoices({});
    });
  }

  /** Tab-separated, so it pastes straight back into Excel as three columns. */
  async function copyAll() {
    if (!rows) return;
    const out = rows.map((r, i) => [r.first, r.last, picked(r, i)?.ni ?? ''].join('\t')).join('\n');
    try { await navigator.clipboard.writeText(out); setMsg({ ok: true, text: 'Copied. Paste it into Excel and it’ll fill First name, Surname and NI number columns.' }); }
    catch { setMsg({ ok: false, text: 'Couldn’t copy. Use Download Excel instead.' }); }
  }

  function download() {
    setMsg(null);
    start(async () => {
      const r = await downloadNiNumbers(checked, choices);
      if (!r.ok) return setMsg({ ok: false, text: r.error! });
      const bytes = Uint8Array.from(atob(r.file!), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const a = document.createElement('a');
      a.href = url; a.download = `ni-numbers-${new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' })}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setMsg({ ok: true, text: 'Downloaded. Keep the file safe and delete it once payroll is done.' });
    });
  }

  const stale = rows && text !== checked;
  const found = rows ? rows.filter((r, i) => picked(r, i)?.ni).length : 0;
  const toCheck = rows ? rows.filter((r, i) => r.status === 'check' && !choices[i]).length : 0;

  return (
    <section className="panel">
      <h2>Find NI numbers</h2>
      <p className="note" style={{ marginTop: 0 }}>Paste first and last names, one person per line (two columns straight from Excel is fine). You get the same list back, in the same order, with each person’s NI number beside them.</p>
      <textarea rows={8} style={{ width: '100%', fontFamily: 'var(--f-mono)' }} placeholder={'John\tSmith\nSarah Jones'} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="btnrow" style={{ marginTop: 12 }}>
        <button className="btn blue" disabled={pending || !text.trim()} onClick={look}>{pending && !rows ? 'Looking up…' : 'Find NI numbers'}</button>
        {rows && !stale && <>
          <button className="btn" disabled={pending} onClick={copyAll}>Copy list</button>
          <button className="btn" disabled={pending} onClick={download}>{pending ? 'Working…' : 'Download Excel'}</button>
        </>}
        {stale && <span className="note">The list has changed. Look it up again.</span>}
      </div>
      {msg && <p className={msg.ok ? 'ok' : 'err'}>{msg.text}</p>}

      {rows && (
        <div style={{ marginTop: 18 }}>
          <p className="note" style={{ marginTop: 0 }}>
            {found} of {rows.length} have an NI number{toCheck > 0 && <> · <b>{toCheck} need you to pick who it is</b></>}
          </p>
          <div className="tablewrap"><table className="cards"><thead><tr><th>First name</th><th>Surname</th><th>NI number</th><th></th></tr></thead><tbody>
            {rows.map((r, i) => {
              const p = picked(r, i);
              return (
                <tr key={i}>
                  <td><b>{r.first}</b></td>
                  <td data-l="Surname"><b>{r.last}</b></td>
                  <td data-l="NI number" className="mono">{p?.ni ? fmtNi(p.ni) : '—'}</td>
                  <td data-l="">
                    {r.status === 'check' ? (
                      <div style={{ display: 'grid', gap: 4 }}>
                        <span className="note" style={{ margin: 0 }}><span className="pill warn">Check</span> {r.reason}</span>
                        <select value={choices[i] ?? ''} onChange={(e) => setChoices({ ...choices, [i]: e.target.value })}>
                          <option value="">Pick who it is…</option>
                          {r.options.map((o) => <option key={o.id} value={o.id}>{o.name}{o.ni ? '' : ' (no NI yet)'}</option>)}
                        </select>
                      </div>
                    ) : p ? (
                      <><TempLink id={p.id} newTab>{p.name}</TempLink>{!p.ni && <> <span className="pill warn">No NI yet</span></>}</>
                    ) : (
                      <span className="pill bad">{r.reason}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody></table></div>
        </div>
      )}
    </section>
  );
}

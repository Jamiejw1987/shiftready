'use client';
import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { updateBoard, setBoardShifts, deleteBoard } from '../actions';

export type PickShift = { id: string; client: string; place: string; date: string; dateLabel: string; time: string; role: string; heads: number; booked: number; interested: number };

export function BoardEditor({ board, shifts, chosen }: { board: { id: string; slug: string; title: string; intro: string; active: boolean }; shifts: PickShift[]; chosen: string[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [f, setF] = useState(board);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set(chosen));
  const [q, setQ] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [sMsg, setSMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [del, setDel] = useState(false);

  const dirty = sel.size !== chosen.length || chosen.some((c) => !sel.has(c));
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    // Searching looks through every upcoming shift; otherwise show the picked ones, or all of them.
    if (t) return shifts.filter((s) => `${s.client} ${s.place} ${s.role} ${s.dateLabel}`.toLowerCase().includes(t));
    return showAll ? shifts : shifts.filter((s) => chosen.includes(s.id) || sel.has(s.id));
  }, [shifts, q, sel, showAll, chosen]);
  const days = [...new Set(shown.map((s) => s.date))];
  const toggle = (id: string) => setSel((x) => { const n = new Set(x); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleDay = (d: string) => setSel((x) => {
    const ids = shown.filter((s) => s.date === d).map((s) => s.id);
    const all = ids.every((i) => x.has(i));
    const n = new Set(x); ids.forEach((i) => (all ? n.delete(i) : n.add(i))); return n;
  });

  return (
    <>
      <section className="panel">
        <h2 style={{ marginTop: 0 }}>Shifts on this board <span className="note">({sel.size} picked)</span></h2>
        <p className="note" style={{ marginTop: 0 }}>Tick the shifts to show. Shifts drop off by themselves once they start or are cancelled, and show as Full once every place is booked.</p>
        <div className="btnrow" style={{ marginBottom: 10 }}>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search client, site, postcode or day" aria-label="Search shifts" style={{ flex: '1 1 260px' }} />
          {!q && <button className="btn ghost small" onClick={() => setShowAll((v) => !v)}>{showAll ? 'Show picked only' : `Show all upcoming shifts (${shifts.length})`}</button>}
        </div>
        {!shown.length && <p className="note">{q ? 'No shifts match.' : 'Nothing picked yet. Press Show all upcoming shifts, or search for a client or postcode.'}</p>}
        {days.map((d) => {
          const dayShifts = shown.filter((s) => s.date === d);
          const allOn = dayShifts.every((s) => sel.has(s.id));
          return (
            <div key={d} style={{ marginBottom: 14 }}>
              <div className="btnrow" style={{ justifyContent: 'space-between', margin: '6px 0' }}>
                <h3 style={{ margin: 0 }}>{dayShifts[0].dateLabel}</h3>
                <button className="btn ghost small" onClick={() => toggleDay(d)}>{allOn ? 'Untick this day' : 'Tick all this day'}</button>
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                {dayShifts.map((s) => (
                  <label key={s.id} className="jobcard" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, cursor: 'pointer', borderColor: sel.has(s.id) ? 'var(--blue)' : undefined }}>
                    <input type="checkbox" checked={sel.has(s.id)} onChange={() => toggle(s.id)} style={{ width: 22, height: 22, flex: 'none' }} />
                    <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                      <b>{s.client} · {s.time}</b>
                      <span className="note">{s.place} · {s.role} · {s.booked}/{s.heads} booked{s.interested ? ` · ${s.interested} interested` : ''}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>
          );
        })}
        {sMsg && <p className={sMsg.ok ? 'okmsg' : 'err'}>{sMsg.text}</p>}
        <div className="btnrow" style={{ justifyContent: 'flex-end' }}>
          {dirty && <button className="btn ghost" disabled={pending} onClick={() => setSel(new Set(chosen))}>Undo changes</button>}
          <button className="btn blue" disabled={pending || !dirty} onClick={() => start(async () => {
            // Keep the order shifts appear in: by day, then time.
            const order = shifts.filter((s) => sel.has(s.id)).map((s) => s.id);
            const r = await setBoardShifts(board.id, [...order, ...[...sel].filter((id) => !order.includes(id))]);
            setSMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
            router.refresh();
          })}>{pending ? 'Saving…' : 'Save shifts'}</button>
        </div>
      </section>

      <section className="panel">
        <h2 style={{ marginTop: 0 }}>Board settings</h2>
        <div className="form">
          <div className="f w2"><label className="l" htmlFor="eTitle">Heading temps see</label><input id="eTitle" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
          <div className="f w2"><label className="l" htmlFor="eSlug">Link name</label><input id="eSlug" value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value })} /></div>
          <div className="f w2"><label className="l" htmlFor="eIntro">Line under the heading</label><input id="eIntro" value={f.intro} onChange={(e) => setF({ ...f, intro: e.target.value })} placeholder="Pick the shift you want. We’ll ring you to confirm." /></div>
          <div className="f w2"><span className="l">Open</span>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44 }}><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Board is open (untick to close it: the link then says the list is closed)</label></div>
        </div>
        {f.slug !== board.slug && <p className="alert" style={{ marginTop: 10 }}>Changing the link name stops the old plain link working. Personal links already texted keep working.</p>}
        {msg && <p className={msg.ok ? 'okmsg' : 'err'} style={{ marginTop: 10 }}>{msg.text}</p>}
        <div className="btnrow" style={{ justifyContent: 'space-between', marginTop: 12 }}>
          {del
            ? <span className="btnrow"><button className="btn small" style={{ background: 'var(--bad)' }} disabled={pending} onClick={() => start(async () => { await deleteBoard(board.id); })}>Yes, delete this board</button><button className="btn ghost small" onClick={() => setDel(false)}>Keep it</button></span>
            : <button className="btn ghost small" onClick={() => setDel(true)}>Delete board</button>}
          <button className="btn blue" disabled={pending} onClick={() => start(async () => {
            const r = await updateBoard(board.id, f);
            setMsg({ ok: r.ok, text: r.ok ? r.message! : r.error! });
            router.refresh();
          })}>{pending ? 'Saving…' : 'Save settings'}</button>
        </div>
      </section>
    </>
  );
}

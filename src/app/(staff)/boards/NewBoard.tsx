'use client';
import { useState, useTransition } from 'react';
import { createBoard } from './actions';

const slugOf = (s: string) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 31);

export function NewBoard() {
  const [pending, start] = useTransition();
  const [f, setF] = useState({ name: '', title: '', slug: '', intro: '' });
  const [slugTouched, setSlugTouched] = useState(false);
  const [err, setErr] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    setF((x) => {
      const n = { ...x, [k]: v };
      if (k === 'name') { if (!slugTouched) n.slug = slugOf(v); if (!x.title || x.title === `Shifts in the ${x.name} area`) n.title = v ? `Shifts in the ${v} area` : ''; }
      return n;
    });
    if (k === 'slug') setSlugTouched(true);
  };
  return (
    <div className="compose" style={{ marginTop: 12 }}>
      <h3 style={{ margin: 0 }}>New board</h3>
      <div className="form">
        <div className="f w2"><label className="l" htmlFor="bName">Area or name</label><input id="bName" value={f.name} onChange={set('name')} placeholder="Coventry" /></div>
        <div className="f w2"><label className="l" htmlFor="bSlug">Link name <span className="note">goes at the end of the link</span></label><input id="bSlug" value={f.slug} onChange={set('slug')} placeholder="coventry" /></div>
        <div className="f w2"><label className="l" htmlFor="bTitle">Heading temps see</label><input id="bTitle" value={f.title} onChange={set('title')} placeholder="Shifts in the Coventry area" /></div>
        <div className="f w2"><label className="l" htmlFor="bIntro">Line under the heading <span className="note">optional</span></label><input id="bIntro" value={f.intro} onChange={set('intro')} placeholder="Pick the shift you want. We’ll ring you to confirm." /></div>
      </div>
      {err && <p className="err">{err}</p>}
      <div className="btnrow" style={{ justifyContent: 'flex-end' }}>
        <button className="btn blue" disabled={pending || !f.title.trim()} onClick={() => start(async () => {
          setErr('');
          const r = await createBoard({ title: f.title, slug: f.slug || f.name, intro: f.intro });
          if (r && !r.ok) setErr(r.error ?? 'Couldn’t create the board.');
        })}>{pending ? 'Creating…' : 'Create board'}</button>
      </div>
    </div>
  );
}

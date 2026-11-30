'use client';
import { useEffect, useRef, useState } from 'react';

/**
 * A big "Tap to sign" button that opens a full-screen signing box. The page behind is locked, so a finger
 * going outside the box can't scroll or move anything. X closes without signing; Done keeps the signature.
 * Calls onChange with a PNG data URL (trimmed to the ink), or null when cleared.
 */
export function FullscreenSign({ onChange, title, value, resetKey }: {
  onChange: (png: string | null) => void; title: string; value: string | null; resetKey?: string;
}) {
  const [open, setOpen] = useState(false);
  // Clear when it moves to a different person (not when it first appears, so a remembered signature survives).
  const firstKey = useRef(resetKey);
  useEffect(() => { if (resetKey !== firstKey.current) { firstKey.current = resetKey; onChange(null); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [resetKey]);

  return (
    <>
      {value ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <img src={value} alt="Signature" style={{ height: 70, maxWidth: '60%', objectFit: 'contain', background: '#fff', border: '1px solid var(--line, #e2e7ef)', borderRadius: 10, padding: 4 }} />
          <button type="button" className="btn ghost small" onClick={() => setOpen(true)}>Sign again</button>
        </div>
      ) : (
        <button type="button" className="btn" onClick={() => setOpen(true)}
          style={{ width: '100%', minHeight: 90, fontSize: 20, border: '2px dashed var(--line-strong, #cfd6e2)', background: '#fff', color: 'var(--ink, #0f1218)', borderRadius: 14 }}>
          ✍️ Tap here to sign
        </button>
      )}
      {open && <SignOverlay title={title} onClose={() => setOpen(false)} onDone={(png) => { onChange(png); setOpen(false); }} />}
    </>
  );
}

function SignOverlay({ title, onClose, onDone }: { title: string; onClose: () => void; onDone: (png: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const ink = useRef(0);
  const [hasInk, setHasInk] = useState(false);

  // Lock the page behind: no scrolling, no pull-to-refresh, no zoom-scroll while signing.
  useEffect(() => {
    const b = document.body, h = document.documentElement;
    const prev = { bo: b.style.overflow, bt: b.style.touchAction, ho: h.style.overflow, hb: h.style.overscrollBehavior };
    b.style.overflow = 'hidden'; b.style.touchAction = 'none'; h.style.overflow = 'hidden'; h.style.overscrollBehavior = 'none';
    const stop = (e: TouchEvent) => e.preventDefault();
    document.addEventListener('touchmove', stop, { passive: false });
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => {
      b.style.overflow = prev.bo; b.style.touchAction = prev.bt; h.style.overflow = prev.ho; h.style.overscrollBehavior = prev.hb;
      document.removeEventListener('touchmove', stop);
      window.removeEventListener('keydown', esc);
    };
  }, [onClose]);

  // Canvas fills the box, sharp on high-res screens; redone if the tablet is turned.
  const setup = () => {
    const c = ref.current, el = box.current;
    if (!c || !el) return;
    const r = el.getBoundingClientRect();
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
    c.style.width = `${r.width}px`; c.style.height = `${r.height}px`;
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineWidth = 3.5; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#0b1a5c';
    ink.current = 0; setHasInk(false);
  };
  useEffect(() => {
    setup();
    const onResize = () => setup();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const pos = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const down = (e: React.PointerEvent) => { e.preventDefault(); ref.current!.setPointerCapture(e.pointerId); drawing.current = true; last.current = pos(e); };
  const move = (e: React.PointerEvent) => {
    if (!drawing.current || !last.current) return;
    e.preventDefault();
    const p = pos(e), ctx = ref.current!.getContext('2d')!;
    ctx.beginPath(); ctx.moveTo(last.current.x, last.current.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    ink.current += Math.hypot(p.x - last.current.x, p.y - last.current.y);
    last.current = p;
  };
  const up = () => {
    if (!drawing.current) return;
    drawing.current = false; last.current = null;
    if (ink.current > 40) setHasInk(true);
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={title}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: '#0b0d10', display: 'flex', flexDirection: 'column', touchAction: 'none', overscrollBehavior: 'none',
        padding: 'max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(12px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left))', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <b style={{ color: '#fff', fontSize: 20, flex: 1, minWidth: 0 }}>{title}</b>
        <button type="button" onClick={onClose} aria-label="Close without signing"
          style={{ width: 56, height: 56, borderRadius: 28, border: 0, background: '#fff', color: '#0b0d10', fontSize: 30, lineHeight: 1, fontWeight: 700, cursor: 'pointer', flex: 'none' }}>×</button>
      </div>
      <div ref={box} style={{ position: 'relative', flex: 1, minHeight: 0, background: '#fff', borderRadius: 16, overflow: 'hidden' }}>
        <canvas ref={ref} style={{ display: 'block', touchAction: 'none' }}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label={title} role="img" />
        {!hasInk && <span style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: '#9aa3b2', fontSize: 22, pointerEvents: 'none', textAlign: 'center', padding: 20 }}>Sign anywhere in the white box with your finger</span>}
        <span style={{ position: 'absolute', left: '6%', right: '6%', bottom: '22%', borderBottom: '2px solid #cfd6e2', pointerEvents: 'none' }} />
      </div>
      <div style={{ display: 'flex', gap: 10 }}>
        <button type="button" className="btn ghost" onClick={setup} style={{ flex: 1, minHeight: 56, fontSize: 18, background: '#fff' }}>Clear</button>
        <button type="button" className="btn blue" disabled={!hasInk} onClick={() => onDone(trimmed(ref.current!))} style={{ flex: 2, minHeight: 56, fontSize: 18, opacity: hasInk ? 1 : 0.5 }}>Done</button>
      </div>
    </div>
  );
}

/** Crops the drawing to the ink, keeps it small, and returns a PNG data URL. */
function trimmed(c: HTMLCanvasElement) {
  const ctx = c.getContext('2d')!;
  const { width: w, height: h } = c;
  const px = ctx.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (px[(y * w + x) * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 <= x0 || y1 <= y0) return c.toDataURL('image/png');
  const pad = 8;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w, x1 + pad); y1 = Math.min(h, y1 + pad);
  const scale = Math.min(1, 600 / (x1 - x0), 200 / (y1 - y0));
  const o = document.createElement('canvas');
  o.width = Math.max(1, Math.round((x1 - x0) * scale)); o.height = Math.max(1, Math.round((y1 - y0) * scale));
  o.getContext('2d')!.drawImage(c, x0, y0, x1 - x0, y1 - y0, 0, 0, o.width, o.height);
  return o.toDataURL('image/png');
}

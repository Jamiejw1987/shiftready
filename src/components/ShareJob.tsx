'use client';
import { useState } from 'react';
import { copyText } from './Copy';

/**
 * Share a job (or the whole jobs page) with friends: the phone's own share sheet where it has one
 * (WhatsApp, Messenger, texts), otherwise WhatsApp and copy-link buttons.
 */
export function ShareJob({ url, text, label = 'Share this job with a friend', className = 'btn ghost' }: { url: string; text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const [fallback, setFallback] = useState(false);
  async function share() {
    const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };
    if (nav.share) {
      try { await nav.share({ title: text, text, url }); return; } catch (e) { if ((e as Error)?.name === 'AbortError') return; }
    }
    setFallback(true);
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <button type="button" className={className} onClick={share} style={{ minHeight: 50 }}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" /></svg>
        {label}
      </button>
      {fallback && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <a className={className} style={{ flex: 1, minHeight: 46 }} href={`https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`} target="_blank" rel="noreferrer">WhatsApp</a>
        <button type="button" className={className} style={{ flex: 1, minHeight: 46 }} onClick={async () => { setCopied(await copyText(url)); setTimeout(() => setCopied(false), 2000); }}>{copied ? 'Link copied' : 'Copy link'}</button>
      </div>}
    </div>
  );
}

import { NextResponse, type NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { pushAdmins } from '@/lib/push';
import { sendEmail, clientStream, emailConfigured } from '@/lib/email';

export const dynamic = 'force-dynamic';

/**
 * The Evri/DHL demo page (/evri-dhl) calls this when a visitor asks for more staff, cuts numbers,
 * sends extras home, requests a shift, adds a depot or new branch, or asks to meet. It only alerts our own admins:
 * a phone push to every admin device, plus an email to DEMO_ALERT_EMAIL if that's set.
 * Nothing is booked, and nobody (temps or clients) is ever texted or emailed from here.
 */

const LABEL: Record<string, string> = {
  more: 'asked for more staff',
  less: 'reduced numbers',
  home: 'sent extras home',
  request: 'requested a shift',
  depot: 'added a new depot',
  meet: 'wants to meet',
  branch: 'sent a new branch',
  keep: 'kept extras on',
  repeat: 'repeated last week',
  issue: 'reported a worker issue',
  poster: 'made a QR poster',
};

// A light brake so a stuck button or a bot can't flood the admins' phones.
const hits = new Map<string, number[]>();
function tooMany(ip: string) {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 10 * 60_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > 20;
}

const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, max) : '');

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const action = clean(body?.action, 20);
  if (!LABEL[action]) return NextResponse.json({ ok: false }, { status: 400 });
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  if (tooMany(ip)) return NextResponse.json({ ok: true, throttled: true });

  const who = clean(body?.who, 40) || 'Someone';
  const site = clean(body?.site, 80);
  const detail = clean(body?.detail, 400);
  const title = `Evri/DHL demo: ${who} ${LABEL[action]}`;
  const text = [site, detail].filter(Boolean).join(' · ') + ' (demo only, nothing booked)';

  const db = createAdminClient();
  const sent = await pushAdmins(db, 'demo', { title, body: text, url: '/', tag: `demo-${action}-${Date.now()}` });

  const to = process.env.DEMO_ALERT_EMAIL;
  if (to && emailConfigured()) {
    await sendEmail({ to, subject: title, text: `${title}\n\n${text}\n\nSent from the Evri/DHL demo page.`, tag: 'evri-dhl-demo', stream: clientStream() }).catch(() => null);
  }
  return NextResponse.json({ ok: true, pushed: sent });
}

'use server';
import { revalidatePath } from 'next/cache';
import { requireStaff, audit } from '@/lib/auth';
import { newClockCode } from '@/lib/clock';
import { posterPdf } from '@/lib/clockPoster';
import { sendEmail, clientStream, esc } from '@/lib/email';
import { emailList } from '@/lib/signinSheet';

type Result = { ok: boolean; error?: string; message?: string };
const SETUP = 'Run supabase/2026-12-03c-qr-clock.sql in Supabase first.';

async function poolName(supabase: Awaited<ReturnType<typeof requireStaff>>['supabase'], id: string) {
  const { data } = await supabase.from('pools').select('client,site,clock_code,clock_label,signin_name,signin_emails').eq('id', id).maybeSingle();
  return data;
}

/** Makes (or replaces) the site's QR code. A new code stops the old poster working. */
export async function makeClockCode(poolId: string, label: string): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const p = await poolName(supabase, poolId);
  if (!p) return { ok: false, error: 'Site not found.' };
  const replacing = !!p.clock_code;
  const { error } = await supabase.from('pools').update({ clock_code: newClockCode(), clock_label: label.trim().slice(0, 60) || p.clock_label || p.signin_name || `${p.client} ${p.site}` }).eq('id', poolId);
  if (error) return { ok: false, error: SETUP };
  await audit(supabase, profile.id, 'clock.code', `${replacing ? 'Replaced' : 'Created'} the QR clock-in code for ${p.client} ${p.site}${replacing ? '. The old poster no longer works' : ''}`);
  revalidatePath(`/pools/${poolId}`);
  return { ok: true, message: replacing ? 'New QR code made. Print and put up the new poster: the old one no longer works.' : 'QR clock-in is on for this site. Download or email the poster below.' };
}

export async function saveClockSettings(poolId: string, label: string, radius: number): Promise<Result> {
  const { supabase } = await requireStaff();
  const r = Math.round(radius);
  if (!(r >= 50 && r <= 5000)) return { ok: false, error: 'Pick a distance between 50 and 5,000 metres.' };
  const { error } = await supabase.from('pools').update({ clock_label: label.trim().slice(0, 60) || null, clock_radius_m: r }).eq('id', poolId);
  if (error) return { ok: false, error: SETUP };
  revalidatePath(`/pools/${poolId}`);
  return { ok: true, message: 'Saved. Download or email the poster again if you changed the site name.' };
}

export async function turnOffClock(poolId: string): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const p = await poolName(supabase, poolId);
  const { error } = await supabase.from('pools').update({ clock_code: null }).eq('id', poolId);
  if (error) return { ok: false, error: SETUP };
  await audit(supabase, profile.id, 'clock.off', `Turned off QR clock-in for ${p?.client} ${p?.site}`);
  revalidatePath(`/pools/${poolId}`);
  return { ok: true, message: 'QR clock-in turned off. The poster no longer works.' };
}

/** Emails the poster PDF to the client so they can print it, laminate it and put it up. */
export async function emailPoster(poolId: string, to: string): Promise<Result> {
  const { supabase, profile } = await requireStaff();
  const p = await poolName(supabase, poolId);
  if (!p?.clock_code) return { ok: false, error: 'Make the QR code first.' };
  const list = emailList(to);
  if (!list.length) return { ok: false, error: 'Add an email address to send it to.' };
  const label = p.clock_label || p.signin_name || `${p.client} ${p.site}`;
  const pdf = await posterPdf({ code: p.clock_code, label });
  const intro = `Please find attached our clock-in poster for ${label}. Could you print it (A4), laminate it if possible, and put it up where our workers come in, for example by the entrance or the agency board? Our workers scan it with their phone to clock in and out.`;
  const errors: string[] = [];
  for (const addr of list) {
    const r = await sendEmail({
      to: addr, subject: `Staff Selection UK clock-in poster: ${label}`, stream: clientStream(), tag: 'clock-poster',
      text: ['Hi,', '', intro, '', 'Thank you,', 'Staff Selection UK'].join('\n'),
      html: `<p>Hi,</p><p>${esc(intro)}</p><p>Thank you,<br>Staff Selection UK</p>`,
      attachments: [{ name: `Clock-in poster - ${label.replace(/[\\/:*?"<>|]/g, '-')}.pdf`, content: pdf, type: 'application/pdf' }],
    });
    if (!r.ok) errors.push(`${addr}: ${r.error}`);
  }
  await audit(supabase, profile.id, 'clock.poster_sent', `Emailed the ${label} clock-in poster to ${list.join(', ')}${errors.length ? `. Errors: ${errors.join('; ')}` : ''}`);
  return errors.length === list.length ? { ok: false, error: errors.join('; ') } : { ok: true, message: `Poster emailed to ${list.join(', ')}.` };
}

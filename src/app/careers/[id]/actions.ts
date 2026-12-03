'use server';
import { createAdminClient } from '@/lib/supabase/admin';
import { publicJob, referrer } from '@/lib/publicJobs';
import { takeApplication } from '@/lib/applications';
import { toE164 } from '@/lib/phone';

type In = { first: string; last: string; mobile: string; email: string; postcode: string; ok: boolean; hp: string };
const clean = (s: string, n: number) => (s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const title = (s: string) => (s === s.toUpperCase() || s === s.toLowerCase() ? s.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase()) : s);

/**
 * Someone applies from the public jobs page. Goes through the same route as CV-Library applications:
 * saved under Sign-ups, added to ShiftReady and texted their registration link straight away.
 */
export async function applyForJob(jobId: string, f: In, refId: string | null = null): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  // Bots fill in the hidden field: pretend it worked and do nothing.
  if (f.hp) return { ok: true, message: 'Thanks. We’ve texted you a link to register.' };
  const first = title(clean(f.first, 60)), last = title(clean(f.last, 60));
  if (!first || !last) return { ok: false, error: 'Please enter your first and last name.' };
  const mobile = toE164(f.mobile);
  if (!mobile) return { ok: false, error: 'Please enter a UK mobile number, e.g. 07700 900123. We text you your registration link.' };
  const email = clean(f.email, 200).toLowerCase();
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, error: 'That email doesn’t look right. Leave it blank if you like.' };
  if (!f.ok) return { ok: false, error: 'Please tick the box so we can text you.' };
  const db = createAdminClient();
  const job = await publicJob(db, jobId);
  if (!job) return { ok: false, error: 'Sorry, this job has just closed. Have a look at our other jobs.' };

  const ref = await referrer(db, refId);
  const r = await takeApplication(db, 'jobs-page', {
    externalId: mobile, jobRef: job.id, jobTitle: job.role, first, last, email, phoneRaw: f.mobile, mobile,
    postcode: clean(f.postcode, 10).toUpperCase(), town: job.town ?? '', cv: null, payload: { via: 'jobs page', job: job.id, referred_by: ref?.id ?? null }, referredBy: ref?.name ?? null,
  });
  if (!r.id) return { ok: false, error: 'Something went wrong. Please try again, or call the office.' };
  if (r.outcome === 'already_registered') return { ok: true, message: `Thanks ${first}. You’re already registered with us, so we’ve passed your application on. Keep an eye on your texts for shifts.` };
  if (r.outcome === 'duplicate') return { ok: true, message: `Thanks ${first}. You’ve already applied for this job. Check your texts for your registration link.` };
  if (r.outcome === 'optin_link') return { ok: true, message: `Thanks ${first}. We’ve texted you a link to start getting shift texts from us again.` };
  if (['texted', 'resent'].includes(r.outcome)) return { ok: true, message: `Thanks ${first}. We’ve texted you a link to register. It takes about 10 minutes. Have your share code or passport ready. Once you’re registered we’ll send you shifts as they come up.` };
  return { ok: true, message: `Thanks ${first}, we’ve got your application. We’ll be in touch.` };
}

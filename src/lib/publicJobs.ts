import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { appUrl } from './texts';

/** What the public jobs page may show about a job. Never charge rates, notes, or the client unless ticked. */
export type PublicJob = {
  id: string; role: string; client: string | null; pay: number | null; pattern: string | null; startDate: string | null;
  town: string | null; postcode: string | null; requirements: string | null; advert: string; publishedAt: string; closesOn: string | null;
};

const COLS = 'id,role,client_name,show_client,pay_rate,shift_pattern,start_date,town,postcode,requirements,advert,published_at,created_at,closes_on,status,published';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });

type Row = { id: string; role: string; client_name: string; show_client: boolean; pay_rate: number | null; shift_pattern: string | null; start_date: string | null; town: string | null; postcode: string | null; requirements: string | null; advert: string | null; published_at: string | null; created_at: string; closes_on: string | null; status: string; published: boolean };

const live = (r: Row) => r.published && r.status === 'open' && !!r.advert && (!r.closes_on || r.closes_on >= today());
const toPublic = (r: Row): PublicJob => ({
  id: r.id, role: r.role, client: r.show_client ? r.client_name : null, pay: r.pay_rate != null ? Number(r.pay_rate) : null, pattern: r.shift_pattern,
  startDate: r.start_date, town: r.town, postcode: r.postcode, requirements: r.requirements, advert: r.advert ?? '', publishedAt: r.published_at ?? r.created_at, closesOn: r.closes_on,
});

export async function publicJobs(db: SupabaseClient): Promise<PublicJob[]> {
  const { data, error } = await db.from('jobs').select(COLS).eq('published', true).eq('status', 'open').order('published_at', { ascending: false }).limit(300);
  if (error) return [];
  return ((data ?? []) as Row[]).filter(live).map(toPublic);
}

export async function publicJob(db: SupabaseClient, id: string): Promise<PublicJob | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data } = await db.from('jobs').select(COLS).eq('id', id).maybeSingle();
  return data && live(data as Row) ? toPublic(data as Row) : null;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Google for Jobs listing data (schema.org JobPosting). */
export function jobPostingLd(j: PublicJob) {
  const posted = j.publishedAt.slice(0, 10);
  const until = j.closesOn ?? new Date(Date.parse(j.publishedAt) + 30 * 864e5).toISOString().slice(0, 10);
  const desc = esc(j.advert).split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('')
    + (j.pattern ? `<p>Shifts: ${esc(j.pattern)}</p>` : '') + (j.requirements ? `<p>You'll need: ${esc(j.requirements)}</p>` : '');
  const ld: Record<string, unknown> = {
    '@context': 'https://schema.org/', '@type': 'JobPosting',
    title: j.role, description: desc, datePosted: posted, validThrough: `${until}T23:59:00+00:00`,
    employmentType: 'TEMPORARY', directApply: true,
    identifier: { '@type': 'PropertyValue', name: 'Staff Selection UK', value: j.id },
    hiringOrganization: { '@type': 'Organization', name: 'Staff Selection UK', sameAs: appUrl(), logo: `${appUrl()}/logo.png` },
    jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: j.town ?? undefined, postalCode: j.postcode ?? undefined, addressCountry: 'GB' } },
  };
  if (j.pay != null) ld.baseSalary = { '@type': 'MonetaryAmount', currency: 'GBP', value: { '@type': 'QuantitativeValue', value: j.pay, unitText: 'HOUR' } };
  // Safe inside a <script> tag.
  return JSON.stringify(ld).replace(/</g, '\\u003c');
}

/** A temp who shared a job (?ref=<their id>): first name only, shown to the friend. */
export async function referrer(db: SupabaseClient, ref: string | undefined | null) {
  if (!ref || !/^[0-9a-f-]{36}$/i.test(ref)) return null;
  const { data } = await db.from('temps').select('id,first_name,last_name,status').eq('id', ref).maybeSingle();
  return data && !['invited', 'review'].includes(data.status) ? { id: data.id as string, first: data.first_name as string, name: `${data.first_name} ${data.last_name}` } : null;
}

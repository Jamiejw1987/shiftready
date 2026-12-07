import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

export const clientKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
export const postcodeKey = (s: string) => s.replace(/\s/g, '').toUpperCase();

type PoolRow = { id: string; client: string; site: string; site_postcode: string; merged_into?: string | null };

/**
 * Every site (pool) with merges followed: maps "client|postcode" for each pool, merged ones included, to the site
 * it now belongs to. So "Coventry nights" merged into "DHL Coventry" at CV8 3BB counts as DHL Coventry.
 */
export async function siteResolver(db: SupabaseClient) {
  const { data, error } = await db.from('pools').select('id,client,site,site_postcode,merged_into');
  const rows = (error ? (await db.from('pools').select('id,client,site,site_postcode')).data ?? [] : data ?? []) as PoolRow[];
  const byId = new Map(rows.map((p) => [p.id, p]));
  const root = (p: PoolRow) => { let r = p; for (let i = 0; i < 10 && r.merged_into && byId.get(r.merged_into); i++) r = byId.get(r.merged_into)!; return r; };
  const map = new Map<string, PoolRow>();
  for (const p of rows) map.set(`${clientKey(p.client)}|${postcodeKey(p.site_postcode)}`, root(p));
  return {
    /** The site a shift belongs to, or null if it has no pool yet. */
    of: (client: string, postcode: string) => map.get(`${clientKey(client)}|${postcodeKey(postcode)}`) ?? null,
    /** The sites at a postcode (merged ones folded in), most used names first. */
    atPostcode: (postcode: string) => [...new Map(rows.filter((p) => postcodeKey(p.site_postcode) === postcodeKey(postcode)).map((p) => root(p)).map((r) => [r.id, r])).values()],
  };
}

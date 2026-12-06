import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

const clientKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const postcodeKey = (s: string) => s.replace(/\s+/g, '').toUpperCase();

/**
 * Temps who belong to another site of the same client and not to this one, so they're not sent this site's shifts.
 * e.g. DHL Birmingham regulars don't get DHL Coventry offers and vice versa. Someone in both sites' pools gets both,
 * and anyone not in any of that client's pools (new people) still gets offers by distance as before.
 * "Belongs to a site" means they're in that site's pool (everyone put on a shift there, plus anyone added by hand).
 */
export async function otherSiteRegulars(db: SupabaseClient, client: string, sitePostcode: string, clientId?: string | null) {
  const out = new Set<string>();
  if (!client.trim() || !sitePostcode.trim()) return out;
  const ck = clientKey(client), pk = postcodeKey(sitePostcode);
  const { data: pools, error } = await db.from('pools').select('id,client_key,client_id,postcode_key');
  if (error || !pools?.length) return out; // pools not set up yet: no change
  const sameClient = pools.filter((p) => p.client_key === ck || (!!clientId && p.client_id === clientId));
  const here = sameClient.filter((p) => p.postcode_key === pk).map((p) => p.id as string);
  const elsewhere = sameClient.filter((p) => p.postcode_key !== pk).map((p) => p.id as string);
  if (!elsewhere.length) return out;
  const members = async (ids: string[]) => {
    const set = new Set<string>();
    if (!ids.length) return set;
    for (let from = 0; ; from += 1000) {
      const { data } = await db.from('pool_members').select('temp_id').in('pool_id', ids).order('id').range(from, from + 999);
      for (const r of data ?? []) set.add(r.temp_id as string);
      if (!data || data.length < 1000) break;
    }
    return set;
  };
  const [mine, theirs] = await Promise.all([members(here), members(elsewhere)]);
  theirs.forEach((id) => { if (!mine.has(id)) out.add(id); });
  return out;
}

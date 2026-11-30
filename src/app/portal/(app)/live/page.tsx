import { notFound } from 'next/navigation';
import { requireClient } from '@/lib/portalAuth';
import { isEvriDhl, loadLiveBoard, londonToday } from '@/lib/liveBoard';
import { sameClient } from '@/lib/siteData';
import { LiveBoard } from '@/components/live/LiveBoard';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Live Labour Board | Evri · DHL' };

/** Evri/DHL managers: every shift at their sites, requested vs booked vs on site, live. Names are first name + initial. */
export default async function PortalLive({ searchParams }: { searchParams: { d?: string } }) {
  const { db, user, client, sites } = await requireClient();
  if (!isEvriDhl(client.name)) notFound();
  const day = searchParams.d && /^\d{4}-\d{2}-\d{2}$/.test(searchParams.d) ? searchParams.d : londonToday();
  const mine = new Set(sites.map((x) => x.postcode.replace(/\s/g, '').toUpperCase()));
  const data = await loadLiveBoard(db, day, (s) => s.client_id === client.id || sameClient(s.client, client.name) || isEvriDhl(s.client));
  if (!user.all_sites) data.sites = data.sites.filter((x) => mine.has(x.postcode.replace(/\s/g, '').toUpperCase()));
  return <LiveBoard data={data} basePath="/portal/live" audience="client" />;
}

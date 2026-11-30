import { requireStaff } from '@/lib/auth';
import { isEvriDhl, loadLiveBoard, londonToday } from '@/lib/liveBoard';
import { LiveBoard } from '@/components/live/LiveBoard';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Live Labour Board | Evri · DHL · Staff Selection UK' };

/** The Evri/DHL live board, exactly as their managers see it in the portal. */
export default async function LivePage({ searchParams }: { searchParams: { d?: string } }) {
  const { supabase } = await requireStaff();
  const day = searchParams.d && /^\d{4}-\d{2}-\d{2}$/.test(searchParams.d) ? searchParams.d : londonToday();
  const data = await loadLiveBoard(supabase, day, (s) => isEvriDhl(s.client));
  return <LiveBoard data={data} basePath="/live" audience="staff" />;
}

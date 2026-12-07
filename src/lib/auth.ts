import 'server-only';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';

export type Profile = {
  id: string;
  full_name: string;
  email: string;
  role: 'admin' | 'consultant';
  mobile: string | null;
  active: boolean;
  notif_seen_at?: string | null;
  client_email_alerts?: boolean;
  client_sms_alerts?: boolean;
  payroll?: boolean;              // ticked as a payroll contact on the Team page
};

/**
 * Use at the top of every staff page and server action.
 * Signed in + passed two-factor + active profile, or it redirects to sign-in.
 */
export async function requireStaff(opts: { admin?: boolean } = {}) {
  const { supabase, profile } = await checkStaff();
  if (opts.admin && profile.role !== 'admin') redirect('/temps');
  return { supabase, profile };
}

/** The sign-in checks, done once per page load: the layout and the page both call requireStaff, so they share this. */
const checkStaff = cache(async () => {
  const supabase = createClient();
  // getClaims verifies the sign-in token (signature + expiry) and reads two-step status from it,
  // without a round trip to Supabase's auth server on every page.
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  if (!userId) redirect('/login');

  if (data.claims.aal !== 'aal2') {
    // Client users sign in by email link and never set up two-step sign-in: send them to their portal.
    const { data: cu } = await createAdminClient().from('client_users').select('id').eq('auth_user_id', userId).maybeSingle();
    if (cu) redirect('/portal');
    redirect('/login?step=2fa');
  }

  const { data: profile } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
  if (!profile || !profile.active) redirect('/login?error=access');

  return { supabase, profile: profile as Profile };
});

export async function audit(supabase: ReturnType<typeof createClient>, actor: string, action: string, detail: string) {
  await supabase.from('audit_log').insert({ actor, action, detail });
}

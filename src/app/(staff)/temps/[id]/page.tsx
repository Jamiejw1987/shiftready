import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireStaff } from '@/lib/auth';
import { weekHours, weekOf } from '@/lib/clash';
import { displayMobile } from '@/lib/phone';
import { fmtDateTime, shiftWhen } from '@/lib/format';
import { DOC_LABEL, type DocKind } from '@/lib/docs';
import { DOC_KIND_LABEL, SYSTEM_DOC_LABEL, type DocKindFile } from '@/lib/storage';
import { RecordActions, RtwCheck, Uploader, Reveal, BankActions, EditDetails, CopyPayroll, EditRegistration, LicenceActions, HoursLimit } from './TempRecord';
import { licenceLabel, CHECK_CODE_DAYS } from '@/lib/regOptions';
import { CopyButton } from '@/components/Copy';
import { HoldButton } from '../HoldButton';
import { JOB_TYPES } from '@/lib/format';
import { loadAssignments, isCurrent } from '@/lib/ongoing';
import { MessagesSwitch, WorkerOngoing } from '../../ongoing/Ongoing';
import { SendInduction, InductionButtons } from '../../inductions/Controls';
import { IND_COLS, STATUS_PILL, statusOf, fmtDay, type TempInduction } from '@/lib/inductions';
import { RegNote } from '../../registrations/RegNote';

export const dynamic = 'force-dynamic';

const STATUS: Record<string, [string, string]> = {
  invited: ['warn', 'Link sent'], review: ['blue', 'Ready to check'], pending: ['warn', 'Awaiting opt-in'],
  active: ['ok', 'Active'], hold: ['mute', 'On hold'], out: ['bad', 'Opted out'],
};
const OFFER: Record<string, string> = { sent: 'No reply', interested: 'Interested', accepted: 'Booked', declined: 'Declined', standby: 'Standby', alerts: 'Alerts', noshow: 'No-show' };
const ageOf = (dob: string | null) => {
  if (!dob) return null;
  const b = new Date(dob + 'T12:00:00Z'), n = new Date();
  let a = n.getUTCFullYear() - b.getUTCFullYear();
  if (n.getUTCMonth() < b.getUTCMonth() || (n.getUTCMonth() === b.getUTCMonth() && n.getUTCDate() < b.getUTCDate())) a--;
  return a;
};
const day = (d: string | null) => (d ? new Date(d.length === 10 ? d + 'T12:00:00Z' : d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '-');

export default async function TempRecordPage({ params }: { params: { id: string } }) {
  const { supabase, profile } = await requireStaff();
  const { data: t } = await supabase.from('temps').select('*').eq('id', params.id).maybeSingle();
  if (!t) notFound();
  // Note on their registration link (who they're for). Undefined until the reg-notes SQL has been run.
  const regNote = (t as { reg_note?: string | null }).reg_note;
  const [{ data: p }, { data: docs }, { data: sigs }, { data: offers }, { data: users }] = await Promise.all([
    supabase.from('temp_profiles')
      .select('dob,nationality,email,address1,address2,town,experience,transport,own_ppe,availability,share_code,nok_name,nok_relationship,nok_phone,wtr_opt_out,wtr_changed_at,wtr_effective,privacy_ack_at,messages_consent,signature_name,signed_at,signed_ip,bank_last4,bank_added_at,submitted_at,ni_enc,health_enc,convictions_enc')
      .eq('temp_id', t.id).maybeSingle(),
    supabase.from('temp_documents').select('id,kind,filename,uploaded_by,created_at').eq('temp_id', t.id).order('created_at', { ascending: false }),
    supabase.from('temp_signatures').select('id,action,signed_name,signed_at,ip,app_documents(kind,version,title)').eq('temp_id', t.id).order('signed_at', { ascending: false }),
    supabase.from('offers').select('id,status,shifts(id,client,shift_date,start_time,end_time)').eq('temp_id', t.id).order('created_at', { ascending: false }).limit(12),
    supabase.from('profiles').select('id,full_name'),
  ]);
  // Driving licence: loaded separately so the page still works before supabase/2026-11-05-driving.sql is run.
  const { data: drv } = await supabase.from('temp_profiles')
    .select('driving_licence_no,driving_categories,driving_points,driving_check_code,driving_check_code_at,licence_checked_at,licence_checked_by,licence_check_notes')
    .eq('temp_id', t.id).maybeSingle();
  const isDriver = (t.job_types ?? []).includes('Driving') || !!drv?.driving_licence_no;
  // Days they were taken off a sign-in sheet at site as not coming (needs the not-coming SQL; skipped quietly before).
  const { data: offRows } = await supabase.from('signin_entries').select('shift_id,removed_note,removed_at').eq('temp_id', t.id).not('removed_at', 'is', null);
  const offSheet = new Map(((offRows ?? []) as { shift_id: string; removed_note: string | null }[]).map((r) => [r.shift_id, r.removed_note ?? 'Taken off the sign-in sheet']));
  const codeAge = drv?.driving_check_code_at ? Math.floor((Date.now() - Date.parse(drv.driving_check_code_at)) / 864e5) : null;
  const name = (id: string | null) => (id ? users?.find((u) => u.id === id)?.full_name ?? 'Former consultant' : 'Candidate');
  // What clients said about them: attendance, ratings and anyone who asked not to have them back.
  const [{ data: feedback }, { data: blocks }] = await Promise.all([
    supabase.from('client_feedback').select('offer_id,attended,stars,return_to_site,comment,rated_at,marked_at,clients(name),offers(shifts(id,shift_date,start_time,end_time))').eq('temp_id', t.id).order('updated_at', { ascending: false }).limit(30),
    supabase.from('client_blocks').select('id,client_id,reason,created_at,lifted_at,clients(name)').eq('temp_id', t.id).order('created_at', { ascending: false }),
  ]);
  const rated = (feedback ?? []).filter((f) => f.stars);
  const avgStars = rated.length ? rated.reduce((n, f) => n + (f.stars ?? 0), 0) / rated.length : null;
  const clientNoShows = (feedback ?? []).filter((f) => f.attended === false).length;
  const admin = profile.role === 'admin';
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const [sk, sl] = STATUS[t.status] ?? ['mute', t.status];
  const rtwExpired = t.rtw_expires && t.rtw_expires < today;
  // Weekly hours limit: what they're booked for this week and next (weeks run Mon-Sun; a shift counts in the week it starts).
  const nextWeek = new Date(Date.parse(weekOf(today)[0] + 'T12:00:00Z') + 7 * 864e5).toISOString().slice(0, 10);
  const [thisWk, nextWk] = t.hours_cap != null
    ? await Promise.all([weekHours(supabase, [t.id], today), weekHours(supabase, [t.id], nextWeek)]).then(([a, b]) => [a.get(t.id) ?? 0, b.get(t.id) ?? 0])
    : [0, 0];
  const hrs = (n: number) => Math.round(n * 100) / 100;
  // Ongoing work at clients, and the "No messages" switch (both need supabase/2026-11-16-ongoing-workers.sql).
  const [ongoing, { data: clientRows }, { data: siteRows }] = await Promise.all([
    loadAssignments(supabase, { tempId: t.id }),
    supabase.from('clients').select('id,name').eq('active', true).eq('is_test', false).order('name'),
    supabase.from('client_sites').select('id,name,client_id').eq('active', true).order('name'),
  ]);
  const clientOptions = (clientRows ?? []).map((c) => ({ id: c.id, name: c.name, sites: (siteRows ?? []).filter((x) => x.client_id === c.id).map((x) => ({ id: x.id, name: x.name })) }));
  const workingAt = ongoing.list.filter((a) => isCurrent(a, today));
  const messagesOff = !!t.no_comms;
  const imported = !!t.imported_at;
  const showRecord = !!t.registered_at || imported;
  // Client inductions (need supabase/2026-11-17-inductions.sql).
  const [{ data: indRows, error: indErr }, { data: packRows }] = await Promise.all([
    supabase.from('temp_inductions').select(`${IND_COLS},induction_packs(name)`).eq('temp_id', t.id).order('sent_at', { ascending: false }),
    supabase.from('induction_packs').select('id,name,default_site,default_scope,default_arrival').eq('active', true).order('name'),
  ]);
  const inductions = ((indRows ?? []) as unknown as (TempInduction & { induction_packs: { name: string } | null })[]);

  return (
    <>
      <section className="panel">
        <p className="note" style={{ margin: '0 0 6px' }}><Link href={t.status === 'review' || t.status === 'invited' ? '/registrations' : '/temps'}>← Back</Link></p>
        <h1>{t.first_name} {t.last_name}</h1>
        <div className="btnrow" style={{ marginBottom: 10 }}>
          <span className={`pill ${sk}`}>{sl}</span>
          {t.needs_admin_review && t.status === 'review' && <span className="pill warn">Declared health or convictions: call before approving</span>}
          {t.rtw_checked_at && !rtwExpired && <span className="pill ok">Right to work checked</span>}
          {rtwExpired && <span className="pill bad">Right to work expired</span>}
          {t.registered_at && (t.bank_on_file ? <span className="pill ok">Bank details on file</span> : <span className="pill warn">No bank details</span>)}
          {t.wa_status === 'yes' && <span className="pill wa">WhatsApp</span>}
          {t.hours_cap != null && <span className="pill warn">Max {t.hours_cap} hrs/week</span>}
          {messagesOff && <span className="pill bad">Messages off</span>}
          {workingAt.map((a) => <span key={a.id} className="pill blue">Ongoing at {a.client_name}</span>)}
          {imported && <span className="pill mute">Imported{t.import_source ? ` from ${t.import_source}` : ''} {day(t.imported_at)}</span>}
          <HoldButton id={t.id} first={t.first_name} status={t.status} />
        </div>
        {regNote !== undefined && (t.status === 'invited' || t.status === 'review' || regNote) && <p style={{ margin: '0 0 8px' }}><RegNote id={t.id} note={regNote} /></p>}
        {t.status === 'hold' && <p className="alert" style={{ marginTop: 0 }}>On hold: {t.first_name} won’t be sent shifts and can’t accept any until you take them off hold.</p>}
        <p className="lede" style={{ marginBottom: 0 }}>{displayMobile(t.mobile)}{t.postcode ? ` · ${t.postcode}` : ''}{t.added_by ? ` · added by ${name(t.added_by)}` : ""} · {day(t.created_at)}</p>
        <div style={{ marginTop: 12 }}><EditDetails id={t.id} first={t.first_name} last={t.last_name} mobile={displayMobile(t.mobile)} postcode={t.postcode ?? ''} jobTypes={t.job_types ?? []} allTypes={JOB_TYPES} /></div>
        <RecordActions
          id={t.id}
          firstName={t.first_name}
          status={t.status}
          registered={!!t.registered_at}
          bankOnFile={!!t.bank_on_file}
          optedOutAt={t.opted_out_at}
          hasEmail={!!p?.email}
          canApprove={t.status === 'review' && !!t.rtw_checked_at && !rtwExpired}
          approveBlock={t.status !== 'review' ? '' : !t.rtw_checked_at ? 'Record the right to work check below before approving.' : rtwExpired ? 'Right to work has expired.' : ''}
          messagesOff={messagesOff}
        />
        {ongoing.ready && <MessagesSwitch tempId={t.id} firstName={t.first_name} off={messagesOff} reason={t.no_comms_reason ?? null} />}
      </section>

      {ongoing.ready && (
        <section className="panel">
          <h2>Ongoing work</h2>
          <p className="note" style={{ marginTop: 0 }}>For people working at a client week in, week out. While they’re ongoing their messages stay off, and they show on the client’s page and in reports.</p>
          <WorkerOngoing tempId={t.id} firstName={t.first_name} list={ongoing.list} clients={clientOptions} />
        </section>
      )}

      <section className="panel">
        <h2>Working hours limit</h2>
        {t.hours_cap != null && (
          <p className="note" style={{ marginTop: 0 }}>
            Booked this week: <b>{hrs(thisWk)} of {t.hours_cap} hrs</b>{thisWk >= t.hours_cap - 2 && <> <span className="pill warn">{thisWk >= t.hours_cap ? 'At limit' : 'Near limit'}</span></>} · next week: <b>{hrs(nextWk)} hrs</b>.
            Weeks run Monday to Sunday and a shift counts in the week it starts. Shifts that would take them over the limit aren’t sent to them and they can’t be booked on.
          </p>
        )}
        <HoursLimit id={t.id} cap={t.hours_cap ?? null} reason={t.hours_cap_reason ?? null} />
      </section>

      {!indErr && (
        <section className="panel">
          <h2>Client inductions</h2>
          <p className="note" style={{ marginTop: 0 }}>Client induction packs they read and sign on their phone. Check their signatures before they go to site; the day-one sheet is signed on paper on site and photographed in.</p>
          {inductions.length > 0 && (
            <div className="tablewrap" style={{ marginBottom: 12 }}><table>
              <tbody>
                {inductions.map((i) => {
                  const st = statusOf(i);
                  const [k, l] = STATUS_PILL[st];
                  const a = i.answers ?? {};
                  return (
                    <tr key={i.id}>
                      <td>
                        <b>{i.induction_packs?.name ?? 'Induction'}</b> <span className={`pill ${k}`}>{l}</span>{a.footwear === false && <> <span className="pill bad">No safety boots</span></>}
                        <div className="note">{[a.site, a.startDate ? `starts ${fmtDay(a.startDate)}` : '', a.arrival ? `arrive ${a.arrival}` : ''].filter(Boolean).join(' · ') || 'No site details yet'} · sent {day(i.sent_at)}</div>
                        <div style={{ marginTop: 8 }}><InductionButtons id={i.id} status={st} details={{ site: a.site ?? '', scope: a.scope ?? '', startDate: a.startDate ?? '', arrival: a.arrival ?? '' }} /></div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table></div>
          )}
          {<SendInduction tempId={t.id} registered={!!t.registered_at} noText={messagesOff || t.status === 'out'} packs={(packRows ?? []).map((p) => ({ id: p.id, name: p.name, site: p.default_site ?? '', scope: p.default_scope ?? '', arrival: p.default_arrival ?? '' }))} />}
        </section>
      )}

      {(feedback?.length || blocks?.length) ? (
        <section className="panel">
          <h2>Client feedback</h2>
          <div className="btnrow" style={{ marginBottom: 10 }}>
            {avgStars != null && <span className="pill blue">★ {avgStars.toFixed(1)} average from {rated.length} rating{rated.length === 1 ? '' : 's'}</span>}
            {clientNoShows > 0 && <span className="pill bad">{clientNoShows} no-show{clientNoShows === 1 ? '' : 's'} reported by clients</span>}
            {(blocks ?? []).filter((b) => !b.lifted_at).map((b) => <span key={b.id} className="pill bad">Not wanted back at {(b.clients as unknown as { name: string }).name}</span>)}
          </div>
          <div className="tablewrap"><table>
            <tbody>
              {(feedback ?? []).map((f) => {
                const sh = (f.offers as unknown as { shifts: { id: string; shift_date: string; start_time: string; end_time: string } | null } | null)?.shifts;
                return (
                  <tr key={f.offer_id}>
                    <td><b>{(f.clients as unknown as { name: string }).name}</b>{sh && <> · <Link href={`/shifts/${sh.id}`}>{shiftWhen(sh)}</Link></>}{f.comment && <div className="note">“{f.comment}”</div>}</td>
                    <td style={{ textAlign: 'right' }}>
                      {f.attended === false ? <span className="pill bad">No-show</span> : f.stars ? <span className="pill blue">★ {f.stars}</span> : f.attended ? <span className="pill ok">Attended</span> : null}
                      {f.return_to_site === false && <> <span className="pill bad">Don’t send back</span></>}
                    </td>
                  </tr>
                );
              })}
              {(blocks ?? []).filter((b) => b.lifted_at).map((b) => <tr key={b.id}><td className="note" colSpan={2}>Block by {(b.clients as unknown as { name: string }).name} lifted {day(b.lifted_at)}</td></tr>)}
            </tbody>
          </table></div>
        </section>
      ) : null}

      {!showRecord ? (
        <section className="panel">
          <h2>Not registered yet</h2>
          <p className="lede" style={{ margin: 0 }}>{t.reg_requested_at ? `Registration link sent ${fmtDateTime(t.reg_requested_at)}. Their details appear here once they’ve filled it in.` : 'This temp was added before online registration. Send them the registration form to collect their details, right to work and agreements.'}</p>
          {t.status !== 'invited' && (
            <dl className="kv" style={{ marginTop: 14 }}>
              <dt>Bank</dt><dd>{p?.bank_last4 ? <>Account ending {p.bank_last4} · added {day(p.bank_added_at)}{admin && <><br /><Reveal id={t.id} field="bank" /></>}</> : 'Not added yet. Use Request bank details above.'}</dd>
            </dl>
          )}
        </section>
      ) : (
        <div className="rec">
          <section className="panel">
            <h2>Details</h2>
            {imported && !t.registered_at && <p className="note" style={{ marginTop: 0 }}>Imported{t.import_source ? ` from ${t.import_source}` : ''}{t.external_ref ? ` (ref ${t.external_ref})` : ''}. They haven’t registered on ShiftReady, so there are no signed agreements here.</p>}
            <dl className="kv">
              <dt>Date of birth</dt><dd>{day(p?.dob ?? null)}{p?.dob ? ` (age ${ageOf(p.dob)})` : ''}</dd>
              <dt>Email</dt><dd>{p?.email ? <span className="withcopy">{p.email}<CopyButton text={p.email} /></span> : '-'}</dd>
              <dt>Address</dt><dd><span className="withcopy">{[p?.address1, p?.address2, p?.town, t.postcode].filter(Boolean).join(', ')}<CopyButton text={[p?.address1, p?.address2, p?.town, t.postcode].filter(Boolean).join('\n')} /></span></dd>
              <dt>NI number</dt><dd>{p?.ni_enc ? <Reveal id={t.id} field="ni" /> : 'Not given'}</dd>
              <dt>Cleared for</dt><dd>{t.job_types.join(', ') || '-'}</dd>
              <dt>Experience</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{p?.experience || '-'}</dd>
              <dt>Available</dt><dd>{p?.availability?.join(', ') || '-'}</dd>
              <dt>Transport</dt><dd>{p?.transport || '-'}</dd>
              <dt>Own PPE</dt><dd>{p?.own_ppe?.join(', ') || 'None'}</dd>
            </dl>
            <h3 style={{ marginTop: 18 }}>Emergency contact</h3>
            <dl className="kv">
              <dt>Name</dt><dd>{p?.nok_name || '-'}{p?.nok_relationship ? ` (${p.nok_relationship})` : ''}</dd>
              <dt>Phone</dt><dd>{p?.nok_phone ? <span className="withcopy">{p.nok_phone}<CopyButton text={p.nok_phone} /></span> : '-'}</dd>
            </dl>
            <div style={{ marginTop: 14 }}>
              <EditRegistration id={t.id} initial={{
                dob: p?.dob ?? '', email: p?.email ?? '', nationality: p?.nationality ?? '', address1: p?.address1 ?? '', address2: p?.address2 ?? '',
                town: p?.town ?? '', nokName: p?.nok_name ?? '', nokRelationship: p?.nok_relationship ?? '', nokPhone: p?.nok_phone ?? '',
              }} />
            </div>
          </section>

          {isDriver && (
            <section className="panel">
              <h2>Driving licence</h2>
              {drv?.driving_licence_no ? (
                <dl className="kv">
                  <dt>Licence number</dt><dd><span className="withcopy"><span className="mono">{drv.driving_licence_no}</span><CopyButton text={drv.driving_licence_no} /></span></dd>
                  <dt>Last 8 characters</dt><dd><span className="withcopy"><span className="mono">{drv.driving_licence_no.slice(-8)}</span><CopyButton text={drv.driving_licence_no.slice(-8)} /></span><div className="note">GOV.UK asks for these with the check code.</div></dd>
                  <dt>Categories</dt><dd>{(drv.driving_categories ?? []).map(licenceLabel).join(', ') || '-'}</dd>
                  <dt>Points (they said)</dt><dd>{drv.driving_points ?? '-'}</dd>
                  <dt>DVLA check code</dt><dd>{drv.driving_check_code ? (
                    <>
                      <span className="withcopy"><span className="mono">{drv.driving_check_code}</span><CopyButton text={drv.driving_check_code} /></span>
                      <div className="note">Given {day(drv.driving_check_code_at)}{codeAge != null && (codeAge > CHECK_CODE_DAYS
                        ? <> · <span className="pill bad">Expired</span> text them for a new one</>
                        : <> · works for {CHECK_CODE_DAYS - codeAge} more day{CHECK_CODE_DAYS - codeAge === 1 ? '' : 's'}</>)}</div>
                    </>
                  ) : <span className="note">Not given. Text them for one.</span>}</dd>
                  <dt>Office check</dt><dd>{drv.licence_checked_at
                    ? <>{day(drv.licence_checked_at)} by {name(drv.licence_checked_by)}<div style={{ whiteSpace: 'pre-wrap' }}>{drv.licence_check_notes}</div></>
                    : <span className="pill warn">Not checked yet</span>}</dd>
                </dl>
              ) : <p className="alert" style={{ margin: 0 }}>{drv === null && !(t.job_types ?? []).includes('Driving') ? 'No licence details.' : 'No licence details on file yet. Text them for a check code, or add details when they register.'}</p>}
              <LicenceActions id={t.id} checked={!!drv?.licence_checked_at} />
            </section>
          )}

          <section className="panel">
            <h2>Right to work</h2>
            <dl className="kv" style={{ marginBottom: 10 }}><dt>Nationality</dt><dd>{p?.nationality || 'Not given'}</dd><dt>Date of birth</dt><dd>{p?.dob ? `${day(p.dob)} (age ${ageOf(p.dob)})` : 'Not given'}</dd></dl>
            {t.rtw_checked_at ? (
              <dl className="kv" style={{ marginBottom: 14 }}>
                <dt>Checked</dt><dd>{fmtDateTime(t.rtw_checked_at)} by {t.rtw_checked_by ? name(t.rtw_checked_by) : imported ? `the previous system (imported)` : name(null)}</dd>
                <dt>Route</dt><dd>{t.rtw_route === 'share_code' ? 'Share code' : 'British or Irish passport'}</dd>
                <dt>Expires</dt><dd>{t.rtw_expires ? <>{day(t.rtw_expires)}{rtwExpired && <span className="pill bad" style={{ marginLeft: 6 }}>Expired</span>}</> : 'No time limit'}</dd>
              </dl>
            ) : <p className="alert" style={{ marginBottom: 14 }}>Not checked yet. They can’t be approved until it is.</p>}
            <RtwCheck id={t.id} route={(t.rtw_route as 'share_code' | 'british_irish') ?? 'share_code'} shareCode={p?.share_code ?? null} dob={p?.dob ?? null} recheck={!!t.rtw_checked_at} />
          </section>

          <section className="panel">
            <h2>Documents</h2>
            <div className="tablewrap" style={{ marginBottom: 12 }}><table>
              <tbody>
                {(docs ?? []).map((d) => (
                  <tr key={d.id}>
                    <td><b>{DOC_KIND_LABEL[d.kind as DocKindFile] ?? SYSTEM_DOC_LABEL[d.kind] ?? d.kind}</b><br /><span className="note">{name(d.uploaded_by)} · {day(d.created_at)}</span></td>
                    <td style={{ textAlign: 'right' }}><a className="btn ghost small" href={`/api/docs/${d.id}`} target="_blank" rel="noopener noreferrer">Open</a></td>
                  </tr>
                ))}
                {!docs?.length && <tr><td className="note">No documents yet.</td></tr>}
              </tbody>
            </table></div>
            <Uploader id={t.id} />
          </section>

          {t.registered_at && <section className="panel">
            <h2>Agreements</h2>
            <dl className="kv">
              <dt>48-hour week</dt><dd>{p?.wtr_opt_out ? 'Opted out' : 'Limit applies'}{p?.wtr_effective && p.wtr_effective > today ? ` (change takes effect ${day(p.wtr_effective)})` : ''}</dd>
              <dt>Shift messages</dt><dd>{p?.messages_consent ? 'Agreed' : 'Not agreed'}</dd>
              <dt>Signed as</dt><dd>{p?.signature_name} · {p?.signed_at ? fmtDateTime(p.signed_at) : ''}</dd>
            </dl>
            <div className="tablewrap" style={{ marginTop: 12 }}><table>
              <tbody>
                {(sigs ?? []).map((s) => {
                  const d = s.app_documents as unknown as { kind: DocKind; version: number; title: string } | null;
                  const what = s.action === 'wtr_opt_out' ? 'Opted out of 48-hour week' : s.action === 'wtr_withdraw' ? 'Cancelled 48-hour opt-out' : `${d ? DOC_LABEL[d.kind] : 'Document'} v${d?.version ?? '?'}`;
                  return <tr key={s.id}><td>{what}</td><td className="note" style={{ textAlign: 'right' }}>{fmtDateTime(s.signed_at)}{s.ip ? ` · ${s.ip}` : ''}</td></tr>;
                })}
              </tbody>
            </table></div>
          </section>}

          <section className="panel">
            <h2>Admin only</h2>
            <p className="note" style={{ marginTop: 0 }}>Encrypted. Each view is recorded in the audit trail.</p>
            {admin && <div className="btnrow" style={{ marginBottom: 12 }}><CopyPayroll id={t.id} /><span className="note">Name, date of birth, NI, address, contact and bank details in one go.</span></div>}
            <dl className="kv">
              <dt>Health</dt><dd><Reveal id={t.id} field="health" /></dd>
              <dt>Convictions</dt><dd><Reveal id={t.id} field="convictions" /></dd>
              <dt>Bank</dt><dd>{p?.bank_last4 ? <>Account ending {p.bank_last4} · added {day(p.bank_added_at)}{admin && <><br /><Reveal id={t.id} field="bank" /></>}</> : 'Not added yet'}</dd>
            </dl>
            <BankActions id={t.id} onFile={t.bank_on_file} admin={admin} />
          </section>

          <section className="panel">
            <h2>Recent shifts</h2>
            <div className="tablewrap"><table>
              <tbody>
                {(offers ?? []).map((o) => {
                  const s = o.shifts as unknown as { id: string; client: string; shift_date: string; start_time: string; end_time: string } | null;
                  const off = s ? offSheet.get(s.id) : undefined;
                  return s ? <tr key={o.id}><td><Link href={`/shifts/${s.id}`}>{s.client}</Link><br /><span className="note">{shiftWhen(s)}</span></td><td style={{ textAlign: 'right' }}><span className={`pill ${o.status === 'accepted' ? 'ok' : o.status === 'noshow' ? 'bad' : 'mute'}`}>{OFFER[o.status]}</span>{off && <><br /><span className="pill warn" title={off}>Taken off at site</span><br /><span className="note">{off}</span></>}</td></tr> : null;
                })}
                {!offers?.length && <tr><td className="note">No shifts offered yet.</td></tr>}
              </tbody>
            </table></div>
          </section>
        </div>
      )}
    </>
  );
}

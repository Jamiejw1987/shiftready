# ShiftReady

Staff Selection UK's shift offer app. Consultants add compliant temps (singly or from a KISREC CSV export), temps opt in by text, and shift offers go out by text to active temps within a radius of the site. Temps accept from a private link after confirming their PPE; late responders can join standby.

**Setting it up for the first time? Follow [SETUP.md](SETUP.md).**

## What's in it

- **Consultant sign-in**: one login per consultant, email + password + authenticator app (two-step sign-in). Admin and Consultant roles.
- **Temps**: quick add, bulk CSV import with preview and checks, filters (area, distance from a postcode, job type, status, added by), bulk texts to opted-in temps only, hold/reactivate, GDPR delete (admin).
- **Shifts**: create with duties, pay, PPE, heads and radius; see how many temps it reaches before sending; live board (confirmed, standby, declined) that refreshes every 15 seconds; mark no-show (first person on standby is promoted and texted); cancel shift (booked temps are texted).
- **Temps' pages** (no login, private links in texts): opt in / opt out, view shift, tick PPE, accept or decline, standby, alerts.
- **Texts**: Twilio. Replies YES/START and STOP are handled automatically. Day-before reminders run every evening. Without Twilio keys the app runs in dry-run mode and logs texts without sending.
- **Client portal** (`/portal`): clients sign in with an emailed link, request shifts, see who's confirmed (name and induction flag only), mark attendance and rate temps. Office: Clients (sites, users, view as client, report, contacts export) and Client requests. See SETUP.md.
- **Ongoing workers & no messages**: a "No messages" switch on each worker stops every text, WhatsApp, email and shift offer to them (blocked messages are logged as "suppressed"). Put workers down as ongoing at a client (no end date needed) from their record or the client's page; their messages switch off automatically. Counts and CSV on Reports and each client's page. Needs `supabase/2026-11-16-ongoing-workers.sql`.
- **Import workers (admin, `/temps/import`)**: bring 1,000s of workers over from another system by CSV with nothing sent: names, contact, address, DOB, NI and bank (encrypted), right to work, old-system ID, and the client they work at. Column matching, preview, duplicate matching (mobile, NI, ID) and fill-in-blanks.
- **Chase non-repliers on weekly shifts**: on a multi-day shift's page, "Chase people who haven't replied" lists everyone sent the offer who hasn't said which days they can do, and texts them one reminder each with their own link to pick days (message editable). Anyone chased in the last 12 hours is held back. Needs `supabase/2026-12-08-chase-weekly.sql`.
- **Link for anyone on weekly shifts (`/week/<id>`)**: on a multi-day shift's page, Share shift link / Copy link gives one general link to send from your phone (WhatsApp, groups). People enter their mobile; active temps are added to the shift and texted their own link to pick days (so nobody can pick for someone else), unknown numbers are sent to register, and anyone on hold, blocked by the client, cleared off or with messages off is told to call the office. In the week grid, **Clear off** takes someone off the week without texting them.
- **Pools (`/pools`)**: everyone booked on a shift at a site goes into that site's pool automatically (client name + site postcode), grouped by client. Open a site to see its workers down the left and Mon to Sun across: tap a day to turn it green for the days they want to work, tap a day heading to tick everyone green that day, then mass-text them for short-notice cover. Add or remove people by hand. Needs `supabase/2026-11-23b-pools.sql` (it also fills the pools from everyone already booked).
- **Shift boards (`/boards`)**: one short link showing a set of shifts (e.g. Coventry), texted in one bulk text instead of one text per shift. Pick the shifts on the board, then on Temps select people, press Text selected and choose the board: `{board}` becomes each temp's own short link (`/v/<code>`), so the board knows who they are. Temps see a block per shift (client logo, postcode, time, pay, places left), tap **I want this one**, check the details and go under **Interested** on that shift; nobody is booked until the office rings and confirms. One shift a day, hours limits and client blocks still apply. Set `SHORT_LINK_BASE` (e.g. `ssuk.uk`) to a short domain pointed at the app to make the link shorter. Each board shows how many were texted, opened it and picked, with reminder buttons that only text people who haven't opened it (or opened it without picking), once per send. The Temps list flags anyone who's been texted boards and never opened one, with a filter to find them. Needs `supabase/2026-12-03-shift-boards.sql`.
- **QR clock-in and Hours (`/hours`)**: on a site's Pools page, turn on QR clock-in to make an A4 poster (SSUK logo, QR code, site name) to download or email to the client to print and put up. Workers scan it with their own phone (ShiftReady knows them from the links we text them), take a selfie and allow location, and their time goes on that shift's sign-in sheet. Not booked, off site, no location, by text (IN / OUT) or on someone else's phone is still recorded and waits under Hours > To check. Hours shows this week against last by site, each site's week per worker with the standard SSUK timesheet (PDF / Excel, sent only if you choose), and Reports compare any two periods by client and site. No facial recognition: selfies are checked by eye. Off for a site until its QR code is made. Needs `supabase/2026-12-03c-qr-clock.sql`.
- **Team (admin)**: invite consultants by email, switch off access, set roles and alert mobiles, full audit trail.

## Tech

Next.js 14 (App Router) on Vercel · Supabase (Postgres, Auth, row level security) · Twilio SMS · postcodes.io for postcode lookups.

```
supabase/schema.sql        database tables, security rules, accept/no-show functions
supabase/first-admin.sql   makes your login an admin
src/app/(staff)/           consultant screens: temps, shifts, team
src/app/o/[token]          temp opt-in page
src/app/s/[token]          temp shift offer page
src/app/api/sms/inbound    Twilio reply webhook
src/app/api/cron/reminders day-before reminder job
src/lib/texts.ts           wording of every automatic text
src/app/portal/            client portal (sign-in, requests, attendance, ratings)
src/app/(staff)/clients    client accounts, sites, users, report
src/lib/clients.ts         office alerts, client emails, ratings
```

## Running locally

```
cp .env.example .env.local   # fill in Supabase keys; leave Twilio blank for dry-run
npm install
npm run dev
```

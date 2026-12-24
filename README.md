# NURD Network Scheduler

A lightweight booking calendar for NURD Network calls. Teams can book published open slots or request another Pacific Time. Organizers manage weekly availability, booking status, and manually pasted meeting links.

## Live app

To deploy, enable GitHub Pages with **GitHub Actions** as the source in repository settings, then push to `main`. The workflow in `.github/workflows/pages.yml` publishes the static site at `https://tejshah88.github.io/nurdnetwork-scheduler/`.

## Supabase setup

1. Apply [`supabase/migrations/20261226000000_initial_scheduler_schema.sql`](./supabase/migrations/20261226000000_initial_scheduler_schema.sql) to create the booking tables, Sunday 8 AM–noon Pacific default, row-level security policies, and public booking functions. Then apply the remaining migrations in order to enable organizer invites and request-email notifications.
2. Add organizer email addresses to `public.scheduler_admins`. For example:

   ```sql
   insert into public.scheduler_admins (email)
   values (lower('organizer@example.com'))
   on conflict (email) do nothing;
   ```

   The first organizer must be added this way. Once that organizer signs in, organizers can add additional email addresses from the Organizer dashboard. Each person signs in with their own emailed magic link.
3. In Supabase Auth URL Configuration, set the site URL to the GitHub Pages URL and add that URL to the allowed redirect URLs.
4. Make sure the Email provider is enabled. Organizers sign in with an emailed magic link.
5. Deploy the `booking-notifications` Edge Function with `supabase functions deploy booking-notifications`, then set the function secrets `RESEND_API_KEY` and `RESEND_FROM_EMAIL`. The sender address must be verified with Resend. The function emails organizers and requesters about alternate-time requests. When an organizer confirms a request, the dashboard opens a prefilled Gmail draft with the final details; the organizer reviews and sends it manually.

Instagram is not automatically messaged. Requesters can put their handle in the notes for organizers to follow up manually.

The browser uses the Supabase project URL and publishable key in `app.js`; publishable keys are intended for client apps. Never put a Supabase service-role key in this repository.

## Local preview

Serve this folder with any static HTTP server, then open its local URL. The page imports Supabase JS from `esm.sh`; an internet connection is needed for the app and its database.

## Call and calendar integration

Open slots are generated from each organizer's weekly rules in `America/Los_Angeles`, so daylight-saving changes are handled by the database. Teams may request a different time; organizers can review and approve or decline it. Organizers can paste a Google Meet link onto any booking, delete bookings they no longer need, and open a prefilled Gmail draft for confirmed bookings to review and send manually. Automatic Google Calendar event and Meet creation is not configured yet and will require a Google OAuth integration.

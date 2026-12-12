# Supabase

This project stores BouyonTV's public visitor totals.

- `site_visitor_registry` contains one HMAC-hashed browser ID and last-seen timestamp per visitor for the current year. Older rows are removed as visitors return in a new year.
- The `site-visitors` Edge Function records a visitor and returns today's, this month's, and year-to-date unique browser counts in the Europe/London timezone.
- The site uses a yearly ID in `localStorage`; no IP address or raw browser ID is stored in the database. Clearing browser storage may count a browser again.
- The function is public, checks the project's publishable API key, and restricts browser origins to the site. Its service key stays inside Supabase Edge Function secrets.

The live Supabase project is `lflnnsvggdsmzirwadbs`. The public URL and publishable key are configured in `index.html`; never put a Supabase secret key in client code. Commit migrations and functions, but leave out local CLI state such as `.temp/` and any file with secrets, like `functions/.env`.

Run `supabase --help` to see what the CLI can do, or read the [local development guide](https://supabase.com/docs/guides/local-development).

[Supabase](https://supabase.com) is an open source Postgres development platform.

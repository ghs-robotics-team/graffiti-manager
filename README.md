# Graffiti Build Season Manager

Team Graffiti's build-season site: calendar, weekly status, tasks, purchases,
notes, action items, event planning, roster and finance.

**Live:** https://manager.graffitirobotics.org

## How it's put together

| Piece | What it does |
|---|---|
| `web/index.html` | The whole app (UI + logic). |
| `web/supa.js` | Connects the app to Supabase: sign-in screen, team list, data, photos, live updates, import. |
| `web/config.js` | Supabase project URL + public (anon) key. Safe to be public. |
| `web/supabase.min.js` | Pinned copy of supabase-js 2.120.0. |
| `web/CNAME` | Custom domain for GitHub Pages. |
| `supabase/schema.sql` | Tables, roles and security rules. Re-runnable. |
| `.github/workflows/pages.yml` | Publishes `web/` on every merge to `main`. |
| `test/` | Headless-browser test with a fake Supabase (`node test/e2e.js`). |

**Data:** one `docs` table (`col`, `id`, `data` jsonb), the same collections the
original claude.ai version used (seasons, events, days, weekly, tasks,
purchases, notes, actions, trips, people, sponsors, txns, budgetCats, config).
Roster contact/health/emergency fields are split into `people_private`, which
only mentors can read.

**Who can do what** is enforced in the database (`supabase/schema.sql`):
- Only emails in `team_members` can sign in to anything. Mentors manage the list in Settings.
- Roles: `admin` (site owner), `mentor`, `student`.
- Student limits follow the toggles in Settings → Student permissions
  (checked by the `docs_guard` trigger). Students can never delete for good.

## Making changes (with Claude)

1. Ask Claude for the change in the Graffiti project. Claude works on a branch and opens a pull request.
2. Look over the PR. To try it first, run `cd web && python3 -m http.server` and open it
   (signs in against the real database, so be careful), or run `node test/e2e.js`.
3. Merge. GitHub publishes it within a minute or two.

Database changes go in `supabase/schema.sql` (keep it re-runnable) and are run in
Supabase → SQL Editor.

## Accounts (owned by the team email)
- GitHub org: hosts this repo and the site (Pages).
- Supabase project `graffiti-manager`: sign-in, database, photo storage.
- Email sending for sign-in links: custom SMTP in Supabase → Authentication → Emails.
- GoDaddy: DNS for graffitirobotics.org (CNAME `manager` → `<org>.github.io`).

Note: free Supabase projects pause after a week with no activity. Opening the site
counts as activity; check before the summer break.

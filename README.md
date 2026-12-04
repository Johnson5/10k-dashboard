# The 10k Project

A dark-mode dashboard for a **10,000 km cycling year**, hosted on **one Cloudflare Worker** with persistent SQLite-backed Durable Object storage. Log a daily kilometer total or import your Strava export. **No Strava subscription, API application, OAuth connection, GitHub Pages, or separate Cloudflare Pages project is needed for this version.**

Includes annual progress, kilometers remaining, daily/weekly pace needed, cumulative and weekly graphs, **biggest days only**, days ridden, average riding day, milestones, and a weekly plan to reach 10,000 km. Individual ride rankings, time and climbing are deliberately omitted: daily kilometer totals cannot maintain those accurately.

## Setup

### 1. Deploy the Worker

Push the changes to the branch you want Cloudflare to deploy. Local, uncommitted changes aren't visible to Cloudflare. The GitHub Actions workflow runs checks only.

In Cloudflare **Workers & Pages**, import `Johnson5/10k-dashboard` as a **Worker**, not a Pages/static-only project:

| Setting | Value |
| --- | --- |
| Worker/project name | `10k-dashboard`, matching `wrangler.jsonc` |
| Production branch | `main`, after the changes are pushed there |
| Root directory | Repository root |
| Build command | `npm test && npm run build` |
| Deploy command | `npx wrangler deploy` |
| Node.js | Current Node.js 22+; build variable `NODE_VERSION=22` if needed |

`wrangler.jsonc` binds the generated `dist/` assets and Durable Object to the same Worker. No output-directory or frontend API-URL setting is needed. Disable non-production preview builds unless you deliberately configure isolated storage and secrets for them.

When you approve creating/deploying the app, deploy it. The public dashboard starts with an empty year. `?demo=1` shows clearly labelled sample data and never reads or writes your API.

Cloudflare must support SQLite Durable Objects on your plan. Check current quotas/pricing; free allowances don't guarantee zero charges.

### 2. Set one owner secret

Generate a unique token locally, for example with `openssl rand -hex 32`, and save it in your password manager.

Under your Worker's **Settings → Variables and Secrets**, add:

| Name | Type | Value |
| --- | --- | --- |
| `ADMIN_TOKEN` | **Secret** | Your random token, at least 32 characters |

This is a **runtime secret**, not a Workers Builds variable. Save/deploy the setting when Cloudflare prompts. No Strava settings are required.

**Never put the real token in chat, issues, URLs, frontend source, commits or screenshots.** Enter it directly in Cloudflare and the dashboard's password field.

### 3. Enter daily kilometers

Open the deployed site, leave demo mode, select **Add kilometers**, and unlock with your owner token.

- Choose a date and enter **all kilometers ridden that day**, with up to three decimals (one-meter precision).
- **Save sets/replaces the daily total; it does not increment it.** If you ride 20 km then another 15 km, enter **35**, not 15.
- Recent days have **Edit** and two-step **Delete** controls. To edit an older day, choose its date in the entry form.
- Zero is allowed but doesn't count as a day ridden. Dates must be in the current UTC year and no later than today. Daily totals are capped at 10,000 km to catch unit mistakes.
- The token is held only in JavaScript memory for that tab. **Lock editing** or reload to clear it. It is not stored in cookies, localStorage or sessionStorage.

Mileage is saved in Cloudflare, so it remains available across browsers/devices and deployments. Concurrent edits are revision-checked: a stale save/import is rejected instead of silently overwriting another device's changes.

## Import your Strava CSV when it arrives

Request a bulk export through Strava **Settings → My Account → Download your account → Get Started → Request download**. Strava emails a download link; preparation can take several hours. See [Strava's export instructions](https://support.strava.com/en-us/articles/15401919-how-do-i-export-my-strava-data).

Unzip the archive locally and select **`activities.csv`**, not the complete ZIP, under **Manage mileage → Import your history**.

1. Check the **date**, **distance**, and **activity-type** columns. Column numbers and example values distinguish duplicate headers.
2. **Choose distance units explicitly: kilometers, meters or miles.** Some Strava exports contain two `Distance` columns using different units. Units are never inferred from the size of a number.
3. Keep **Keep existing daily totals** selected unless you deliberately want to replace overlapping dates.
4. Select **Preview import**. Review every proposed daily total, exclusions, overlaps and the projected annual total.
5. Confirm with **Import these daily totals**. Nothing is written before that.

The original CSV is parsed **in your browser**, not uploaded or committed. Only the normalized current-year `{ date, distanceKm }` records are sent to the Worker. Activity names, routes, IDs, timestamps and other private columns aren't transmitted.

### Formats and merging

- Supports common English and Dutch Strava headers, quoted commas/newlines, escaped quotes, UTF-8 BOM, CRLF, comma/semicolon/tab separators, duplicate headers, ISO dates and English/Dutch month-name dates such as `Dec 3, 2026, 8:00:00 AM` or `3 mrt 2026, 12:34:56`.
- Numeric dates such as `03/04/2026` are **rejected as ambiguous**, not guessed. Dates are read as calendar dates **as written**, without browser timezone shifts.
- Activity exports require an activity-type column. Cycling includes ride, virtual ride, mountain/gravel bike, e-bike/e-mountain bike, handcycle and velomobile, plus Dutch `Fietsrit` and `Virtuele fietsrit`. Other sports, other years and future dates are skipped and counted in the preview.
- Included activities on the same date are summed. Identical repeated activity IDs are skipped; conflicting duplicates are errors. Without an ID column, repeated rows within one file cannot be deduplicated—check the preview.
- Distances are rounded to the nearest meter before daily aggregation. Thousands separators aren't supported; decimal commas are accepted in semicolon-separated files and the Dutch Strava `Afstand` column.
- **Keep existing** imports only missing dates. **Replace matching dates** sets those dates to the CSV's totals; it never adds the CSV total on top of existing data or deletes dates absent from the file.
- Reimporting the same CSV won't double the annual total. If the file includes only part of an existing day, keep that day or enter its complete total manually.
- The whole batch is validated before one atomic write. A malformed included row rejects the import; it never becomes a partial-success total.
- Files are limited to **20 MB / 50,000 rows**, producing at most 366 daily records. The actual export's format can be checked when it becomes available; unsupported dates/columns produce explicit errors.

A simple daily-total CSV is supported too: choose **Daily totals (no activity type)** and the correct units.

```csv
date,distanceKm
2026-01-01,42.5
2026-01-02,18.75
```

Keep a private copy of your export and daily records as a backup. This app isn't a replacement for retaining your source data.

## Local development

Requires a current Node.js 22+ release and npm.

```sh
npm ci
npm run dev
```

Open <http://localhost:5173> for the full local Worker or <http://localhost:5173/?demo=1> for read-only sample data. To edit locally, put a **separate development-only token** in an ignored `.dev.vars` file:

```dotenv
ADMIN_TOKEN=replace-with-a-private-random-development-token-at-least-32-characters
```

Restart Wrangler after setting it. Local Durable Object data stays in ignored `.wrangler/` and doesn't deploy. Frontend edits require `npm run build` or a dev-command restart; Worker source is watched.

```sh
npm test
npm run worker:check
```

These commands test/build/bundle with `--dry-run`; **they do not deploy**. The build copies only `index.html`, `src/` and `assets/` into a clean `dist/`, excluding Worker code, secrets, tests and local configuration. Fonts load from Google Fonts with system fallbacks.

After explicitly approving a deployment, you can alternatively use `npx wrangler login` followed by `npm run deploy`. Set the runtime secret through Cloudflare or the private interactive prompt `npx wrangler secret put ADMIN_TOKEN`.

## Storage, privacy and upgrading

The dashboard and **`GET /api/progress` are public**, including daily dates/distances and annual totals. Anyone can read them directly; same-origin checks aren't read authentication. Publish only if revealing these riding patterns is acceptable. Only authenticated owner requests can write or delete.

All API responses are `no-store`. Writes require the bearer token and a matching revision; foreign browser origins are rejected. Unknown `/api`, `/admin` and retired `/auth` routes return JSON errors, not HTML.

Days are stored separately per calendar year, with integer meters to avoid rounding drift. A new UTC year starts with an empty view; previous years remain stored. Charts fill missing days with zero and use Monday–Sunday weeks. The cumulative graph shows actual totals through today and a dashed, steady goal pace from zero at the start of January 1 to 10,000 km at the end of December 31. Its inspector compares each day's recorded total with the goal pace at that day's end. Required pace uses remaining fractional days and reaches zero once the goal is complete.

The weekly plan uses ISO week numbers and shows additional kilometers for each remaining week, plus the projected year-to-date total at its end. It distributes the remaining distance evenly over the remaining time, so partial current and final weeks receive proportional targets. This week's target is additional distance from now, not its full weekly total. Suggestions recalculate with time and mileage changes; they are not saved commitments.

**Upgrading the already-deployed OAuth version:** use the same Worker name, `STRAVA_CONNECTION` binding, `StravaConnection` class and existing `v1` migration. Their legacy names are retained intentionally to keep the deployed Durable Object and its data. No new namespace/migration is needed. On the first progress request, valid cached schema-v2 daily history is preserved, and obsolete OAuth tokens/state/cache are deleted. Malformed/unsupported legacy history fails explicitly without erasing the original storage.

Remove obsolete `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `STRAVA_ATHLETE_ID` and `STRAVA_REDIRECT_URI` runtime settings. If you previously authorized an API app, revoke it in Strava **Settings → My Apps**. The new app never calls Strava or refreshes tokens. Keep `ADMIN_TOKEN`, or rotate it if necessary.

Don't rename/delete the Worker, Durable Object class/binding or migration casually: that can disconnect/delete the mileage. Cloudflare runtime secret rotation locks out old tokens; browser tabs must unlock with the new one. `keep_vars: true` preserves dashboard-managed text settings on later deployments, but no text settings are required.

| Problem | Action |
| --- | --- |
| `ADMIN_SETUP_REQUIRED` | Set a runtime **Secret** named `ADMIN_TOKEN`, at least 32 characters. |
| `UNAUTHORIZED` | Unlock with the matching owner token; check whether it was rotated. |
| `CONFLICT` | Another tab/device changed the data. Review refreshed totals, then retry. |
| CSV error | Check selected columns, units and supported date formats. No partial import was saved. |
| Snapshot warning | Displayed data may be stale; check the network/Worker and refresh. |
| `LEGACY_DATA_INVALID` | Existing cached history couldn't be safely converted. Inspect the old storage privately before retrying; don't delete it blindly. |
| Site/API missing | Deploy the complete Worker plus built assets, not a static-only/Pages project. |

Nothing is deployed or created by installation, local preview, tests or a dry-run build. External deployment/resource actions require approval.

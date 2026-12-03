# The 10k Project

A dark-mode dashboard for a **10,000 km cycling year**, hosted entirely on **one Cloudflare Worker**. The Worker serves the frontend and connects securely to Strava. GitHub stores the code; **GitHub Pages and a separate Cloudflare Pages project are not needed**.

The dashboard includes current-year distance, remaining distance, daily/weekly pace needed, cumulative and weekly graphs, biggest rides/days, milestones, ride count, riding time, and climbing.

**Nothing is deployed by installing, testing, building, or running locally.** Creating a Cloudflare project, connecting Git deployment, and running deployment commands are external actions: only do them when you approve publishing.

## Local preview

Requires a current Node.js 22+ release and npm.

```sh
npm ci
npm run dev
```

Open <http://localhost:5173> for the full local Worker and dashboard. Without Strava configuration it shows setup instructions, not a fake live total. Open <http://localhost:5173/?demo=1> for clearly labelled sample data; demo mode never calls Strava or the API.

`npm run dev` builds the frontend first, then starts Wrangler locally. After editing frontend files, run `npm run build` in another terminal or restart the dev command. Worker source changes are watched by Wrangler. Local Durable Object data stays in ignored `.wrangler/`. Fonts load from Google Fonts, with local sans-serif fallbacks.

```sh
npm test
npm run worker:check
```

The second command builds the frontend and bundles the Worker with `--dry-run`; it does not deploy. The build copies only `index.html`, `src/`, and `assets/` into a clean `dist/`. No Worker code, secrets, or local configuration files become public assets.

## How it works

```text
Browser ---- one Cloudflare Worker hostname
                 |                  |
             / and assets     /api/progress
                                    |
                           one Durable Object
                         private tokens + cache
                                    |
                         Strava activity API / OAuth
```

- The frontend always fetches **same-origin `/api/progress`**. There is no frontend API URL, CORS allowlist, or build-time Strava configuration.
- Worker routes `/api/*`, `/admin/*`, and `/auth/*` run before static assets. Unknown API/auth/admin routes return JSON errors, never the dashboard HTML.
- The public API returns annual totals, dated daily distance/ride-count summaries, and dates/distances for the five longest rides. It never returns activity names, IDs, routes, athlete details, or tokens.
- The Worker requests `read,activity:read_all` so **private and followers-only rides also count**. Strava's athlete stats endpoint is deliberately not used: its documented totals only include activities visible to Everyone.
- It paginates activities for the **current UTC calendar year** through the sync time. Cycling includes `Ride`, `MountainBikeRide`, `GravelRide`, `VirtualRide`, `EBikeRide`, `EMountainBikeRide`, `Handcycle`, and `Velomobile`. Future-dated activities and other sports do not count.
- These are summed activity distances, not an exact reproduction of every Strava profile statistic. Strava's grouping, processing delays, and local-time year boundaries can differ.
- Cumulative distance stays flat on rest days. Weekly bars are non-cumulative, Monday–Sunday, with partial first/current weeks. Hover/tap or use the keyboard-accessible sliders to inspect values. Days and weeks use UTC, including leap years.
- Required daily/weekly pace uses remaining fractional calendar days/weeks, not just planned riding days. It becomes zero when the goal is complete.
- Biggest days combine rides starting on the same UTC date; biggest rides rank individual activities. Both show up to five entries, highest distance first, with more recent dates first on ties.
- Totals/history are cached for 15 minutes. Open visible dashboards check every 15 minutes and on return to the tab; with no visitors, no polling happens.
- Tokens stay in a **SQLite-backed Durable Object**, not KV or the browser. Refreshes are serialized, and rotated refresh tokens are saved before more upstream work. Authorization state expires after 10 minutes and is single-use.
- A rejected access token triggers only one refresh/retry per page. Rate-limit failures back off for 15 minutes; other upstream service failures for one minute. Failed/partial reads never replace a successful snapshot.
- Maximum 50 pages (10,000 activities across all sports) per sync and a 20-second upstream deadline. Exceeding either reports an error, never a partial distance.

## Setup

You need this GitHub repository, a Cloudflare Workers account, and a **free Strava account**. A Strava subscription is not needed to register an API application or read your own rides.

**Never paste client secrets, admin tokens, access/refresh tokens, authorization links, or callback codes into chat, issues, or commits.**

### 1. Create a Cloudflare Worker from the repository

First, push these files to the Git branch you intend to deploy. An uncommitted local worktree is not visible to Cloudflare. The included GitHub Actions workflow only runs checks; it does not publish anywhere.

In Cloudflare **Workers & Pages**, create an application by importing the GitHub repository `Johnson5/10k-dashboard`. Choose a **Worker**, not a Pages or static-only project.

Use these build settings:

| Setting | Value |
| --- | --- |
| Worker/project name | `10k-dashboard` (must match `name` in `wrangler.jsonc`) |
| Production branch | `main`, after these changes are merged/pushed there |
| Root directory | Repository root |
| Build command | `npm test && npm run build` |
| Deploy command | `npx wrangler deploy` |
| Node.js | Current Node.js 22+; set build variable `NODE_VERSION=22` if needed |

Cloudflare installs npm dependencies from the repository. No build output directory setting is needed: `wrangler.jsonc` already binds `dist/` as static assets alongside the Worker entry point and SQLite Durable Object.

For now, disable non-production preview builds. This is a single-athlete connection; there is no separate staging/OAuth configuration.

When you approve creating/deploying the app, save and deploy. Cloudflare will provision the Worker and its Durable Object binding. Note the resulting hostname, normally:

```text
https://10k-dashboard.YOUR-SUBDOMAIN.workers.dev
```

The dashboard will load immediately, with setup instructions until Strava is configured. The `?demo=1` preview works without credentials.

Cloudflare must support SQLite Durable Objects on your account/plan. Check current quotas and pricing; free allowances are not a guarantee of zero charges.

### 2. Register a free Strava API application

Go to <https://www.strava.com/settings/api> while signed into the athlete account you want to track.

1. Create an application. Keep its **Client ID** and **Client Secret** privately.
2. Set its website to your Worker URL.
3. Set **Authorization Callback Domain** to your Worker hostname only, e.g. `10k-dashboard.YOUR-SUBDOMAIN.workers.dev` (no `https://`, path, or trailing slash).
4. Find your numeric athlete ID in your Strava profile URL, e.g. `https://www.strava.com/athletes/12345678`.

Strava may require additional app details or API approval. Review the [Strava API agreement](https://www.strava.com/legal/api) and [brand guidelines](https://developers.strava.com/guidelines/) before publishing; your consent to make data public does not override Strava's terms. This is a single-athlete integration, not a multi-user service.

### 3. Add Worker runtime variables and secrets

In your Cloudflare Worker, open **Settings → Variables and Secrets**. Add the following **runtime** settings:

| Name | Type | Value |
| --- | --- | --- |
| `STRAVA_CLIENT_ID` | Text | Your app's numeric client ID as a string |
| `STRAVA_ATHLETE_ID` | Text | Your numeric athlete ID; other accounts are rejected |
| `STRAVA_REDIRECT_URI` | Text | `https://10k-dashboard.YOUR-SUBDOMAIN.workers.dev/auth/callback` |
| `STRAVA_CLIENT_SECRET` | Secret | Your Strava app client secret |
| `ADMIN_TOKEN` | Secret | A unique random token with at least 32 characters |

Generate the admin token locally, e.g. `openssl rand -hex 32`, and save it in a password manager. Enter secret values directly in Cloudflare's secret fields, never in the frontend or Git.

These are **not Workers Builds variables**: build variables only exist while compiling and are unavailable to the running Worker. Save/deploy the runtime settings when Cloudflare prompts.

`keep_vars: true` in `wrangler.jsonc` preserves dashboard-managed text variables on later Git/CLI deployments. Secrets are managed separately by Cloudflare. Do not add blank versions of these variables to the Wrangler file, which would overwrite your configured values.

### 4. Authorize your athlete account

Use a private terminal running **Bash**. This reads the admin token without echoing it or putting its value in shell history:

```bash
WORKER_URL="https://10k-dashboard.YOUR-SUBDOMAIN.workers.dev"
read -r -s -p "Admin token: " ADMIN_TOKEN
printf '\n'
printf 'Authorization: Bearer %s\n' "$ADMIN_TOKEN" |
  curl --fail-with-body --silent --show-error \
    --request POST --header @- "$WORKER_URL/admin/connect"
unset ADMIN_TOKEN
```

Open the returned `authorizationUrl` privately within 10 minutes. Sign into **the configured Strava athlete**, grant the requested permissions including private activities, and complete the callback. You should see **Strava connected**.

Do not share the authorization or callback URL. Starting authorization again invalidates the previous pending link. If you deny access, use the wrong athlete, omit private-activity permission, or let state expire, generate a fresh link.

Return to the Worker root URL and refresh the dashboard. Leave demo mode if `?demo=1` is in the URL. No manually copied Strava refresh token is needed; OAuth stores it server-side.

### Optional: deploy from a local terminal

After you approve publishing, instead of Git-connected deployment:

```sh
npx wrangler login
npm run deploy
```

`npm run deploy` builds and deploys **both** the frontend and backend. Keep the Worker name stable so the connection stays with its Durable Object.

Configure runtime text variables in the Cloudflare dashboard as above. Secrets can alternatively be entered with private interactive CLI prompts:

```sh
npx wrangler secret put STRAVA_CLIENT_SECRET
npx wrangler secret put ADMIN_TOKEN
```

Wrangler may ask to create the named Worker if it does not exist. This is an external resource action requiring your approval.

### Local live-data development

For local OAuth, use a **separate development Strava app** with callback domain `localhost`. Put all five local values in an ignored `.dev.vars` file:

```dotenv
STRAVA_CLIENT_ID=your-development-client-id
STRAVA_ATHLETE_ID=your-athlete-id
STRAVA_REDIRECT_URI=http://localhost:5173/auth/callback
STRAVA_CLIENT_SECRET=your-development-client-secret
ADMIN_TOKEN=your-unique-long-random-development-admin-token
```

Run `npm run dev` and perform the same admin/OAuth flow against `http://localhost:5173`. The dashboard and backend run on this one origin locally too. Use `localhost` consistently, not a mixture with `127.0.0.1`. Local storage and credentials never deploy.

## Privacy and maintenance

The dashboard and summary API are **public**, including aggregates derived from your private rides. **Daily dates/distances/counts and dates/distances of your five longest rides are public**, not just the annual total. Names, routes and activity IDs remain private, but dates/distances can reveal riding patterns.

Same-origin browser access is not authentication: anyone can call `/api/progress` directly. Do not publish if this is unacceptable. Only the admin bearer token can initiate authorization, and only the configured athlete can connect.

To disconnect, revoke the app under Strava **Settings → My Apps**. Previously cached data can remain visible for up to 15 minutes; old tokens remain in private storage until replaced/deleted. To remove the site/API immediately, disable/delete the Worker; also delete its Durable Object storage if you want stored data removed. Revoking Strava alone does not delete the public site.

Rotate secrets in Cloudflare's runtime settings or with `wrangler secret put`. If changing athlete IDs, repeat OAuth; the Worker refuses tokens stored for a different configured athlete. Do not casually rename the Worker, Durable Object binding/class, or remove its migration: that can disconnect/delete the stored connection.

### Updating an earlier deployment

If you already deployed the old `10k-dashboard-api` Worker, **retain that `name` in `wrangler.jsonc` and use the same project**, rather than renaming it to `10k-dashboard`. Deploying the assets to that existing Worker preserves its Durable Object connection. Update the Strava website/callback settings and `STRAVA_REDIRECT_URI` if the hostname changes.

The dashboard no longer needs `DASHBOARD_API_URL`, `DASHBOARD_ORIGIN`, `config.js`, or GitHub Pages. Disable any old Pages publishing separately. Cached totals-only responses are bypassed by `schemaVersion: 2`; no new storage migration or authorization is needed if the existing connection already granted `activity:read_all`.

## Troubleshooting

| Symptom/error | Action |
| --- | --- |
| Setup instructions / `CONFIGURATION_REQUIRED` | Add all runtime settings under Worker **Variables and Secrets**, not build variables. |
| `NOT_CONNECTED` | Complete the private admin/OAuth flow. |
| Site files missing | Use the full Worker project and build command, not a static-only upload or Pages project. |
| `ORIGIN_NOT_ALLOWED` | Open the dashboard on the Worker's own hostname; separate frontend hosting is no longer configured. |
| `INVALID_OR_EXPIRED_STATE` | Generate a new authorization URL and use it once within 10 minutes. |
| `INVALID_CALLBACK` / Strava redirect error | Match the hostname, Strava callback domain, and runtime `STRAVA_REDIRECT_URI`. |
| `WRONG_ATHLETE` / `ACTIVITY_SCOPE_REQUIRED` | Reauthorize the configured account with private-activity permission. |
| `REAUTHORIZATION_REQUIRED` | Check the app secret and repeat authorization; access may have been revoked. |
| `STRAVA_RATE_LIMITED` | Wait 15 minutes; don't repeatedly refresh or create more clients. |
| `STRAVA_TIMEOUT` / `STRAVA_ACTIVITIES_ERROR` | Retry later; inspect logs without copying secrets or OAuth URLs into reports. |
| `ACTIVITY_LIMIT_EXCEEDED` | The year exceeds the pagination safety limit; no partial total is shown. |
| Last snapshot warning | The visible numbers/graphs are from the displayed last successful sync, not the failed refresh. |

Refresh honors the 15-minute server cache. Corrected/deleted rides appear on the next successful sync. A new UTC year clears the previous-year view. Graphs use actual dated activity distances, never interpolation from an annual total. Demo history is synthetic and clearly labelled.

# link-proxy

Stable short links that redirect to destinations you can change later. A Cloudflare Worker with a D1 database, an admin page behind Cloudflare Access, and per-link visit counts.

It is written in [Effect](https://effect.website) throughout: the Worker is an Effect program, the admin page is a [Foldkit](https://foldkit.dev) app, and the infrastructure is an [Alchemy](https://alchemy.run) stack.

`https://go.wsiwiec.com/portfolio` → any `https` URL, and the target can be changed without touching links already shared.

It serves several hostnames, each with its own set of links: `go.wsiwiec.com` for general short links and `github.wsiwiec.com` for GitHub shortcuts.

## Behaviour

- `GET /:slug` answers with a 302 (or 307) and `Cache-Control: no-store`. Unknown and disabled slugs return 404.
- Slugs are 1–64 lowercase letters, digits and inner hyphens. `api`, `admin` and `healthz` are reserved. Lookups ignore case and a trailing slash.
- The special slug `_root` is the mapping for a bare hostname (`https://go.wsiwiec.com/`).
- The special slug `_fallback` catches every path on its hostname that has no link of its own and appends that path to its destination. With `_fallback` on `github.wsiwiec.com` set to `https://github.com/VV01T3K`, `github.wsiwiec.com/link-proxy/issues` goes to `https://github.com/VV01T3K/link-proxy/issues`. A named link always wins, a paused link stays paused, and the bare hostname goes to the fallback address when it has no `_root`.
- A fallback refuses paths that are not pages: anything with a part starting with a dot or underscore (`/.git/config`, `/_profiler`) or ending in an asset, script or config extension (`/favicon.ico`, `/js/app.js`). These come from vulnerability scanners and from browsers on their own, so they get a 404 and are not counted. File views such as `/repo/blob/main/.gitignore` still pass. If a real destination is refused, give it a named link.
- Without a `_root` or `_fallback`, anything undefined returns 404.
- Destinations can be any `https` URL, except links back to the proxy itself. To restrict them, set `ALLOWED_HOSTS` in `alchemy.run.ts` to a comma-separated list of exact hostnames, e.g. `github.com,gist.github.com`.
- The incoming query string is never forwarded to the destination.
- Edits take effect immediately.
- Visits are counted per link per day; see [Visit statistics](#visit-statistics).
- `GET /healthz` returns `ok` for uptime checks.

## Visit statistics

Each link shows its visits, unique visitors and a bar per day for the last 30 days. **Stats** on a row opens the last 30 days in detail: countries, referring sites, and for a `_fallback` link the paths that were passed through.

- **Visits** are clicks by people. Requests from crawlers, link-preview fetchers (Slack, Discord, WhatsApp and similar), uptime monitors and scripted clients still get redirected but are tallied separately as bots. `HEAD` requests are not counted at all.
- **Unique visitors** are counted per link per day and summed, so someone who clicks on two different days counts twice.
- **Recent visits** lists the latest 50 visits by people with the exact time, country, referring site and whether it was that visitor's first visit to the link that day. It shows when a link was opened, not by whom; to tell people apart, give each of them a link of their own.
- **Countries** come from Cloudflare. **Referring sites** are stored as a hostname only, never the full address.

What is stored about a visitor: nothing that identifies them. To tell whether a visitor was already counted today, the Worker computes a one-way fingerprint from the IP address, the browser identity and a random salt that changes every day. The IP address itself is never written. A scheduled job runs daily and deletes fingerprints and salts from past days, after which they cannot be linked to a person or to another day. Each visit's time, country and referring hostname are logged without anything that identifies the visitor. Country, referrer and path breakdowns and the visit log are kept for 90 days; visit and unique totals are kept indefinitely.

Clicks recorded before this feature was deployed have no unique-visitor or breakdown data.

## How it is built

| Part | Where | Built on |
| --- | --- | --- |
| Infrastructure: D1 database, Access application, Worker, domains, cron | `alchemy.run.ts` | Alchemy 2 (`@alchemy.run/cloudflare`) |
| Admin API spec, shared by the Worker and the admin page | `src/shared/api.ts` | `effect/http-api` (`HttpApi`) |
| Worker: redirects, API handlers, visit stats, daily cleanup | `src/worker/` | Effect 4, `@effect/sql-d1`, `effect/jose` |
| Admin page | `src/admin/`, `admin/index.html` | Foldkit, built with Vite |

The admin page calls the API through a client derived from the same `HttpApi` value the Worker implements, so a change to a path or a shape fails to compile on both sides.

## Deploy

Needs a Cloudflare account with `wsiwiec.com` on Cloudflare DNS, and [Bun](https://bun.sh).

```bash
bun install
bunx alchemy profile edit --add Cloudflare   # connect Alchemy to the account, once
```

Put the Access settings in `.env` (git-ignored). They are read at deploy time:

```bash
ACCESS_ALLOWED_EMAILS=you@example.com           # who may use the admin page, comma-separated
ACCESS_SERVICE_TOKEN_IDS=                       # optional: Access service tokens for scripts, comma-separated
ACCESS_APPLICATION_ID=                          # optional: an Access application made by hand, to take over
```

Then:

```bash
bun run plan     # what would change
bun run deploy   # deploys the prod stage
```

The deploy creates or updates, in one go:

- the D1 database `link-proxy`, applying any new file in `migrations/`;
- the Cloudflare Access application in front of `go.wsiwiec.com/admin` and `go.wsiwiec.com/api`, with an Allow policy for `ACCESS_ALLOWED_EMAILS` and, if set, a Service Auth policy for `ACCESS_SERVICE_TOKEN_IDS`;
- the Worker `link-proxy` with the admin page as its static assets, a custom domain for each hostname, and the daily cleanup cron.

The Worker gets the Access application's AUD tag from the deploy itself, so nothing needs copying by hand. It checks the signed token Access attaches to each request, so the API stays closed if the Access application is ever removed or pointed at the wrong path.

Production state is kept in the Cloudflare account; other stages keep theirs in `.alchemy/`.

### Moving an existing Wrangler deployment to Alchemy

The first `alchemy deploy` against resources Wrangler created must adopt them rather than create new ones:

```bash
bunx alchemy deploy --stage prod --adopt
```

- The D1 database is adopted by its name, `link-proxy`. Its migration history is copied from Wrangler's `d1_migrations` table into Alchemy's `__alchemy_migrations`, so no migration runs twice. The old table is left as it was.
- The Worker is adopted by its name, `link-proxy`, with its custom domains.
- To keep the Access application made in the dashboard, and its AUD tag, set `ACCESS_APPLICATION_ID` to its id (in Zero Trust, the application's overview page). Its policies are replaced by the ones in `alchemy.run.ts`, so list every email and service token that should keep access. Without the id, Alchemy creates a new application and the Worker uses its AUD tag.

Take a backup first (see [Backup](#backup)).

### Hostnames

To add or change a hostname, edit `LINK_HOSTS` in `alchemy.run.ts` and deploy. The first hostname carries the admin page and API, and is the only one Cloudflare Access covers; the others serve redirects only.

## Admin page

Open `https://go.wsiwiec.com/admin`. Cloudflare asks you to log in, then shows the page.

From the page you can:

- add a link on any hostname, edit its destination (Enter or Save), switch between 302 and 307, pause it with the checkbox, copy its URL, or delete it;
- see each link's total visits and a bar per day for the last 30 days;
- open **History** to see every change and who made it, and **Undo** any of them.

How long a login lasts is the session duration set on the Access application. "Sign out" ends the Access session.

## API for scripts

Scripts use the same API as the page, authenticated with an Access **service token** instead of a login:

1. In Zero Trust, under **Access → Service Auth**, create a service token and save its Client ID and Client Secret.
2. On the `link-proxy` application, add a second policy with action **Service Auth** that includes that token.

```bash
export LP=https://go.wsiwiec.com
AUTH=(-H "CF-Access-Client-Id: <client id>" -H "CF-Access-Client-Secret: <client secret>")

# Create or replace (status_code and enabled are optional; defaults are 302 and true)
# Links are addressed as /api/redirects/<hostname>/<short name>
curl -X PUT "$LP/api/redirects/go.wsiwiec.com/portfolio" "${AUTH[@]}" \
  -d '{"destination_url": "https://github.com/octocat", "status_code": 302, "enabled": true}'

curl "$LP/api/redirects/go.wsiwiec.com/portfolio" "${AUTH[@]}"            # read one
curl "$LP/api/redirects" "${AUTH[@]}"                                     # list all, with visit counts
curl -X DELETE "$LP/api/redirects/go.wsiwiec.com/portfolio" "${AUTH[@]}"  # delete
curl "$LP/api/audit?limit=50" "${AUTH[@]}"                                # recent changes, newest first
```

`PUT` replaces the whole mapping, so send every field you want to keep. Deleting a link keeps its visit counts, so they return if the link is restored.

### Backup

```bash
bunx wrangler d1 export link-proxy --remote --output backup.sql   # everything, including history and counts
```

## Development

```bash
bun run dev         # the whole stack locally: Worker in workerd, local D1, admin page from Vite at /admin/
bun run test        # the Worker over HTTP, in workerd with a local D1
bun run typecheck   # the Worker, the admin page, the stack and the tests
bun run build       # the admin page alone, into dist/
```

`bun run dev` needs no Cloudflare account: the Access application is not created locally, and the Worker signs every request to `localhost` in as `dev@localhost` instead.

New tables or columns go in a new file under `migrations/`; the next `dev` or `deploy` applies it.

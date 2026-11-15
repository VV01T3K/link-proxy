# link-proxy

Stable short links that redirect to destinations you can change later. A Cloudflare Worker with a D1 database, an admin page behind Cloudflare Access, and per-link visit counts.

`https://go.wsiwiec.com/portfolio` → any `https` URL, and the target can be changed without touching links already shared.

## Behaviour

- `GET /:slug` answers with a 302 (or 307) and `Cache-Control: no-store`. Unknown and disabled slugs return 404.
- Slugs are 1–64 lowercase letters, digits and inner hyphens. `api`, `admin` and `healthz` are reserved. Lookups ignore case and a trailing slash.
- The special slug `_root` is the mapping for the bare domain (`https://go.wsiwiec.com/`). Without it, the bare domain returns 404.
- Destinations can be any `https` URL, except links back to the proxy itself. To restrict them, set `ALLOWED_HOSTS` in `wrangler.jsonc` to a comma-separated list of exact hostnames, e.g. `github.com,gist.github.com`.
- The incoming query string is never forwarded to the destination.
- Edits take effect immediately.
- Each followed link adds one to that link's count for the day. Nothing about the visitor is stored, so these are clicks, not unique visitors. `HEAD` requests are not counted.
- `GET /healthz` returns `ok` for uptime checks.

## Deploy

Needs a Cloudflare account with `wsiwiec.com` on Cloudflare DNS.

### 1. Worker and database

```bash
npm install
npx wrangler login
npx wrangler d1 create link-proxy
```

Copy the printed `database_id` into `wrangler.jsonc`, replacing `REPLACE_WITH_D1_DATABASE_ID`. Then:

```bash
npm run migrate      # creates the tables in the remote database
npx wrangler deploy
```

The deploy creates the DNS record and certificate for `go.wsiwiec.com`. To use a different hostname, change `routes` in `wrangler.jsonc`.

Public redirects work from this point. The admin API rejects every request until step 3 is done.

### 2. Cloudflare Access

Access is Cloudflare's login screen. It sits in front of the admin paths and only lets you through. It is free for up to 50 users; signing up for Zero Trust may ask for a payment card even on the free plan.

In the Cloudflare dashboard, open **Zero Trust**. Menu names move around between dashboard versions, so treat these as a guide:

1. If this is your first time, choose a **team name**. Your team domain is `<team-name>.cloudflareaccess.com`.
2. Under **Settings → Authentication**, check the login methods. "One-time PIN" (a code emailed to you) is on by default; you can add GitHub if you prefer.
3. Under **Access → Applications**, add a **Self-hosted** application:
   - Name: `link-proxy`
   - Two public hostnames: `go.wsiwiec.com` with path `admin`, and `go.wsiwiec.com` with path `api`
   - Do not add the bare hostname without a path, or visitors would need to log in to follow a link.
4. Add a policy with action **Allow** that includes only your email address.
5. After saving, open the application and copy its **Application Audience (AUD) Tag**.

### 3. Connect the two

Put the team domain and the AUD tag into `vars` in `wrangler.jsonc`:

```jsonc
"ACCESS_TEAM_DOMAIN": "<team-name>.cloudflareaccess.com",
"ACCESS_AUD": "<the AUD tag>"
```

Then run `npx wrangler deploy` again. Neither value is a secret.

The Worker checks the signed token Access attaches to each request, so the API stays closed if the Access application is ever removed or pointed at the wrong path.

## Admin page

Open `https://go.wsiwiec.com/admin`. Cloudflare asks you to log in, then shows the page.

From the page you can:

- add a link, edit its destination (Enter or Save), switch between 302 and 307, pause it with the checkbox, copy its URL, or delete it;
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
curl -X PUT "$LP/api/redirects/portfolio" "${AUTH[@]}" \
  -d '{"destination_url": "https://github.com/octocat", "status_code": 302, "enabled": true}'

curl "$LP/api/redirects/portfolio" "${AUTH[@]}"            # read one
curl "$LP/api/redirects" "${AUTH[@]}"                      # list all, with visit counts
curl -X DELETE "$LP/api/redirects/portfolio" "${AUTH[@]}"  # delete
curl "$LP/api/audit?limit=50" "${AUTH[@]}"                 # recent changes, newest first
```

`PUT` replaces the whole mapping, so send every field you want to keep. Deleting a link keeps its visit counts, so they return if the link is restored.

### Backup

```bash
npx wrangler d1 export link-proxy --remote --output backup.sql   # everything, including history and counts
```

## Development

```bash
echo 'DEV_ACCESS_EMAIL=dev@localhost' > .dev.vars   # local stand-in for the Access login, git-ignored
npm run migrate:local                     # create the tables in the local database
npm run dev                               # http://localhost:8787, admin page at /admin
npm test                                  # runs inside the Workers runtime
npm run typecheck
npm run types                             # regenerate worker-configuration.d.ts after editing wrangler.jsonc
```

`npm run dev` assumes the default port 8787. `DEV_ACCESS_EMAIL` only takes effect for requests to `localhost`, so it cannot open the deployed site.

New tables or columns go in a new file under `migrations/`, applied with `npm run migrate`.

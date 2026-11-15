import type { Actor } from "./auth";
import type { Site } from "./hosts";
import { type Env, json, methodNotAllowed, readJsonObject } from "./http";
import {
  type StatusCode,
  FALLBACK_SLUG,
  ROOT_SLUG,
  isManageableSlug,
  isStatusCode,
  parseAllowedHosts,
  validateDestination,
} from "./validation";

export interface RedirectRecord {
  host: string;
  slug: string;
  destination_url: string;
  status_code: StatusCode;
  enabled: boolean;
  updated_at: string;
}

export interface RedirectWithVisits extends RedirectRecord {
  visits_total: number;
  /** One count per UTC day, oldest first, ending today. */
  visits_daily: number[];
}

export interface AuditEntry {
  id: number;
  at: string;
  action: "put" | "delete";
  host: string;
  slug: string;
  actor: string;
  previous: RedirectRecord | null;
  current: RedirectRecord | null;
}

interface RedirectRow extends Omit<RedirectRecord, "enabled"> {
  enabled: number;
}

interface AuditRow extends Omit<AuditEntry, "previous" | "current"> {
  previous: string | null;
  current: string | null;
}

const VISIT_DAYS = 30;
const AUDIT_DEFAULT_LIMIT = 50;
const AUDIT_MAX_LIMIT = 200;
const PUT_FIELDS = new Set(["destination_url", "status_code", "enabled"]);
const DAY_MS = 24 * 60 * 60 * 1000;

export async function getRedirect(env: Env, host: string, slug: string): Promise<RedirectRecord | null> {
  const row = await env.DB.prepare("SELECT * FROM redirects WHERE host = ? AND slug = ?")
    .bind(host, slug)
    .first<RedirectRow>();
  return row ? { ...row, enabled: row.enabled === 1 } : null;
}

export async function recordVisit(env: Env, host: string, slug: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO visits (host, slug, day, count) VALUES (?, ?, ?, 1)
     ON CONFLICT (host, slug, day) DO UPDATE SET count = count + 1`,
  )
    .bind(host, slug, dayOf(Date.now()))
    .run();
}

/** Handles `/api/redirects*` and `/api/audit` for an already-authenticated caller. */
export async function handleRedirectsApi(
  request: Request,
  env: Env,
  url: URL,
  site: Site,
  path: string,
  actor: Actor,
): Promise<Response> {
  if (path === "/api/redirects") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return json({ redirects: await listRedirects(env) });
  }

  if (path === "/api/audit") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    const limit = Number(url.searchParams.get("limit") ?? AUDIT_DEFAULT_LIMIT);
    if (!Number.isInteger(limit) || limit < 1 || limit > AUDIT_MAX_LIMIT) {
      return json({ error: `limit must be an integer between 1 and ${AUDIT_MAX_LIMIT}` }, 400);
    }
    return json({ entries: await listAudit(env, limit) });
  }

  const match = /^\/api\/redirects\/([^/]+)\/([^/]+)$/.exec(path);
  if (!match) return json({ error: "Not found" }, 404);
  const [, host, slug] = match;
  if (!site.hosts.includes(host)) {
    return json({ error: `Unknown hostname: use one of ${site.hosts.join(", ")}` }, 400);
  }
  if (!isManageableSlug(slug)) {
    return json(
      {
        error: `Invalid slug: use 1-64 lowercase letters, digits and inner hyphens ('api', 'admin' and 'healthz' are reserved), '${ROOT_SLUG}' for the bare domain, or '${FALLBACK_SLUG}' for every other path`,
      },
      400,
    );
  }

  switch (request.method) {
    case "GET": {
      const record = await getRedirect(env, host, slug);
      return record ? json(record) : json({ error: "Not found" }, 404);
    }
    case "PUT":
      return putRedirect(request, env, url, site, host, slug, actor);
    case "DELETE": {
      const previous = await getRedirect(env, host, slug);
      if (!previous) return json({ error: "Not found" }, 404);
      await env.DB.batch([
        env.DB.prepare("DELETE FROM redirects WHERE host = ? AND slug = ?").bind(host, slug),
        auditStatement(env, "delete", host, slug, actor, previous, null),
      ]);
      return new Response(null, { status: 204 });
    }
    default:
      return methodNotAllowed("GET, PUT, DELETE");
  }
}

async function putRedirect(
  request: Request,
  env: Env,
  url: URL,
  site: Site,
  host: string,
  slug: string,
  actor: Actor,
): Promise<Response> {
  const input = await readJsonObject(request);
  if (input instanceof Response) return input;
  const unknown = Object.keys(input).filter((key) => !PUT_FIELDS.has(key));
  if (unknown.length > 0) {
    return json({ error: `Unknown field(s): ${unknown.join(", ")}` }, 400);
  }

  const destination = validateDestination(input.destination_url, parseAllowedHosts(env.ALLOWED_HOSTS), [
    ...site.hosts,
    url.hostname,
  ]);
  if (!destination.ok) return json({ error: destination.error }, 400);

  const statusCode = input.status_code ?? 302;
  if (!isStatusCode(statusCode)) return json({ error: "status_code must be 302 or 307" }, 400);

  const enabled = input.enabled ?? true;
  if (typeof enabled !== "boolean") return json({ error: "enabled must be a boolean" }, 400);

  const previous = await getRedirect(env, host, slug);
  const current: RedirectRecord = {
    host,
    slug,
    destination_url: destination.url,
    status_code: statusCode,
    enabled,
    updated_at: new Date().toISOString(),
  };
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO redirects (host, slug, destination_url, status_code, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (host, slug) DO UPDATE SET destination_url = excluded.destination_url,
         status_code = excluded.status_code, enabled = excluded.enabled, updated_at = excluded.updated_at`,
    ).bind(host, slug, current.destination_url, current.status_code, current.enabled ? 1 : 0, current.updated_at),
    auditStatement(env, "put", host, slug, actor, previous, current),
  ]);
  return json(current, previous ? 200 : 201);
}

function auditStatement(
  env: Env,
  action: AuditEntry["action"],
  host: string,
  slug: string,
  actor: Actor,
  previous: RedirectRecord | null,
  current: RedirectRecord | null,
): D1PreparedStatement {
  return env.DB.prepare(
    "INSERT INTO audit (at, action, host, slug, actor, previous, current) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    new Date().toISOString(),
    action,
    host,
    slug,
    actor.label,
    previous ? JSON.stringify(previous) : null,
    current ? JSON.stringify(current) : null,
  );
}

async function listRedirects(env: Env): Promise<RedirectWithVisits[]> {
  const now = Date.now();
  const days = Array.from({ length: VISIT_DAYS }, (_, i) => dayOf(now - (VISIT_DAYS - 1 - i) * DAY_MS));
  const [redirects, totals, daily] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM redirects ORDER BY host, slug"),
    env.DB.prepare("SELECT host, slug, SUM(count) AS total FROM visits GROUP BY host, slug"),
    env.DB.prepare("SELECT host, slug, day, count FROM visits WHERE day >= ?").bind(days[0]),
  ]);

  type Total = { host: string; slug: string; total: number };
  type Daily = { host: string; slug: string; day: string; count: number };
  const totalByLink = new Map((totals.results as Total[]).map((row) => [`${row.host} ${row.slug}`, row.total]));
  const countByDay = new Map(
    (daily.results as Daily[]).map((row) => [`${row.host} ${row.slug} ${row.day}`, row.count]),
  );
  return (redirects.results as RedirectRow[]).map((row) => ({
    ...row,
    enabled: row.enabled === 1,
    visits_total: totalByLink.get(`${row.host} ${row.slug}`) ?? 0,
    visits_daily: days.map((day) => countByDay.get(`${row.host} ${row.slug} ${day}`) ?? 0),
  }));
}

async function listAudit(env: Env, limit: number): Promise<AuditEntry[]> {
  const { results } = await env.DB.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT ?").bind(limit).all<AuditRow>();
  return results.map((row) => ({
    ...row,
    previous: row.previous ? (JSON.parse(row.previous) as RedirectRecord) : null,
    current: row.current ? (JSON.parse(row.current) as RedirectRecord) : null,
  }));
}

function dayOf(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

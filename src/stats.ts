import type { Site } from "./hosts";
import { type Env, json, methodNotAllowed } from "./http";
import { FALLBACK_SLUG, isManageableSlug } from "./validation";

export interface LinkStats {
  days: number;
  visits: number;
  uniques: number;
  bots: number;
  countries: Breakdown[];
  referrers: Breakdown[];
  paths: Breakdown[];
  /** The most recent visits by people, newest first. */
  recent: RecentVisit[];
}

export interface RecentVisit {
  at: string;
  country: string | null;
  referrer: string;
  /** The path passed through, for fallback links. */
  path: string | null;
  /** Whether this was the visitor's first visit to the link that day. */
  new_visitor: boolean;
}

export interface Breakdown {
  value: string;
  count: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const STATS_DAYS = 30;
const DETAIL_RETENTION_DAYS = 90;
const RECENT_VISITS = 50;
const TOP_N = 10;
const MAX_VALUE_LENGTH = 120;
const DIRECT = "(direct)";

// Crawlers, link-preview fetchers, monitors and scripted clients. A missing User-Agent counts as a bot too.
const BOT_PATTERN =
  /bot\b|bot\/|crawl|spider|slurp|preview|scrape|monitor|uptime|pingdom|lighthouse|headless|facebookexternalhit|whatsapp|embedly|quora link|curl\/|wget|python|go-http-client|okhttp|axios|node-fetch|undici|java\/|libwww|httpclient|postman|insomnia/i;

export function isBot(userAgent: string | null): boolean {
  return !userAgent || BOT_PATTERN.test(userAgent);
}

export function dayOf(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 10);
}

/**
 * Records one followed redirect. Stores running totals only: the visitor's IP
 * address is used to compute a salted daily fingerprint and is never written.
 */
export async function recordVisit(env: Env, request: Request, site: Site, slug: string, path: string): Promise<void> {
  const host = site.host;
  const now = Date.now();
  const day = dayOf(now);
  const userAgent = request.headers.get("User-Agent");

  if (isBot(userAgent)) {
    await env.DB.prepare(
      `INSERT INTO visits (host, slug, day, count, uniques, bots) VALUES (?, ?, ?, 0, 0, 1)
       ON CONFLICT (host, slug, day) DO UPDATE SET bots = bots + 1`,
    )
      .bind(host, slug, day)
      .run();
    return;
  }

  const referrer = referrerOf(request, site);
  const country = countryOf(request);
  const passedPath = slug === FALLBACK_SLUG && path !== "" ? path.slice(0, MAX_VALUE_LENGTH) : null;
  const dimension = env.DB.prepare(
    `INSERT INTO visit_dims (host, slug, day, kind, value, count) VALUES (?, ?, ?, ?, ?, 1)
     ON CONFLICT (host, slug, day, kind, value) DO UPDATE SET count = count + 1`,
  );
  const statements = [
    env.DB.prepare(
      `INSERT INTO visits (host, slug, day, count, uniques, bots) VALUES (?, ?, ?, 1, 0, 0)
       ON CONFLICT (host, slug, day) DO UPDATE SET count = count + 1`,
    ).bind(host, slug, day),
    // Returns a row only the first time this visitor is seen on this link today.
    env.DB.prepare("INSERT INTO visitors (host, slug, day, hash) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING 1").bind(
      host,
      slug,
      day,
      await visitorHash(env, day, request, userAgent ?? ""),
    ),
    dimension.bind(host, slug, day, "referrer", referrer),
  ];
  if (country) statements.push(dimension.bind(host, slug, day, "country", country));
  if (passedPath) statements.push(dimension.bind(host, slug, day, "path", passedPath));

  const results = await env.DB.batch(statements);
  const isNewVisitor = results[1].results.length > 0;

  const followUp = [
    env.DB.prepare(
      "INSERT INTO visit_log (host, slug, at, country, referrer, path, new_visitor) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(host, slug, new Date(now).toISOString(), country, referrer, passedPath, isNewVisitor ? 1 : 0),
  ];
  if (isNewVisitor) {
    followUp.push(
      env.DB.prepare("UPDATE visits SET uniques = uniques + 1 WHERE host = ? AND slug = ? AND day = ?").bind(
        host,
        slug,
        day,
      ),
    );
  }
  await env.DB.batch(followUp);
}

/** Removes visitor fingerprints and salts from past days, and breakdowns and the visit log past their retention. */
export async function purgeOldVisitData(env: Env, now = Date.now()): Promise<void> {
  const today = dayOf(now);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM visitors WHERE day < ?").bind(today),
    env.DB.prepare("DELETE FROM salts WHERE day < ?").bind(today),
    env.DB.prepare("DELETE FROM visit_dims WHERE day < ?").bind(dayOf(now - DETAIL_RETENTION_DAYS * DAY_MS)),
    env.DB.prepare("DELETE FROM visit_log WHERE at < ?").bind(new Date(now - DETAIL_RETENTION_DAYS * DAY_MS).toISOString()),
  ]);
}

/** Handles `GET /api/stats/<host>/<slug>` for an already-authenticated caller. */
export async function handleStatsApi(request: Request, env: Env, site: Site, path: string): Promise<Response> {
  const match = /^\/api\/stats\/([^/]+)\/([^/]+)$/.exec(path);
  if (!match) return json({ error: "Not found" }, 404);
  if (request.method !== "GET") return methodNotAllowed("GET");
  const [, host, slug] = match;
  if (!site.hosts.includes(host) || !isManageableSlug(slug)) return json({ error: "Not found" }, 404);

  const since = dayOf(Date.now() - (STATS_DAYS - 1) * DAY_MS);
  const [totals, dims, log] = await env.DB.batch([
    env.DB.prepare(
      `SELECT COALESCE(SUM(count), 0) AS visits, COALESCE(SUM(uniques), 0) AS uniques, COALESCE(SUM(bots), 0) AS bots
       FROM visits WHERE host = ? AND slug = ? AND day >= ?`,
    ).bind(host, slug, since),
    env.DB.prepare(
      `SELECT kind, value, SUM(count) AS count FROM visit_dims
       WHERE host = ? AND slug = ? AND day >= ? GROUP BY kind, value ORDER BY count DESC, value`,
    ).bind(host, slug, since),
    env.DB.prepare(
      "SELECT at, country, referrer, path, new_visitor FROM visit_log WHERE host = ? AND slug = ? ORDER BY id DESC LIMIT ?",
    ).bind(host, slug, RECENT_VISITS),
  ]);

  const rows = dims.results as { kind: string; value: string; count: number }[];
  const top = (kind: string): Breakdown[] =>
    rows
      .filter((row) => row.kind === kind)
      .slice(0, TOP_N)
      .map(({ value, count }) => ({ value, count }));
  const total = totals.results[0] as Pick<LinkStats, "visits" | "uniques" | "bots">;
  const stats: LinkStats = {
    days: STATS_DAYS,
    ...total,
    countries: top("country"),
    referrers: top("referrer"),
    paths: top("path"),
    recent: (log.results as (Omit<RecentVisit, "new_visitor"> & { new_visitor: number })[]).map((row) => ({
      ...row,
      new_visitor: row.new_visitor === 1,
    })),
  };
  return json(stats);
}

// Reused within an isolate so most visits need no extra query for the salt.
let cachedSalt: { day: string; salt: string } | undefined;

async function dailySalt(env: Env, day: string): Promise<string> {
  if (cachedSalt?.day === day) return cachedSalt.salt;
  const candidate = hex(crypto.getRandomValues(new Uint8Array(16)));
  // Whichever request gets here first each day sets the salt; everyone else reads it back.
  const row = await env.DB.prepare(
    "INSERT INTO salts (day, salt) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET day = day RETURNING salt",
  )
    .bind(day, candidate)
    .first<{ salt: string }>();
  const salt = row?.salt ?? candidate;
  cachedSalt = { day, salt };
  return salt;
}

async function visitorHash(env: Env, day: string, request: Request, userAgent: string): Promise<string> {
  const salt = await dailySalt(env, day);
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}|${ip}|${userAgent}`));
  return hex(new Uint8Array(digest).slice(0, 16));
}

/** The referring site's hostname. Visits arriving from the proxy's own hostnames count as direct. */
function referrerOf(request: Request, site: Site): string {
  try {
    const hostname = new URL(request.headers.get("Referer") ?? "").hostname.toLowerCase();
    if (!hostname || site.hosts.includes(hostname)) return DIRECT;
    return hostname.slice(0, MAX_VALUE_LENGTH);
  } catch {
    return DIRECT;
  }
}

function countryOf(request: Request): string | null {
  const country = (request as Request<unknown, IncomingRequestCfProperties>).cf?.country;
  return typeof country === "string" && /^[A-Za-z0-9]{2}$/.test(country) ? country.toUpperCase() : null;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

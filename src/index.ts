import { authenticate, unauthorized } from "./auth";
import { isPassThroughPath } from "./fallback";
import { type Site, resolveSite } from "./hosts";
import { type Env, json, methodNotAllowed, text } from "./http";
import { getRedirect, handleRedirectsApi } from "./redirects";
import { handleStatsApi, purgeOldVisitData, recordVisit } from "./stats";
import {
  FALLBACK_SLUG,
  RESERVED_SLUGS,
  ROOT_SLUG,
  isValidSlug,
  parseAllowedHosts,
  validateDestination,
} from "./validation";

export type { Env } from "./http";
export type { AuditEntry, RedirectRecord, RedirectWithVisits } from "./redirects";
export type { LinkStats } from "./stats";

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "");
    const site = resolveSite(env, url);

    if (path === "/healthz") return text("ok", 200);
    if (path === "/api" || path.startsWith("/api/")) {
      // Only the admin hostname is behind Cloudflare Access, so only it serves the API.
      if (!site.isAdminHost) return json({ error: "Not found" }, 404);
      return handleApi(request, env, url, site, path);
    }
    return handleRedirect(request, env, ctx, url, site, path);
  },

  // Daily cleanup of visitor fingerprints and old breakdowns.
  async scheduled(_controller, env): Promise<void> {
    await purgeOldVisitData(env);
  },
} satisfies ExportedHandler<Env>;

async function handleApi(request: Request, env: Env, url: URL, site: Site, path: string): Promise<Response> {
  const actor = await authenticate(request, env, url);
  if (!actor) return unauthorized();
  if (path === "/api/me") {
    return request.method === "GET" ? json({ user: actor.label, hosts: site.hosts }) : methodNotAllowed("GET");
  }
  if (path.startsWith("/api/stats/")) return handleStatsApi(request, env, site, path);
  return handleRedirectsApi(request, env, url, site, path, actor);
}

async function handleRedirect(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
  site: Site,
  path: string,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return text("Method not allowed", 405, { Allow: "GET, HEAD" });
  }

  const target = await findTarget(env, site.host, path);
  if (!target) return text("Not found", 404);

  // Re-check on the way out so tightening ALLOWED_HOSTS also covers stored mappings.
  const destination = validateDestination(target.url, parseAllowedHosts(env.ALLOWED_HOSTS), [
    ...site.hosts,
    url.hostname,
  ]);
  if (!destination.ok) return text("Not found", 404);

  // Count after responding, so the visitor never waits for the write.
  if (request.method === "GET") {
    ctx.waitUntil(
      recordVisit(env, request, site, target.slug, path).catch((error) => console.error("visit count failed", error)),
    );
  }

  // The incoming query string is deliberately not forwarded.
  return new Response(null, {
    status: target.status,
    headers: { Location: destination.url, "Cache-Control": "no-store" },
  });
}

interface Target {
  url: string;
  status: number;
  /** The mapping that produced this redirect, for visit counting. */
  slug: string;
}

/**
 * A named link wins. Anything else goes to the hostname's fallback, if it has
 * one, with the requested path appended to the fallback's address.
 */
async function findTarget(env: Env, host: string, path: string): Promise<Target | null> {
  // The bare domain uses the root mapping; `/_root` itself is not a public slug.
  const slug = path === "" ? ROOT_SLUG : path.slice(1).toLowerCase();
  if (path === "" || isValidSlug(slug)) {
    const record = await getRedirect(env, host, slug);
    // A paused link stays paused rather than falling through.
    if (record) return record.enabled ? { url: record.destination_url, status: record.status_code, slug } : null;
  }

  const firstSegment = path.split("/")[1]?.toLowerCase() ?? "";
  if (RESERVED_SLUGS.has(firstSegment) || firstSegment === ROOT_SLUG || firstSegment === FALLBACK_SLUG) return null;

  if (!isPassThroughPath(path)) return null;

  const fallback = await getRedirect(env, host, FALLBACK_SLUG);
  if (!fallback?.enabled) return null;
  const joined = appendPath(fallback.destination_url, path);
  return joined ? { url: joined, status: fallback.status_code, slug: FALLBACK_SLUG } : null;
}

/** Appends a request path beneath a base address, refusing anything that would escape it. */
function appendPath(base: string, path: string): string | null {
  try {
    const root = new URL(base);
    root.search = "";
    root.hash = "";
    if (!root.pathname.endsWith("/")) root.pathname += "/";
    const joined = new URL(root.href + path.replace(/^\/+/, ""));
    if (joined.origin !== root.origin || !joined.pathname.startsWith(root.pathname)) return null;
    return joined.href;
  } catch {
    return null;
  }
}

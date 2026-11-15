import { authenticate, unauthorized } from "./auth";
import { type Env, json, methodNotAllowed, text } from "./http";
import { getRedirect, handleRedirectsApi, recordVisit } from "./redirects";
import { ROOT_SLUG, isValidSlug, parseAllowedHosts, validateDestination } from "./validation";

export type { Env } from "./http";
export type { AuditEntry, RedirectRecord, RedirectWithVisits } from "./redirects";

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "");

    if (path === "/healthz") return text("ok", 200);
    if (path === "/api" || path.startsWith("/api/")) return handleApi(request, env, url, path);
    return handleRedirect(request, env, ctx, url, path);
  },
} satisfies ExportedHandler<Env>;

async function handleApi(request: Request, env: Env, url: URL, path: string): Promise<Response> {
  const actor = await authenticate(request, env, url);
  if (!actor) return unauthorized();
  if (path === "/api/me") {
    return request.method === "GET" ? json({ user: actor.label }) : methodNotAllowed("GET");
  }
  return handleRedirectsApi(request, env, url, path, actor);
}

async function handleRedirect(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
  path: string,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return text("Method not allowed", 405, { Allow: "GET, HEAD" });
  }
  // The bare domain uses the root mapping; `/_root` itself is not a public slug.
  const slug = path === "" ? ROOT_SLUG : path.slice(1).toLowerCase();
  if (path !== "" && !isValidSlug(slug)) return text("Not found", 404);

  const record = await getRedirect(env, slug);
  if (!record || !record.enabled) return text("Not found", 404);

  // Re-check on the way out so tightening ALLOWED_HOSTS also covers stored mappings.
  const destination = validateDestination(record.destination_url, parseAllowedHosts(env.ALLOWED_HOSTS), url.hostname);
  if (!destination.ok) return text("Not found", 404);

  // Count after responding, so the visitor never waits for the write.
  if (request.method === "GET") {
    ctx.waitUntil(recordVisit(env, slug).catch((error) => console.error("visit count failed", error)));
  }

  // The incoming query string is deliberately not forwarded.
  return new Response(null, {
    status: record.status_code,
    headers: { Location: destination.url, "Cache-Control": "no-store" },
  });
}

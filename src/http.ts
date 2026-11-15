export interface Env {
  DB: D1Database;
  ALLOWED_HOSTS?: string;
  /** Comma-separated hostnames served, each with its own links. The first carries the admin page and API. */
  LINK_HOSTS?: string;
  /** Cloudflare Access team domain, e.g. `myteam.cloudflareaccess.com`. */
  ACCESS_TEAM_DOMAIN?: string;
  /** Application Audience (AUD) tag of the Access application protecting the admin paths. */
  ACCESS_AUD?: string;
  /** Local development only: act as this user when the request is for localhost. */
  DEV_ACCESS_EMAIL?: string;
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2) + "\n", {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

export function text(body: string, status: number, headers: Record<string, string> = {}): Response {
  return new Response(body + "\n", {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

export function methodNotAllowed(allow: string): Response {
  return json({ error: "Method not allowed" }, 405, { Allow: allow });
}

/** Parses a JSON object body, or returns the 400 response to send instead. */
export async function readJsonObject(request: Request): Promise<Record<string, unknown> | Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Body must be valid JSON" }, 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return json({ error: "Body must be a JSON object" }, 400);
  }
  return body as Record<string, unknown>;
}

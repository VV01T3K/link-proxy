import { createRemoteJWKSet, jwtVerify } from "jose";
import { type Env, json } from "./http";

/** Who is making an admin request. `label` is what the audit log records. */
export interface Actor {
  label: string;
}

const ACCESS_HEADER = "Cf-Access-Jwt-Assertion";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// One key set per team domain, reused across requests so Access's signing keys are fetched rarely.
const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/**
 * Cloudflare Access sits in front of the admin paths and adds a signed token to
 * every request it lets through. We verify that token here rather than trusting
 * that Access is in the path, so a misconfigured or missing Access application
 * leaves the API closed, not open.
 */
export async function authenticate(request: Request, env: Env, url: URL): Promise<Actor | null> {
  // Browsers attach the Access cookie automatically, so refuse writes sent from another site.
  const origin = request.headers.get("Origin");
  const isWrite = request.method !== "GET" && request.method !== "HEAD";
  if (isWrite && origin !== null && origin !== url.origin) return null;

  if (env.DEV_ACCESS_EMAIL && LOCAL_HOSTS.has(url.hostname)) {
    return { label: env.DEV_ACCESS_EMAIL };
  }

  const team = normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN);
  const token = request.headers.get(ACCESS_HEADER);
  if (!team || !env.ACCESS_AUD || !token) return null;

  try {
    const { payload } = await jwtVerify(token, keySetFor(team), {
      issuer: `https://${team}`,
      audience: env.ACCESS_AUD,
      algorithms: ["RS256"],
    });
    // People have an email; Access service tokens (for scripts) have a common name instead.
    if (typeof payload.email === "string" && payload.email) return { label: payload.email };
    if (typeof payload.common_name === "string" && payload.common_name) {
      return { label: `service:${payload.common_name}` };
    }
    return null;
  } catch {
    return null;
  }
}

export function unauthorized(): Response {
  return json({ error: "Unauthorized" }, 401);
}

function keySetFor(team: string): ReturnType<typeof createRemoteJWKSet> {
  let keySet = keySets.get(team);
  if (!keySet) {
    keySet = createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`));
    keySets.set(team, keySet);
  }
  return keySet;
}

/** Accepts the domain with or without a scheme or trailing slash. */
function normalizeTeamDomain(raw: string | undefined): string | null {
  const domain = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) ? domain : null;
}

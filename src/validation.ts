export const DEFAULT_ALLOWED_HOSTS = ["github.com", "gist.github.com"];
export const RESERVED_SLUGS = new Set(["api", "healthz", "admin"]);
/** Mapping for the bare domain. The underscore keeps it from colliding with a public slug. */
export const ROOT_SLUG = "_root";
/** Catch-all for a hostname: any path without its own link is appended to this mapping's address. */
export const FALLBACK_SLUG = "_fallback";
export const STATUS_CODES = [302, 307] as const;
export type StatusCode = (typeof STATUS_CODES)[number];

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const MAX_DESTINATION_LENGTH = 2048;
const ANY_HOST = "*";

/** A slug that can appear in a public URL. */
export function isValidSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug) && !RESERVED_SLUGS.has(slug);
}

/** A slug the admin API will store: any public slug, plus the root and fallback mappings. */
export function isManageableSlug(slug: string): boolean {
  return slug === ROOT_SLUG || slug === FALLBACK_SLUG || isValidSlug(slug);
}

export function isStatusCode(value: unknown): value is StatusCode {
  return STATUS_CODES.includes(value as StatusCode);
}

export function parseAllowedHosts(raw: string | undefined): string[] {
  const hosts = (raw ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  return hosts.length > 0 ? hosts : DEFAULT_ALLOWED_HOSTS;
}

export type DestinationResult = { ok: true; url: string } | { ok: false; error: string };

/**
 * Accepts only plain https URLs on an allowlisted host. An allowlist entry of
 * `*` accepts any host. The proxy's own hostnames are always refused, which
 * rules out self-redirects and loops.
 */
export function validateDestination(raw: unknown, allowedHosts: string[], ownHosts: string[]): DestinationResult {
  if (typeof raw !== "string" || raw.length === 0) {
    return { ok: false, error: "destination_url must be a non-empty string" };
  }
  if (raw.length > MAX_DESTINATION_LENGTH) {
    return { ok: false, error: `destination_url must be at most ${MAX_DESTINATION_LENGTH} characters` };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: "destination_url is not a valid URL" };
  }
  if (url.protocol !== "https:") {
    return { ok: false, error: "destination_url must use https" };
  }
  if (url.username || url.password) {
    return { ok: false, error: "destination_url must not contain credentials" };
  }
  if (url.port) {
    return { ok: false, error: "destination_url must not specify a port" };
  }
  if (ownHosts.some((host) => host.toLowerCase() === url.hostname)) {
    return { ok: false, error: "destination_url must not point back at this site" };
  }
  if (!allowedHosts.includes(ANY_HOST) && !allowedHosts.includes(url.hostname)) {
    return { ok: false, error: `destination host must be one of: ${allowedHosts.join(", ")}` };
  }
  return { ok: true, url: url.href };
}

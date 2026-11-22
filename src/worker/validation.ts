import { Result } from "effect";
import { ANY_HOST } from "./env.ts";

const MAX_DESTINATION_LENGTH = 2048;

/**
 * Accepts only plain https URLs on an allowlisted host, and returns the URL in its
 * normalised form. An allowlist entry of `*` accepts any host. The proxy's own
 * hostnames are always refused, which rules out self-redirects and loops.
 */
export const validateDestination = (
  raw: unknown,
  allowedHosts: ReadonlyArray<string>,
  ownHosts: ReadonlyArray<string>,
): Result.Result<string, string> => {
  if (typeof raw !== "string" || raw.length === 0) {
    return Result.fail("destination_url must be a non-empty string");
  }
  if (raw.length > MAX_DESTINATION_LENGTH) {
    return Result.fail(`destination_url must be at most ${MAX_DESTINATION_LENGTH} characters`);
  }
  if (!URL.canParse(raw)) return Result.fail("destination_url is not a valid URL");
  const url = new URL(raw);
  if (url.protocol !== "https:") return Result.fail("destination_url must use https");
  if (url.username || url.password) return Result.fail("destination_url must not contain credentials");
  if (url.port) return Result.fail("destination_url must not specify a port");
  if (ownHosts.some((host) => host.toLowerCase() === url.hostname)) {
    return Result.fail("destination_url must not point back at this site");
  }
  if (!allowedHosts.includes(ANY_HOST) && !allowedHosts.includes(url.hostname)) {
    return Result.fail(`destination host must be one of: ${allowedHosts.join(", ")}`);
  }
  return Result.succeed(url.href);
};

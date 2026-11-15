import type { Env } from "./http";

/** The hostnames this deployment serves, and which of them the current request is for. */
export interface Site {
  /** Every hostname with its own set of links. The first one carries the admin page and API. */
  hosts: string[];
  /** The hostname whose links apply to this request. */
  host: string;
  isAdminHost: boolean;
}

export function resolveSite(env: Env, url: URL): Site {
  const configured = (env.LINK_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  // With nothing configured, the hostname being served is the only one.
  const hosts = configured.length > 0 ? configured : [url.hostname];
  // An unlisted hostname only happens in local development; treat it as the first one.
  const host = hosts.includes(url.hostname) ? url.hostname : hosts[0];
  return { hosts, host, isAdminHost: host === hosts[0] };
}

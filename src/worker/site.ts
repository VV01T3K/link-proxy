import { Effect } from "effect";
import { HttpServerRequest } from "effect/http";
import { AppConfig } from "./env.ts";

/** The hostnames this deployment serves, and which of them the current request is for. */
export interface Site {
  /** Every hostname with its own set of links. The first one carries the admin page and API. */
  readonly hosts: ReadonlyArray<string>;
  /** The hostname whose links apply to this request. */
  readonly host: string;
  /** The URL the request was actually sent to. */
  readonly url: URL;
  readonly isAdminHost: boolean;
}

export const resolveSite = (linkHosts: ReadonlyArray<string>, url: URL): Site => {
  // With nothing configured, the hostname being served is the only one.
  const hosts = linkHosts.length > 0 ? linkHosts : [url.hostname];
  // An unlisted hostname only happens in local development; treat it as the first one.
  const host = hosts.includes(url.hostname) ? url.hostname : hosts[0];
  return { hosts, host, url, isAdminHost: host === hosts[0] };
};

/** The full URL of the request being handled. */
export const requestUrl: Effect.Effect<URL, never, HttpServerRequest.HttpServerRequest> = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  return new URL((request.source as Request).url);
});

/** The site of the request being handled. */
export const siteOf = (config: AppConfig["Service"]): Effect.Effect<Site, never, HttpServerRequest.HttpServerRequest> =>
  Effect.map(requestUrl, (url) => resolveSite(config.linkHosts, url));

/** The site of the request being handled, with the configuration from context. */
export const currentSite: Effect.Effect<Site, never, AppConfig | HttpServerRequest.HttpServerRequest> = Effect.gen(
  function* () {
    return yield* siteOf(yield* AppConfig);
  },
);

/** Every hostname a destination must not point back at: the configured ones and the one being served. */
export const ownHosts = (site: Site): ReadonlyArray<string> => [...site.hosts, site.url.hostname];

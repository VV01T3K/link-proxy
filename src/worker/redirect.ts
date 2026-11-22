/**
 * Public redirects: `GET /:slug`, the bare hostname, and the hostname's fallback.
 */
import { Effect, Option, Result } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { FALLBACK_SLUG, RESERVED_SLUGS, ROOT_SLUG, isValidSlug } from "../shared/domain.ts";
import { AppConfig, ExecutionCtx, runInBackground } from "./env.ts";
import { isPassThroughPath } from "./fallback.ts";
import { Links } from "./links.ts";
import { currentSite, ownHosts } from "./site.ts";
import { validateDestination } from "./validation.ts";
import { Visits } from "./visits.ts";

interface Target {
  readonly url: string;
  readonly status: number;
  /** The mapping that produced this redirect, for visit counting. */
  readonly slug: string;
}

const NO_STORE = { "Cache-Control": "no-store" };

export const text = (body: string, status: number, headers: Record<string, string> = {}) =>
  HttpServerResponse.text(body + "\n", { status, headers: { ...NO_STORE, ...headers } });

/** Appends a request path beneath a base address, refusing anything that would escape it. */
export const appendPath = (base: string, path: string): Option.Option<string> => {
  if (!URL.canParse(base)) return Option.none();
  const root = new URL(base);
  root.search = "";
  root.hash = "";
  if (!root.pathname.endsWith("/")) root.pathname += "/";
  const joinedHref = root.href + path.replace(/^\/+/, "");
  if (!URL.canParse(joinedHref)) return Option.none();
  const joined = new URL(joinedHref);
  return joined.origin === root.origin && joined.pathname.startsWith(root.pathname)
    ? Option.some(joined.href)
    : Option.none();
};

/**
 * A named link wins. Anything else goes to the hostname's fallback, if it has
 * one, with the requested path appended to the fallback's address.
 */
const findTarget = Effect.fn("findTarget")(function* (host: string, path: string) {
  const links = yield* Links;
  // The bare domain uses the root mapping; `/_root` itself is not a public slug.
  const slug = path === "" ? ROOT_SLUG : path.slice(1).toLowerCase();
  if (path === "" || isValidSlug(slug)) {
    const record = yield* links.get(host, slug);
    // A paused link stays paused rather than falling through.
    if (Option.isSome(record)) {
      return record.value.enabled
        ? Option.some<Target>({ url: record.value.destination_url, status: record.value.status_code, slug })
        : Option.none<Target>();
    }
  }

  const firstSegment = path.split("/")[1]?.toLowerCase() ?? "";
  if (RESERVED_SLUGS.has(firstSegment) || firstSegment === ROOT_SLUG || firstSegment === FALLBACK_SLUG) {
    return Option.none<Target>();
  }
  if (!isPassThroughPath(path)) return Option.none<Target>();

  const fallback = (yield* links.get(host, FALLBACK_SLUG)).pipe(Option.filter((record) => record.enabled));
  return Option.flatMap(fallback, (record) =>
    Option.map(appendPath(record.destination_url, path), (url): Target => ({
      url,
      status: record.status_code,
      slug: FALLBACK_SLUG,
    })),
  );
});

export const handleRedirect = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return text("Method not allowed", 405, { Allow: "GET, HEAD" });
  }

  const site = yield* currentSite;
  // The admin page lives at /admin/; its assets are served before the Worker runs.
  if (site.url.pathname === "/admin") {
    return HttpServerResponse.empty({ status: 307, headers: { Location: "/admin/", ...NO_STORE } });
  }
  const path = site.url.pathname.replace(/\/+$/, "");
  const target = yield* findTarget(site.host, path);
  if (Option.isNone(target)) return text("Not found", 404);

  // Re-check on the way out so tightening ALLOWED_HOSTS also covers stored mappings.
  const { allowedHosts } = yield* AppConfig;
  const destination = validateDestination(target.value.url, allowedHosts, ownHosts(site));
  if (Result.isFailure(destination)) return text("Not found", 404);

  // Count after responding, so the visitor never waits for the write.
  if (request.method === "GET") {
    const visits = yield* Visits;
    const source = request.source as Request & { cf?: { country?: unknown } };
    const country = source.cf?.country;
    yield* runInBackground(
      "visit count",
      visits.record({
        host: site.host,
        ownHosts: site.hosts,
        slug: target.value.slug,
        path,
        userAgent: Option.fromUndefinedOr(request.headers["user-agent"]),
        ip: request.headers["cf-connecting-ip"] ?? "",
        referer: Option.fromUndefinedOr(request.headers["referer"]),
        country:
          typeof country === "string" && /^[A-Za-z0-9]{2}$/.test(country)
            ? Option.some(country.toUpperCase())
            : Option.none(),
      }),
    );
  }

  // The incoming query string is deliberately not forwarded.
  return HttpServerResponse.empty({
    status: target.value.status,
    headers: { Location: destination.success, ...NO_STORE },
  });
});

export type RedirectRequirements = Links | Visits | AppConfig | ExecutionCtx;

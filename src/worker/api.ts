/**
 * The admin API's handlers, for callers that `AccessAuth` has already let through.
 */
import { Effect, Layer, Option, Result } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  Actor,
  BadRequest,
  LinkApi,
  NotFound,
  RedirectCreated,
  RedirectReplaced,
} from "../shared/api.ts";
import { FALLBACK_SLUG, ROOT_SLUG, isManageableSlug } from "../shared/domain.ts";
import { AppConfig } from "./env.ts";
import { Links } from "./links.ts";
import { ownHosts, siteOf } from "./site.ts";
import { validateDestination } from "./validation.ts";
import { Visits } from "./visits.ts";

const AUDIT_DEFAULT_LIMIT = 50;

const invalidSlug = new BadRequest({
  error: `Invalid slug: use 1-64 lowercase letters, digits and inner hyphens ('api', 'admin' and 'healthz' are reserved), '${ROOT_SLUG}' for the bare domain, or '${FALLBACK_SLUG}' for every other path`,
});
const notFound = new NotFound({ error: "Not found" });

/** Checks the hostname and slug of a link addressed as `/:host/:slug`. */
const checkLink = Effect.fn(function* (
  config: AppConfig["Service"],
  params: { readonly host: string; readonly slug: string },
) {
  const site = yield* siteOf(config);
  if (!site.hosts.includes(params.host)) {
    return yield* new BadRequest({ error: `Unknown hostname: use one of ${site.hosts.join(", ")}` });
  }
  if (!isManageableSlug(params.slug)) return yield* invalidSlug;
  return site;
});

const SessionHandlers = HttpApiBuilder.group(
  LinkApi,
  "session",
  Effect.fn(function* (handlers) {
    const config = yield* AppConfig;
    return handlers.handle("me", () =>
      Effect.gen(function* () {
        const actor = yield* Actor;
        const site = yield* siteOf(config);
        return { user: actor.label, hosts: site.hosts };
      }),
    );
  }),
);

const RedirectsHandlers = HttpApiBuilder.group(
  LinkApi,
  "redirects",
  Effect.fn(function* (handlers) {
    const links = yield* Links;
    const config = yield* AppConfig;
    return handlers
      .handle("list", () => Effect.map(links.list, (redirects) => ({ redirects })))
      .handle("get", ({ params }) =>
        Effect.gen(function* () {
          yield* checkLink(config, params);
          const record = yield* links.get(params.host, params.slug);
          return yield* Option.match(record, { onNone: () => Effect.fail(notFound), onSome: Effect.succeed });
        }),
      )
      .handle("put", ({ params, payload }) =>
        Effect.gen(function* () {
          const site = yield* checkLink(config, params);
          const destination = validateDestination(payload.destination_url, config.allowedHosts, ownHosts(site));
          if (Result.isFailure(destination)) return yield* new BadRequest({ error: destination.failure });
          const actor = yield* Actor;
          const previous = yield* links.get(params.host, params.slug);
          const current = yield* links.put(
            { host: params.host, slug: params.slug, actor: actor.label, previous },
            { destination_url: destination.success, status_code: payload.status_code, enabled: payload.enabled },
          );
          return Option.isSome(previous) ? new RedirectReplaced(current) : new RedirectCreated(current);
        }),
      )
      .handle("delete", ({ params }) =>
        Effect.gen(function* () {
          yield* checkLink(config, params);
          const actor = yield* Actor;
          const previous = yield* links.get(params.host, params.slug);
          if (Option.isNone(previous)) return yield* notFound;
          yield* links.remove({ host: params.host, slug: params.slug, actor: actor.label, previous });
        }),
      );
  }),
);

const AuditHandlers = HttpApiBuilder.group(
  LinkApi,
  "audit",
  Effect.fn(function* (handlers) {
    const links = yield* Links;
    return handlers.handle("list", ({ query }) =>
      Effect.map(links.audit(query.limit ?? AUDIT_DEFAULT_LIMIT), (entries) => ({ entries })),
    );
  }),
);

const StatsHandlers = HttpApiBuilder.group(
  LinkApi,
  "stats",
  Effect.fn(function* (handlers) {
    const visits = yield* Visits;
    const config = yield* AppConfig;
    return handlers.handle("get", ({ params }) =>
      Effect.gen(function* () {
        const site = yield* siteOf(config);
        if (!site.hosts.includes(params.host) || !isManageableSlug(params.slug)) return yield* notFound;
        return yield* visits.stats(params.host, params.slug);
      }),
    );
  }),
);

export const ApiHandlers = Layer.mergeAll(SessionHandlers, RedirectsHandlers, AuditHandlers, StatsHandlers);

/**
 * The whole Worker as one Effect program: the admin API, the health check and the
 * public redirects on a single router, plus the daily cleanup.
 */
import type { ExecutionContext } from "@cloudflare/workers-types";
import { D1Client } from "@effect/sql-d1";
import { Context, Effect, Layer, ManagedRuntime, Scheduler } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Headers, HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApiBuilder, HttpApiMiddleware } from "effect/http-api";
import { BadRequest, LinkApi, SchemaErrors } from "../shared/api.ts";
import { ApiHandlers } from "./api.ts";
import { AccessAuthLive } from "./auth.ts";
import { AppConfig, type Env, ExecutionCtx } from "./env.ts";
import { Links } from "./links.ts";
import { handleRedirect, text } from "./redirect.ts";
import { Visits } from "./visits.ts";

/** Paths the API serves, with the methods each accepts, for answering 405 rather than 404. */
const API_METHODS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/api\/me$/, "GET"],
  [/^\/api\/redirects$/, "GET"],
  [/^\/api\/audit$/, "GET"],
  [/^\/api\/redirects\/[^/]+\/[^/]+$/, "GET, PUT, DELETE"],
  [/^\/api\/stats\/[^/]+\/[^/]+$/, "GET"],
];

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { "Cache-Control": "no-store", ...headers } });

/** Anything under `/api/` that no endpoint matched: a known path with the wrong method, or nothing at all. */
const ApiFallback = HttpRouter.add("*", "/api/*", (request) => {
  const path = new URL(request.url, "http://localhost").pathname.replace(/\/+$/, "");
  const known = API_METHODS.find(([pattern]) => pattern.test(path));
  return Effect.succeed(
    known ? json({ error: "Method not allowed" }, 405, { Allow: known[1] }) : json({ error: "Not found" }, 404),
  );
});

/**
 * Rules for every API request. The API only speaks JSON, and scripts often send it
 * without saying so (`curl -d` labels it a form), so every body is read as JSON.
 * Nothing it answers may be cached.
 */
const ApiPolicy = HttpRouter.middleware(
  (app) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (!request.url.startsWith("/api/")) return yield* app;
      const hasBody = request.method !== "GET" && request.method !== "HEAD";
      const isJson = request.headers["content-type"]?.startsWith("application/json") ?? false;
      const asJson =
        hasBody && !isJson
          ? request.modify({ headers: Headers.set(request.headers, "content-type", "application/json") })
          : request;
      const response = yield* Effect.provideService(app, HttpServerRequest.HttpServerRequest, asJson);
      return HttpServerResponse.setHeader(response, "Cache-Control", "no-store");
    }),
  { global: true },
);

const SchemaErrorsLive = HttpApiMiddleware.layerSchemaErrorTransform(SchemaErrors, (error) =>
  Effect.fail(new BadRequest({ error: `Invalid ${error.kind.toLowerCase()}: ${error.cause.message}` })),
);

const Routes = Layer.mergeAll(
  ApiPolicy,
  HttpApiBuilder.layer(LinkApi).pipe(Layer.provide(ApiHandlers), Layer.provideMerge([AccessAuthLive, SchemaErrorsLive])),
  HttpRouter.add("GET", "/healthz", text("ok", 200)),
  ApiFallback,
  // Route handlers run with the router's request context, so hand them the app's services explicitly.
  Layer.unwrap(
    Effect.map(Effect.context<AppConfig | Links | Visits>(), (services) =>
      HttpRouter.add("*", "/*", handleRedirect.pipe(Effect.provideContext(services))),
    ),
  ),
);

// Fibers that outlive one request (the Access key set fetch) must not be tied to its I/O context.
const SyncScheduler = Layer.succeed(Scheduler.Scheduler, new Scheduler.MixedScheduler("sync"));

/** The services the app runs on, built from the Worker's bindings. */
const services = (env: Env) =>
  Layer.mergeAll(Links.layer, Visits.layer).pipe(
    Layer.provide([Digest.layerWebCrypto, SecureRandom.layerWebCrypto]),
    Layer.provideMerge(D1Client.layer({ db: env.DB })),
    Layer.provideMerge(AppConfig.fromEnv(env)),
    Layer.provideMerge(SyncScheduler),
  );

export interface App {
  readonly fetch: (request: Request, ctx: Pick<ExecutionContext, "waitUntil">) => Promise<Response>;
  readonly scheduled: () => Promise<void>;
}

export const makeApp = (env: Env): App => {
  const memoMap = Layer.makeMemoMapUnsafe();
  const appServices = services(env);
  const { handler } = HttpRouter.toWebHandler(
    Routes.pipe(Layer.provide(appServices), Layer.provide(HttpServer.layerServices)),
    { memoMap, disableLogger: true, routerConfig: { ignoreTrailingSlash: true } },
  );
  const runtime = ManagedRuntime.make(appServices, { memoMap });
  return {
    fetch: (request, ctx) => handler(request, Context.make(ExecutionCtx, ctx)),
    // Daily cleanup of visitor fingerprints and old breakdowns.
    scheduled: () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const visits = yield* Visits;
          yield* visits.purge;
        }),
      ),
  };
};

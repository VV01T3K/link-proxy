/**
 * Cloudflare Access sits in front of the admin paths and adds a signed token to every
 * request it lets through. We verify that token here rather than trusting that Access
 * is in the path, so a misconfigured or missing Access application leaves the API
 * closed, not open.
 */
import { Effect, Layer, LayerMap, Option, Schema } from "effect";
import { SecureRandom, Signature } from "effect/crypto";
import { FetchHttpClient, HttpServerRequest } from "effect/http";
import { Jwks, Jwt } from "effect/jose";
import { AccessAuth, Actor, NotFound, Unauthorized } from "../shared/api.ts";
import { AppConfig } from "./env.ts";
import { currentSite } from "./site.ts";

const ACCESS_HEADER = "cf-access-jwt-assertion";
const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_TOKEN_LENGTH = 16 * 1024;

/** People have an email; Access service tokens (for scripts) have a common name instead. */
const AccessClaims = Schema.Struct({
  email: Schema.optionalKey(Schema.String),
  common_name: Schema.optionalKey(Schema.String),
});

/** One Access key set per team domain, fetched rarely and shared across requests. */
export class AccessKeySets extends LayerMap.Service<AccessKeySets>()("link-proxy/AccessKeySets", {
  lookup: (team: string) =>
    Jwks.layerRemote({ url: `https://${team}/cdn-cgi/access/certs` }).pipe(
      // A redirected key set is refused, so never follow one.
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })),
    ),
  // Keep each key set between requests; the key set itself refetches when its keys expire or rotate.
  idleTimeToLive: "1 day",
}) {}

const unauthorized = new Unauthorized({ error: "Unauthorized" });

export const AccessAuthLive = Layer.effect(
  AccessAuth,
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const keySets = yield* AccessKeySets;
    const signature = yield* Signature.Signature;

    const identify = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const site = yield* currentSite.pipe(Effect.provideService(AppConfig, config));
      // Only the admin hostname is behind Cloudflare Access, so only it serves the API.
      if (!site.isAdminHost) return yield* new NotFound({ error: "Not found" });

      // Browsers attach the Access cookie automatically, so refuse writes sent from another site.
      const origin = request.headers["origin"];
      const isWrite = request.method !== "GET" && request.method !== "HEAD";
      if (isWrite && origin !== undefined && origin !== site.url.origin) return yield* unauthorized;

      if (Option.isSome(config.devAccessEmail) && LOCAL_HOSTS.has(site.url.hostname)) {
        return config.devAccessEmail.value;
      }

      const token = request.headers[ACCESS_HEADER];
      if (Option.isNone(config.accessTeamDomain) || Option.isNone(config.accessAud) || !token) {
        return yield* unauthorized;
      }
      if (token.length > MAX_TOKEN_LENGTH) return yield* unauthorized;
      const team = config.accessTeamDomain.value;

      const { claims } = yield* Jwt.verifyWithKeySet(AccessClaims, token, {
        issuer: `https://${team}`,
        audience: config.accessAud.value,
        algorithms: ["RS256"],
      }).pipe(
        Effect.provide(keySets.get(team)),
        Effect.provideService(Signature.Signature, signature),
        Effect.mapError(() => unauthorized),
      );
      if (claims.email) return claims.email;
      if (claims.common_name) return `service:${claims.common_name}`;
      return yield* unauthorized;
    });

    return AccessAuth.of((httpEffect) =>
      Effect.flatMap(identify, (label) => Effect.provideService(httpEffect, Actor, Actor.of({ label }))),
    );
  }),
).pipe(
  Layer.provide([AccessKeySets.layer, Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))]),
);

/**
 * The admin API client, derived from the same `LinkApi` the Worker implements.
 */
import { Context, Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClientError } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { BadRequest, LinkApi, NotFound, Unauthorized } from "../shared/api.ts";
import { LoadError } from "./model.ts";

export class ApiClient extends Context.Service<ApiClient, HttpApiClient.ForApi<typeof LinkApi>>()(
  "link-proxy/admin/ApiClient",
) {}

export const ApiClientLive = Layer.effect(ApiClient, HttpApiClient.make(LinkApi, { baseUrl: location.origin })).pipe(
  Layer.provide(FetchHttpClient.layer),
  // When the Access session has ended, Access answers with a redirect to its login page.
  // Following it would fail as a cross-origin request; stopping at it shows we are signed out.
  Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { credentials: "same-origin", redirect: "manual" })),
);

const isLoadError = Schema.is(LoadError);

/** What the page should make of a failed request. */
export const toLoadError = (error: unknown): LoadError => {
  if (isLoadError(error)) return error;
  if (error instanceof Unauthorized) return LoadError.SignedOut();
  if (error instanceof BadRequest || error instanceof NotFound) return LoadError.Failed({ message: error.error });
  // A redirect stopped by `redirect: "manual"` arrives as a response with status 0.
  if (error instanceof HttpClientError.HttpClientError && "response" in error.reason && error.reason.response.status === 0) {
    return LoadError.SignedOut();
  }
  return LoadError.Failed({ message: "Request failed" });
};

/** Turns any failure into a `LoadError`, so a Command can report it as a Message. */
export const withLoadError = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, LoadError, R> =>
  Effect.mapError(effect, toLoadError);

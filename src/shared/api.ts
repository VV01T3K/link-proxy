/**
 * The admin API as a value: the Worker implements it and the admin page calls it
 * through a client derived from it, so both sides agree on every path and shape.
 */
import { Context, Effect, Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema } from "effect/http-api";
import { AUDIT_MAX_LIMIT, AuditEntry, LinkStats, RedirectRecord, RedirectWithVisits, StatusCode } from "./domain.ts";

// Every error answers with `{ "error": "<message>" }` and its own status.
export class BadRequest extends Schema.TaggedError<BadRequest>()(
  "BadRequest",
  { error: Schema.String },
  { httpApiStatus: 400 },
) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  { error: Schema.String },
  { httpApiStatus: 401 },
) {}

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", { error: Schema.String }, { httpApiStatus: 404 }) {}

/** Who is making an admin request. `label` is what the audit log records. */
export class Actor extends Context.Service<Actor, { readonly label: string }>()("link-proxy/Actor") {}

/**
 * Cloudflare Access sits in front of the admin paths and signs every request it lets
 * through. This middleware checks that signature and provides the caller as `Actor`.
 * Browsers carry the Access cookie on their own, so the client needs no counterpart.
 */
export class AccessAuth extends HttpApiMiddleware.Service<AccessAuth, { provides: Actor }>()("link-proxy/AccessAuth", {
  error: [Unauthorized, NotFound],
}) {}

/** Turns requests that fail their schema (path, query or body) into a `BadRequest`. */
export class SchemaErrors extends HttpApiMiddleware.Service<SchemaErrors>()("link-proxy/SchemaErrors", {
  error: BadRequest,
}) {}

const LinkParams = { host: Schema.String, slug: Schema.String };

const RedirectFields = Schema.Struct({
  destination_url: Schema.String,
  status_code: StatusCode.pipe(Schema.withDecodingDefaultKey(Effect.succeed(302 as const))),
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
});
const REDIRECT_FIELDS: ReadonlySet<string> = new Set(Object.keys(RedirectFields.fields));

/** The body of `PUT /api/redirects/:host/:slug`. Unknown fields are refused. */
export const RedirectInput = Schema.Record(Schema.String, Schema.Unknown).pipe(
  Schema.check(
    Schema.makeFilter((body) => {
      const unknown = Object.keys(body).filter((key) => !REDIRECT_FIELDS.has(key));
      return unknown.length === 0 || `Unknown field(s): ${unknown.join(", ")}`;
    }),
  ),
  Schema.decodeTo(RedirectFields),
);
export type RedirectInput = typeof RedirectInput.Type;

// PUT answers 201 when it creates a link and 200 when it replaces one; the class decides which.
export class RedirectCreated extends Schema.Class<RedirectCreated>("RedirectCreated")(RedirectRecord.fields, {
  httpApiStatus: 201,
}) {}
export class RedirectReplaced extends Schema.Class<RedirectReplaced>("RedirectReplaced")(RedirectRecord.fields, {
  httpApiStatus: 200,
}) {}

export class SessionGroup extends HttpApiGroup.make("session").add(
  HttpApiEndpoint.get("me", "/api/me", {
    success: Schema.Struct({ user: Schema.String, hosts: Schema.Array(Schema.String) }),
  }),
) {}

export class RedirectsGroup extends HttpApiGroup.make("redirects").add(
  HttpApiEndpoint.get("list", "/api/redirects", {
    success: Schema.Struct({ redirects: Schema.Array(RedirectWithVisits) }),
  }),
  HttpApiEndpoint.get("get", "/api/redirects/:host/:slug", {
    params: LinkParams,
    success: RedirectRecord,
    error: [BadRequest, NotFound],
  }),
  HttpApiEndpoint.put("put", "/api/redirects/:host/:slug", {
    params: LinkParams,
    payload: RedirectInput,
    success: [RedirectCreated, RedirectReplaced],
    error: BadRequest,
  }),
  HttpApiEndpoint.delete("delete", "/api/redirects/:host/:slug", {
    params: LinkParams,
    success: HttpApiSchema.NoContent,
    error: [BadRequest, NotFound],
  }),
) {}

export class AuditGroup extends HttpApiGroup.make("audit").add(
  HttpApiEndpoint.get("list", "/api/audit", {
    query: {
      limit: Schema.optionalKey(
        Schema.NumberFromString.pipe(Schema.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: AUDIT_MAX_LIMIT }))),
      ),
    },
    success: Schema.Struct({ entries: Schema.Array(AuditEntry) }),
  }),
) {}

export class StatsGroup extends HttpApiGroup.make("stats").add(
  HttpApiEndpoint.get("get", "/api/stats/:host/:slug", {
    params: LinkParams,
    success: LinkStats,
    error: NotFound,
  }),
) {}

export class LinkApi extends HttpApi.make("link-proxy")
  .add(SessionGroup)
  .add(RedirectsGroup)
  .add(AuditGroup)
  .add(StatsGroup)
  .middleware(SchemaErrors)
  .middleware(AccessAuth) {}

/**
 * The link proxy's data model, shared by the Worker and the admin page.
 * Everything here is pure: no bindings, no I/O.
 */
import { Schema } from "effect";

export const RESERVED_SLUGS: ReadonlySet<string> = new Set(["api", "healthz", "admin"]);
/** Mapping for the bare domain. The underscore keeps it from colliding with a public slug. */
export const ROOT_SLUG = "_root";
/** Catch-all for a hostname: any path without its own link is appended to this mapping's address. */
export const FALLBACK_SLUG = "_fallback";
/** How many days of visits the link list and the stats panel cover. */
export const VISIT_DAYS = 30;
export const AUDIT_MAX_LIMIT = 200;

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** A slug that can appear in a public URL. */
export const isValidSlug = (slug: string): boolean => SLUG_PATTERN.test(slug) && !RESERVED_SLUGS.has(slug);

/** A slug the admin API will store: any public slug, plus the root and fallback mappings. */
export const isManageableSlug = (slug: string): boolean =>
  slug === ROOT_SLUG || slug === FALLBACK_SLUG || isValidSlug(slug);

export const StatusCode = Schema.Literals([302, 307]);
export type StatusCode = typeof StatusCode.Type;

export const RedirectRecord = Schema.Struct({
  host: Schema.String,
  slug: Schema.String,
  destination_url: Schema.String,
  status_code: StatusCode,
  enabled: Schema.Boolean,
  updated_at: Schema.String,
});
export type RedirectRecord = typeof RedirectRecord.Type;

export const RedirectWithVisits = Schema.Struct({
  ...RedirectRecord.fields,
  /** Clicks by people; bots and link-preview fetchers are excluded. */
  visits_total: Schema.Number,
  /** Distinct visitors, counted per day and summed. */
  uniques_total: Schema.Number,
  /** One count per UTC day, oldest first, ending today. */
  visits_daily: Schema.Array(Schema.Number),
});
export type RedirectWithVisits = typeof RedirectWithVisits.Type;

export const AuditAction = Schema.Literals(["put", "delete"]);
export type AuditAction = typeof AuditAction.Type;

export const AuditEntry = Schema.Struct({
  id: Schema.Number,
  at: Schema.String,
  action: AuditAction,
  host: Schema.String,
  slug: Schema.String,
  actor: Schema.String,
  previous: Schema.NullOr(RedirectRecord),
  current: Schema.NullOr(RedirectRecord),
});
export type AuditEntry = typeof AuditEntry.Type;

export const Breakdown = Schema.Struct({ value: Schema.String, count: Schema.Number });
export type Breakdown = typeof Breakdown.Type;

export const RecentVisit = Schema.Struct({
  at: Schema.String,
  country: Schema.NullOr(Schema.String),
  referrer: Schema.String,
  /** The path passed through, for fallback links. */
  path: Schema.NullOr(Schema.String),
  /** Whether this was the visitor's first visit to the link that day. */
  new_visitor: Schema.Boolean,
});
export type RecentVisit = typeof RecentVisit.Type;

export const LinkStats = Schema.Struct({
  days: Schema.Number,
  visits: Schema.Number,
  uniques: Schema.Number,
  bots: Schema.Number,
  countries: Schema.Array(Breakdown),
  referrers: Schema.Array(Breakdown),
  paths: Schema.Array(Breakdown),
  /** The most recent visits by people, newest first. */
  recent: Schema.Array(RecentVisit),
});
export type LinkStats = typeof LinkStats.Type;

/** The referrer recorded for visits with no referring site. */
export const DIRECT_REFERRER = "(direct)";

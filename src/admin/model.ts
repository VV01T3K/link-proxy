import { Schema } from "effect";
import { AsyncData } from "foldkit";
import { defineTaggedUnion } from "foldkit/schema";
import { AuditEntry, LinkStats, RedirectWithVisits } from "../shared/domain.ts";

/** Why the dashboard could not be shown. */
export const LoadError = defineTaggedUnion({
  /** The Access session ended, or Access is not set up yet. */
  SignedOut: {},
  Failed: { message: Schema.String },
});
export type LoadError = typeof LoadError.Type;

export const Dashboard = Schema.Struct({
  user: Schema.String,
  hosts: Schema.Array(Schema.String),
  redirects: Schema.Array(RedirectWithVisits),
  entries: Schema.Array(AuditEntry),
});
export type Dashboard = typeof Dashboard.Type;

export const DashboardData = AsyncData.Schema(Dashboard, LoadError);
export const StatsData = AsyncData.Schema(LinkStats, Schema.String);

export const Notice = Schema.Struct({ id: Schema.Number, text: Schema.String, isError: Schema.Boolean });
export type Notice = typeof Notice.Type;

export const AddForm = Schema.Struct({
  host: Schema.String,
  slug: Schema.String,
  destination: Schema.String,
  isSubmitting: Schema.Boolean,
});
export type AddForm = typeof AddForm.Type;

export const Model = Schema.Struct({
  /** Where the page is served from, to build the addresses visitors open. */
  pageHostname: Schema.String,
  pageOrigin: Schema.String,
  dashboard: DashboardData.schema,
  addForm: AddForm,
  /** Destination edits not yet saved, by link key. */
  drafts: Schema.Record(Schema.String, Schema.String),
  /** Links with a change in flight, by link key. */
  busyLinks: Schema.Array(Schema.String),
  /** Open stats panels, by link key. */
  stats: Schema.Record(Schema.String, StatsData.schema),
  isHistoryOpen: Schema.Boolean,
  maybeNotice: Schema.Option(Notice),
  nextNoticeId: Schema.Number,
});
export type Model = typeof Model.Type;

export const Flags = Schema.Struct({
  pageHostname: Schema.String,
  pageOrigin: Schema.String,
  maybeAddHost: Schema.Option(Schema.String),
  isHistoryOpen: Schema.Boolean,
});
export type Flags = typeof Flags.Type;

/** A link's identity within the dashboard. */
export const linkKey = (link: { readonly host: string; readonly slug: string }): string => `${link.host} ${link.slug}`;

import { Schema } from "effect";
import { defineMessageUnion } from "foldkit/message";
import { LinkStats, StatusCode } from "../shared/domain.ts";
import { Dashboard, LoadError } from "./model.ts";

const Link = { host: Schema.String, slug: Schema.String };

/** A change to send for one link: replace its fields, or delete it. */
export const LinkChange = Schema.Union([
  Schema.TaggedStruct("Put", {
    destination_url: Schema.String,
    status_code: StatusCode,
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("Delete", {}),
]);
export type LinkChange = typeof LinkChange.Type;

export const Message = defineMessageUnion({
  SucceededLoadDashboard: { dashboard: Dashboard },
  FailedLoadDashboard: { error: LoadError },
  ClickedSignIn: {},
  CompletedReloadPage: {},

  UpdatedDraft: { ...Link, value: Schema.String },
  PressedDraftKey: { ...Link, key: Schema.String },
  ClickedSave: Link,
  SelectedStatusCode: { ...Link, value: Schema.String },
  ToggledEnabled: Link,
  ClickedDelete: Link,
  CompletedConfirmDelete: { ...Link, isConfirmed: Schema.Boolean },
  ClickedUndo: { entryId: Schema.Number },
  SucceededChangeLink: { ...Link, notice: Schema.String },
  FailedChangeLink: { ...Link, error: LoadError },

  ClickedStats: Link,
  SucceededFetchStats: { ...Link, stats: LinkStats },
  FailedFetchStats: { ...Link, error: LoadError },

  ClickedCopy: { url: Schema.String },
  SucceededCopyToClipboard: { url: Schema.String },
  FailedCopyToClipboard: {},

  SelectedAddHost: { host: Schema.String },
  CompletedSaveAddHost: {},
  UpdatedAddSlug: { value: Schema.String },
  UpdatedAddDestination: { value: Schema.String },
  SubmittedAddForm: {},
  SucceededAddLink: Link,
  FailedAddLink: { error: LoadError },

  ToggledHistory: { isOpen: Schema.Boolean },
  CompletedSaveHistoryOpen: {},

  CompletedWaitBeforeHidingNotice: { id: Schema.Number },
});
export type Message = typeof Message.Type;

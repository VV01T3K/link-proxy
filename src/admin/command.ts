import { BrowserKeyValueStore } from "@effect/platform-browser";
import { Duration, Effect, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Command } from "foldkit";
import { ApiClient, withLoadError } from "./client.ts";
import { LinkChange, Message } from "./message.ts";
import { Flags, LoadError } from "./model.ts";

const AUDIT_ENTRIES = 50;
const ADD_HOST_KEY = "add-host";
const HISTORY_OPEN_KEY = "history-open";

export const LoadDashboard = Command.define("LoadDashboard", {
  messages: [Message.SucceededLoadDashboard, Message.FailedLoadDashboard],
  execute: Effect.gen(function* () {
    const client = yield* ApiClient;
    const [me, list, audit] = yield* Effect.all(
      [client.session.me(), client.redirects.list(), client.audit.list({ query: { limit: AUDIT_ENTRIES } })],
      { concurrency: "unbounded" },
    );
    return Message.SucceededLoadDashboard({
      dashboard: { user: me.user, hosts: me.hosts, redirects: list.redirects, entries: audit.entries },
    });
  }).pipe(
    withLoadError,
    Effect.catch((error) => Effect.succeed(Message.FailedLoadDashboard({ error }))),
  ),
});

export const ChangeLink = Command.define("ChangeLink", {
  args: { host: Schema.String, slug: Schema.String, change: LinkChange, notice: Schema.String },
  messages: [Message.SucceededChangeLink, Message.FailedChangeLink],
  execute: ({ host, slug, change, notice }) =>
    Effect.gen(function* () {
      const client = yield* ApiClient;
      const params = { host, slug };
      if (change._tag === "Put") {
        const { destination_url, status_code, enabled } = change;
        yield* client.redirects.put({ params, payload: { destination_url, status_code, enabled } });
      } else {
        yield* client.redirects.delete({ params });
      }
      return Message.SucceededChangeLink({ host, slug, notice });
    }).pipe(
      withLoadError,
      Effect.catch((error) => Effect.succeed(Message.FailedChangeLink({ host, slug, error }))),
    ),
});

export const AddLink = Command.define("AddLink", {
  args: { host: Schema.String, slug: Schema.String, destination: Schema.String, name: Schema.String },
  messages: [Message.SucceededAddLink, Message.FailedAddLink],
  execute: ({ host, slug, destination, name }) =>
    Effect.gen(function* () {
      const client = yield* ApiClient;
      const params = { host, slug };
      const existing = yield* client.redirects.get({ params }).pipe(
        Effect.map(Option.some),
        Effect.catchTag("NotFound", () => Effect.succeedNone),
      );
      if (Option.isSome(existing)) {
        return yield* Effect.fail(
          LoadError.Failed({ message: `${name} already exists. Edit it in the table below.` }),
        );
      }
      yield* client.redirects.put({ params, payload: { destination_url: destination, status_code: 302, enabled: true } });
      return Message.SucceededAddLink({ host, slug });
    }).pipe(
      withLoadError,
      Effect.catch((error) => Effect.succeed(Message.FailedAddLink({ error }))),
    ),
});

export const FetchStats = Command.define("FetchStats", {
  args: { host: Schema.String, slug: Schema.String },
  messages: [Message.SucceededFetchStats, Message.FailedFetchStats],
  execute: ({ host, slug }) =>
    Effect.gen(function* () {
      const client = yield* ApiClient;
      const stats = yield* client.stats.get({ params: { host, slug } });
      return Message.SucceededFetchStats({ host, slug, stats });
    }).pipe(
      withLoadError,
      Effect.catch((error) => Effect.succeed(Message.FailedFetchStats({ host, slug, error }))),
    ),
});

export const ConfirmDelete = Command.define("ConfirmDelete", {
  args: { host: Schema.String, slug: Schema.String, name: Schema.String },
  messages: [Message.CompletedConfirmDelete],
  execute: ({ host, slug, name }) =>
    Effect.sync(() =>
      Message.CompletedConfirmDelete({
        host,
        slug,
        isConfirmed: window.confirm(`Delete ${name}? You can undo this from History.`),
      }),
    ),
});

export const CopyToClipboard = Command.define("CopyToClipboard", {
  args: { url: Schema.String },
  messages: [Message.SucceededCopyToClipboard, Message.FailedCopyToClipboard],
  execute: ({ url }) =>
    Effect.tryPromise(() => navigator.clipboard.writeText(url)).pipe(
      Effect.as(Message.SucceededCopyToClipboard({ url })),
      Effect.catch(() => Effect.succeed(Message.FailedCopyToClipboard())),
    ),
});

export const ReloadPage = Command.define("ReloadPage", {
  messages: [Message.CompletedReloadPage],
  execute: Effect.sync(() => {
    location.reload();
    return Message.CompletedReloadPage();
  }),
});

export const SaveAddHost = Command.define("SaveAddHost", {
  args: { host: Schema.String },
  messages: [Message.CompletedSaveAddHost],
  execute: ({ host }) =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      yield* store.set(ADD_HOST_KEY, host);
    }).pipe(
      Effect.ignore,
      Effect.as(Message.CompletedSaveAddHost()),
      Effect.provide(BrowserKeyValueStore.layerSessionStorage),
    ),
});

/** Remembers whether History is open across reloads of the page. */
export const SaveHistoryOpen = Command.define("SaveHistoryOpen", {
  args: { isOpen: Schema.Boolean },
  messages: [Message.CompletedSaveHistoryOpen],
  execute: ({ isOpen }) =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      yield* store.set(HISTORY_OPEN_KEY, isOpen ? "1" : "0");
    }).pipe(
      Effect.ignore,
      Effect.as(Message.CompletedSaveHistoryOpen()),
      Effect.provide(BrowserKeyValueStore.layerSessionStorage),
    ),
});

export const WaitBeforeHidingNotice = Command.define("WaitBeforeHidingNotice", {
  args: { id: Schema.Number, millis: Schema.Number },
  messages: [Message.CompletedWaitBeforeHidingNotice],
  execute: ({ id, millis }) =>
    Effect.sleep(Duration.millis(millis)).pipe(Effect.as(Message.CompletedWaitBeforeHidingNotice({ id }))),
});

/** What the page starts from: where it is served, and what this tab remembered. */
export const flags: Effect.Effect<Flags> = Effect.gen(function* () {
  const store = yield* KeyValueStore.KeyValueStore;
  const maybeAddHost = yield* store.get(ADD_HOST_KEY).pipe(
    Effect.map(Option.fromUndefinedOr),
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const historyOpen = yield* store.get(HISTORY_OPEN_KEY).pipe(Effect.orElseSucceed(() => undefined));
  return {
    pageHostname: location.hostname,
    pageOrigin: location.origin,
    maybeAddHost,
    isHistoryOpen: historyOpen === "1",
  };
}).pipe(Effect.provide(BrowserKeyValueStore.layerSessionStorage));

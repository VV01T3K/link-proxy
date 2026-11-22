import { Array as Arr, Option, Record } from "effect";
import { AsyncData, type Update } from "foldkit";
import { modifyFields } from "foldkit/struct";
import type { RedirectWithVisits } from "../shared/domain.ts";
import {
  AddLink,
  ChangeLink,
  ConfirmDelete,
  CopyToClipboard,
  FetchStats,
  LoadDashboard,
  ReloadPage,
  SaveAddHost,
  SaveHistoryOpen,
  WaitBeforeHidingNotice,
} from "./command.ts";
import type { ApiClient } from "./client.ts";
import { linkName } from "./format.ts";
import { type LinkChange, Message } from "./message.ts";
import { type Dashboard, DashboardData, type Flags, LoadError, type Model, StatsData, linkKey } from "./model.ts";

type UpdateReturn = Update.Return<Model, Message, ApiClient>;
interface Link {
  readonly host: string;
  readonly slug: string;
}

const NOTICE_MILLIS = 3000;
const ERROR_NOTICE_MILLIS = 8000;

export const init = (flags: Flags): UpdateReturn => ({
  model: {
    pageHostname: flags.pageHostname,
    pageOrigin: flags.pageOrigin,
    dashboard: DashboardData.Loading(),
    addForm: {
      host: Option.getOrElse(flags.maybeAddHost, () => ""),
      slug: "",
      destination: "",
      isSubmitting: false,
    },
    drafts: {},
    busyLinks: [],
    stats: {},
    isHistoryOpen: flags.isHistoryOpen,
    maybeNotice: Option.none(),
    nextNoticeId: 0,
  },
  commands: [LoadDashboard()],
});

const findLink = (model: Model, link: Link): Option.Option<RedirectWithVisits> =>
  AsyncData.getData(model.dashboard).pipe(
    Option.flatMap((dashboard) =>
      Arr.findFirst(dashboard.redirects, (record) => record.host === link.host && record.slug === link.slug),
    ),
  );

const notify = (model: Model, text: string, isError = false): UpdateReturn => ({
  model: modifyFields(model, {
    maybeNotice: () => Option.some({ id: model.nextNoticeId, text, isError }),
    nextNoticeId: (id) => id + 1,
  }),
  commands: [
    WaitBeforeHidingNotice({ id: model.nextNoticeId, millis: isError ? ERROR_NOTICE_MILLIS : NOTICE_MILLIS }),
  ],
});

/** Reloads the dashboard, keeping the current one on screen meanwhile. */
const reload = (model: Model): UpdateReturn =>
  Option.match(AsyncData.revalidateOrLoad(model.dashboard), {
    onNone: () => ({ model }),
    onSome: (dashboard) => ({ model: modifyFields(model, { dashboard: () => dashboard }), commands: [LoadDashboard()] }),
  });

/** Shows an error, or the signed-out page when the Access session has ended. */
const reportError = (model: Model, error: LoadError): UpdateReturn =>
  LoadError.match<UpdateReturn>(error, {
    SignedOut: () => ({ model: modifyFields(model, { dashboard: () => DashboardData.Failure({ error }) }) }),
    Failed: ({ message }) => notify(model, message, true),
  });

const setBusy = (model: Model, link: Link, isBusy: boolean): Model =>
  modifyFields(model, {
    busyLinks: (keys) => {
      const others = keys.filter((key) => key !== linkKey(link));
      return isBusy ? [...others, linkKey(link)] : others;
    },
  });

const changeLink = (model: Model, link: Link, change: LinkChange, notice: string): UpdateReturn => ({
  model: setBusy(model, link, true),
  commands: [ChangeLink({ host: link.host, slug: link.slug, change, notice })],
});

/** Saves a link with what its row currently shows: the edited destination, the type and the switch. */
const saveRow = (
  model: Model,
  link: Link,
  overrides: { readonly status_code?: 302 | 307; readonly enabled?: boolean } = {},
): UpdateReturn =>
  Option.match(findLink(model, link), {
    onNone: () => ({ model }),
    onSome: (record) =>
      changeLink(
        model,
        link,
        {
          _tag: "Put",
          destination_url: (model.drafts[linkKey(link)] ?? record.destination_url).trim(),
          status_code: overrides.status_code ?? record.status_code,
          enabled: overrides.enabled ?? record.enabled,
        },
        `Saved ${linkName(link)}`,
      ),
  });

const hasUnsavedDraft = (model: Model, link: Link): boolean =>
  Option.match(findLink(model, link), {
    onNone: () => false,
    onSome: (record) => {
      const draft = model.drafts[linkKey(link)];
      return draft !== undefined && draft.trim() !== record.destination_url;
    },
  });

/** The hostname the add form starts on: the remembered one if it still exists. */
const addFormHost = (current: string, dashboard: Dashboard): string =>
  dashboard.hosts.includes(current) ? current : (dashboard.hosts[0] ?? "");

export const update = (model: Model, message: Message): UpdateReturn =>
  Message.match<UpdateReturn>(message, {
    SucceededLoadDashboard: ({ dashboard }) => ({
      model: modifyFields(model, {
        dashboard: () => DashboardData.Success({ data: dashboard }),
        addForm: (form) => modifyFields(form, { host: (host) => addFormHost(host, dashboard) }),
      }),
    }),
    FailedLoadDashboard: ({ error }) =>
      Option.match(AsyncData.getData(model.dashboard), {
        // Keep what is on screen when a reload fails, unless the session has ended.
        onSome: (data) =>
          error._tag === "SignedOut"
            ? reportError(model, error)
            : reportError(modifyFields(model, { dashboard: () => DashboardData.Stale({ data, error }) }), error),
        onNone: () => ({ model: modifyFields(model, { dashboard: () => DashboardData.Failure({ error }) }) }),
      }),
    ClickedSignIn: () => ({ model, commands: [ReloadPage()] }),
    CompletedReloadPage: () => ({ model }),

    UpdatedDraft: ({ host, slug, value }) => ({
      model: modifyFields(model, { drafts: Record.set(linkKey({ host, slug }), value) }),
    }),
    PressedDraftKey: ({ host, slug, key }) => {
      const link = { host, slug };
      if (key === "Enter" && hasUnsavedDraft(model, link)) return saveRow(model, link);
      if (key === "Escape") return { model: modifyFields(model, { drafts: Record.remove(linkKey(link)) }) };
      return { model };
    },
    ClickedSave: (link) => saveRow(model, link),
    SelectedStatusCode: ({ host, slug, value }) =>
      saveRow(model, { host, slug }, { status_code: value === "307" ? 307 : 302 }),
    ToggledEnabled: (link) =>
      Option.match(findLink(model, link), {
        onNone: () => ({ model }),
        onSome: (record) => saveRow(model, link, { enabled: !record.enabled }),
      }),
    ClickedDelete: (link) => ({
      model,
      commands: [ConfirmDelete({ host: link.host, slug: link.slug, name: linkName(link) })],
    }),
    CompletedConfirmDelete: ({ host, slug, isConfirmed }) =>
      isConfirmed
        ? changeLink(model, { host, slug }, { _tag: "Delete" }, `Deleted ${linkName({ host, slug })}`)
        : { model },
    ClickedUndo: ({ entryId }) =>
      AsyncData.getData(model.dashboard).pipe(
        Option.flatMap((dashboard) => Arr.findFirst(dashboard.entries, (entry) => entry.id === entryId)),
        Option.match({
          onNone: () => ({ model }),
          // Put the link back to how it was before the change, or remove the link it created.
          onSome: (entry) =>
            changeLink(
              model,
              entry,
              entry.previous
                ? {
                    _tag: "Put",
                    destination_url: entry.previous.destination_url,
                    status_code: entry.previous.status_code,
                    enabled: entry.previous.enabled,
                  }
                : { _tag: "Delete" },
              "Change undone",
            ),
        }),
      ),
    SucceededChangeLink: ({ host, slug, notice }) => {
      const link = { host, slug };
      const saved = modifyFields(setBusy(model, link, false), { drafts: Record.remove(linkKey(link)) });
      const notified = notify(saved, notice);
      const reloaded = reload(notified.model);
      return { model: reloaded.model, commands: [...(notified.commands ?? []), ...(reloaded.commands ?? [])] };
    },
    FailedChangeLink: ({ host, slug, error }) => reportError(setBusy(model, { host, slug }, false), error),

    ClickedStats: (link) => {
      const key = linkKey(link);
      if (model.stats[key] !== undefined) return { model: modifyFields(model, { stats: Record.remove(key) }) };
      return {
        model: modifyFields(model, { stats: Record.set(key, StatsData.Loading()) }),
        commands: [FetchStats({ host: link.host, slug: link.slug })],
      };
    },
    SucceededFetchStats: ({ host, slug, stats }) => {
      const key = linkKey({ host, slug });
      // The panel may have been closed while the request was in flight.
      if (model.stats[key] === undefined) return { model };
      return { model: modifyFields(model, { stats: Record.set(key, StatsData.Success({ data: stats })) }) };
    },
    FailedFetchStats: ({ host, slug, error }) =>
      reportError(modifyFields(model, { stats: Record.remove(linkKey({ host, slug })) }), error),

    ClickedCopy: ({ url }) => ({ model, commands: [CopyToClipboard({ url })] }),
    SucceededCopyToClipboard: ({ url }) => notify(model, `Copied ${url}`),
    FailedCopyToClipboard: () => notify(model, "Could not copy to the clipboard", true),

    SelectedAddHost: ({ host }) => ({
      model: modifyFields(model, { addForm: (form) => modifyFields(form, { host: () => host }) }),
      commands: [SaveAddHost({ host })],
    }),
    CompletedSaveAddHost: () => ({ model }),
    UpdatedAddSlug: ({ value }) => ({
      model: modifyFields(model, { addForm: (form) => modifyFields(form, { slug: () => value }) }),
    }),
    UpdatedAddDestination: ({ value }) => ({
      model: modifyFields(model, { addForm: (form) => modifyFields(form, { destination: () => value }) }),
    }),
    SubmittedAddForm: () => {
      const form = model.addForm;
      if (form.isSubmitting) return { model };
      const link = { host: form.host, slug: form.slug.trim() };
      return {
        model: modifyFields(model, { addForm: (current) => modifyFields(current, { isSubmitting: () => true }) }),
        commands: [
          AddLink({ host: link.host, slug: link.slug, destination: form.destination.trim(), name: linkName(link) }),
        ],
      };
    },
    SucceededAddLink: (link) => {
      const cleared = modifyFields(model, {
        addForm: (form) =>
          modifyFields(form, { slug: () => "", destination: () => "", isSubmitting: () => false }),
      });
      const notified = notify(cleared, `Added ${linkName(link)}`);
      const reloaded = reload(notified.model);
      return { model: reloaded.model, commands: [...(notified.commands ?? []), ...(reloaded.commands ?? [])] };
    },
    FailedAddLink: ({ error }) =>
      reportError(
        modifyFields(model, { addForm: (form) => modifyFields(form, { isSubmitting: () => false }) }),
        error,
      ),

    ToggledHistory: ({ isOpen }) =>
      isOpen === model.isHistoryOpen
        ? { model }
        : {
            model: modifyFields(model, { isHistoryOpen: () => isOpen }),
            commands: [SaveHistoryOpen({ isOpen })],
          },
    CompletedSaveHistoryOpen: () => ({ model }),

    CompletedWaitBeforeHidingNotice: ({ id }) =>
      Option.match(model.maybeNotice, {
        onSome: (notice) =>
          notice.id === id ? { model: modifyFields(model, { maybeNotice: () => Option.none() }) } : { model },
        onNone: () => ({ model }),
      }),
  });

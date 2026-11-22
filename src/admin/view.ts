import { Option } from "effect";
import { AsyncData } from "foldkit";
import type { Document, Html, HtmlBuilder } from "foldkit/html";
import {
  type AuditEntry,
  type Breakdown,
  DIRECT_REFERRER,
  FALLBACK_SLUG,
  type LinkStats,
  ROOT_SLUG,
  type RecentVisit,
  type RedirectWithVisits,
} from "../shared/domain.ts";
import {
  countryLabel,
  linkName,
  plural,
  publicPath,
  publicUrl,
  when,
  whenExact,
  whenShort,
} from "./format.ts";
import { Message } from "./message.ts";
import { type Dashboard, type LoadError, type Model, linkKey } from "./model.ts";

type H = HtmlBuilder<Message>;

const COLUMNS = ["Link", "Destination", "Type", "On", "Visits", "Unique", "Last 30 days", "Changed", ""];
const SLUG_PATTERN = "_root|_fallback|[a-z0-9]([a-z0-9\\-]{0,62}[a-z0-9])?";

const loadingView = (h: H): Html => h.p([h.Class("muted")], ["Loading…"]);

const signedOutView = (h: H): Html =>
  h.section(
    [h.Class("card login stack")],
    [
      h.h1([], ["Link proxy"]),
      h.p([], ["You are not signed in, or your session has ended."]),
      h.button([h.Class("primary"), h.OnClick(Message.ClickedSignIn())], ["Sign in"]),
      h.p(
        [h.Class("muted small")],
        [
          "Sign-in is handled by Cloudflare Access. If this message keeps coming back, Access is not set up for this site yet: see the README.",
        ],
      ),
    ],
  );

const loadFailedView = (message: string, h: H): Html => h.p([], [`Could not load: ${message}`]);

const errorView = (error: LoadError, h: H): Html =>
  error._tag === "SignedOut" ? signedOutView(h) : loadFailedView(error.message, h);

const sparkline = (daily: ReadonlyArray<number>, h: H): Html => {
  const max = Math.max(1, ...daily);
  const total = daily.reduce((sum, count) => sum + count, 0);
  return h.svg(
    [
      h.Class("spark"),
      h.ViewBox(`0 0 ${daily.length * 4} 24`),
      h.Role("img"),
      h.AriaLabel(`${total} visits in the last ${daily.length} days`),
    ],
    [
      h.title([], [`${total} in the last ${daily.length} days · ${daily.at(-1) ?? 0} today`]),
      ...daily.map((count, index) => {
        const height = count === 0 ? 1 : Math.max(2, Math.round((count / max) * 24));
        return h.rect(
          [
            h.X(String(index * 4)),
            h.Y(String(24 - height)),
            h.Width("3"),
            h.Height(String(height)),
            ...(count === 0 ? [h.Class("zero")] : []),
          ],
          [],
        );
      }),
    ],
  );
};

const breakdownView = (title: string, rows: ReadonlyArray<Breakdown>, empty: string, h: H): Html => {
  const max = Math.max(1, ...rows.map((row) => row.count));
  return h.div(
    [h.Class("breakdown")],
    [
      h.h3([], [title]),
      rows.length === 0
        ? h.p([h.Class("muted small")], [empty])
        : h.ul(
            [h.Class("bars")],
            rows.map((row) =>
              h.keyed("li")(row.value, [], [
                h.span([h.Class("bar-label"), h.Title(row.value)], [row.value]),
                h.meter([h.Min("0"), h.Max(String(max)), h.Value(String(row.count)), h.AriaHidden(true)], []),
                h.span([h.Class("num")], [row.count.toLocaleString()]),
              ]),
            ),
          ),
    ],
  );
};

const visitView = (record: RedirectWithVisits, visit: RecentVisit, h: H): Html =>
  h.li(
    [],
    [
      h.time([h.Datetime(visit.at)], [whenExact(visit.at)]),
      h.span(
        [h.Class("muted")],
        [
          [
            countryLabel(visit.country),
            visit.referrer === DIRECT_REFERRER ? "opened directly" : `from ${visit.referrer}`,
            visit.new_visitor ? "first visit that day" : "repeat visit that day",
          ].join(" · "),
        ],
      ),
      ...(record.slug === FALLBACK_SLUG && visit.path ? [h.code([], [visit.path])] : []),
    ],
  );

const recentVisitsView = (record: RedirectWithVisits, visits: ReadonlyArray<RecentVisit>, h: H): Html =>
  h.div(
    [h.Class("breakdown recent")],
    [
      h.h3([], [`Recent visits (latest ${visits.length})`]),
      visits.length === 0
        ? h.p([h.Class("muted small")], ["No visits yet."])
        : h.ul([h.Class("visits")], visits.map((visit) => visitView(record, visit, h))),
    ],
  );

const statsPanel = (record: RedirectWithVisits, stats: LinkStats, h: H): Html => {
  const countries = stats.countries.map((row) => ({ value: countryLabel(row.value), count: row.count }));
  return h.div(
    [h.Class("stats")],
    [
      h.p(
        [],
        [
          `Last ${stats.days} days: `,
          h.strong([], [stats.visits.toLocaleString()]),
          ` ${plural(stats.visits, "visit")} from `,
          h.strong([], [stats.uniques.toLocaleString()]),
          ` unique ${plural(stats.uniques, "visitor")}. `,
          h.span([h.Class("muted")], [`${stats.bots.toLocaleString()} more from bots and link previews, not counted.`]),
        ],
      ),
      h.div(
        [h.Class("breakdowns")],
        [
          breakdownView("Countries", countries, "No visits yet.", h),
          breakdownView("Referring sites", stats.referrers, "No visits yet.", h),
          ...(record.slug === FALLBACK_SLUG ? [breakdownView("Paths passed through", stats.paths, "No paths yet.", h)] : []),
        ],
      ),
      recentVisitsView(record, stats.recent, h),
    ],
  );
};

const statsRow = (model: Model, record: RedirectWithVisits, h: H): ReadonlyArray<Html> => {
  const stats = model.stats[linkKey(record)];
  if (stats === undefined) return [];
  return [
    h.keyed("tr")(`${linkKey(record)} detail`, [h.Class("detail")], [
      h.td(
        [h.Colspan(COLUMNS.length)],
        [
          AsyncData.match(stats, {
            onIdle: () => loadingView(h),
            onLoading: () => loadingView(h),
            onRefreshing: (data) => statsPanel(record, data, h),
            onFailure: (error) => h.p([], [error]),
            onStale: ({ data }) => statsPanel(record, data, h),
            onSuccess: (data) => statsPanel(record, data, h),
          }),
        ],
      ),
    ]),
  ];
};

const linkRows = (model: Model, record: RedirectWithVisits, h: H): ReadonlyArray<Html> => {
  const link = { host: record.host, slug: record.slug };
  const key = linkKey(record);
  const draft = model.drafts[key] ?? record.destination_url;
  const isBusy = model.busyLinks.includes(key);
  const isStatsOpen = model.stats[key] !== undefined;
  const url = publicUrl(record, model);
  const row = h.keyed("tr")(key, [h.Class(record.enabled ? "" : "off")], [
    h.td(
      [h.Class("link")],
      [
        h.a([h.Href(url), h.Target("_blank"), h.Rel("noreferrer")], [publicPath(record.slug)]),
        ...(record.slug === ROOT_SLUG ? [h.span([h.Class("muted small note")], ["bare domain"])] : []),
        ...(record.slug === FALLBACK_SLUG ? [h.span([h.Class("muted small note")], ["everything else"])] : []),
      ],
    ),
    h.td(
      [h.Class("dest")],
      [
        h.input([
          h.Type("url"),
          h.Value(draft),
          h.Title(record.destination_url),
          h.AriaLabel("Destination"),
          h.OnInput((value) => Message.UpdatedDraft({ ...link, value })),
          h.OnKeyDown((pressed) => Message.PressedDraftKey({ ...link, key: pressed })),
        ]),
      ],
    ),
    h.td(
      [],
      [
        h.select(
          [
            h.AriaLabel("Redirect type"),
            h.Disabled(isBusy),
            h.OnChange((value) => Message.SelectedStatusCode({ ...link, value })),
          ],
          ["302", "307"].map((code) =>
            h.option([h.Value(code), h.Selected(String(record.status_code) === code)], [code]),
          ),
        ),
      ],
    ),
    h.td(
      [],
      [
        h.input([
          h.Type("checkbox"),
          h.Checked(record.enabled),
          h.Disabled(isBusy),
          h.AriaLabel("Enabled"),
          h.OnClick(Message.ToggledEnabled(link)),
        ]),
      ],
    ),
    h.td([h.Class("num")], [record.visits_total.toLocaleString()]),
    h.td([h.Class("num")], [record.uniques_total.toLocaleString()]),
    h.td([], [sparkline(record.visits_daily, h)]),
    h.td([h.Class("muted small changed"), h.Title(when(record.updated_at))], [whenShort(record.updated_at)]),
    h.td(
      [h.Class("actions")],
      [
        h.button(
          [
            h.Class("quiet primary"),
            h.Disabled(isBusy || draft.trim() === record.destination_url),
            h.OnClick(Message.ClickedSave(link)),
          ],
          ["Save"],
        ),
        " ",
        h.button(
          [h.Class("quiet"), h.AriaExpanded(isStatsOpen), h.OnClick(Message.ClickedStats(link))],
          ["Stats"],
        ),
        " ",
        h.button([h.Class("quiet"), h.OnClick(Message.ClickedCopy({ url }))], ["Copy"]),
        " ",
        h.button(
          [h.Class("quiet danger"), h.Disabled(isBusy), h.OnClick(Message.ClickedDelete(link))],
          ["Delete"],
        ),
      ],
    ),
  ]);
  return [row, ...statsRow(model, record, h)];
};

// Within a hostname: the bare domain first, then named links, then the catch-all.
const rank = (record: RedirectWithVisits): number =>
  record.slug === ROOT_SLUG ? 0 : record.slug === FALLBACK_SLUG ? 2 : 1;

const hostCard = (model: Model, dashboard: Dashboard, host: string, h: H): Html => {
  const links = dashboard.redirects.filter((record) => record.host === host).toSorted((a, b) => rank(a) - rank(b));
  return h.keyed("section")(host, [h.Class("card")], [
    h.h2([], [host]),
    links.length === 0
      ? h.p([h.Class("muted")], ["No links on this hostname yet."])
      : h.div(
          [h.Class("table-wrap")],
          [
            h.table(
              [],
              [
                h.thead([], [h.tr([], COLUMNS.map((title) => h.th([h.Scope("col")], [title])))]),
                h.tbody([], links.flatMap((record) => linkRows(model, record, h))),
              ],
            ),
          ],
        ),
  ]);
};

const addFormView = (model: Model, dashboard: Dashboard, h: H): Html => {
  const form = model.addForm;
  return h.form(
    [h.Class("card"), h.OnSubmit(Message.SubmittedAddForm())],
    [
      h.h2([], ["Add a link"]),
      h.div(
        [h.Class("row")],
        [
          h.label(
            [],
            [
              "Hostname",
              h.select(
                [h.OnChange((host) => Message.SelectedAddHost({ host }))],
                dashboard.hosts.map((host) => h.option([h.Value(host), h.Selected(host === form.host)], [host])),
              ),
            ],
          ),
          h.label(
            [],
            [
              "Short name",
              h.input([
                h.Type("text"),
                h.Placeholder("portfolio"),
                h.Required(true),
                h.Pattern(SLUG_PATTERN),
                h.Title("Lowercase letters, digits and inner hyphens, or one of the special names _root and _fallback."),
                h.Autocapitalize("none"),
                h.Value(form.slug),
                h.OnInput((value) => Message.UpdatedAddSlug({ value })),
              ]),
            ],
          ),
          h.label(
            [h.Class("grow")],
            [
              "Destination",
              h.input([
                h.Type("url"),
                h.Placeholder("https://…"),
                h.Required(true),
                h.Value(form.destination),
                h.OnInput((value) => Message.UpdatedAddDestination({ value })),
              ]),
            ],
          ),
          h.button([h.Class("primary"), h.Type("submit"), h.Disabled(form.isSubmitting)], ["Add link"]),
        ],
      ),
      h.p(
        [h.Class("muted small")],
        [
          "Special short names: _root redirects the bare hostname. _fallback catches every path without its own link and appends that path to the destination.",
        ],
      ),
    ],
  );
};

const describe = (entry: AuditEntry): string => {
  const name = linkName(entry);
  if (entry.action === "delete") return `Deleted ${name} (was ${entry.previous?.destination_url ?? "unknown"})`;
  if (!entry.previous || !entry.current) return `Created ${name} → ${entry.current?.destination_url ?? "unknown"}`;
  const changes: Array<string> = [];
  if (entry.previous.destination_url !== entry.current.destination_url) {
    changes.push(`destination ${entry.previous.destination_url} → ${entry.current.destination_url}`);
  }
  if (entry.previous.status_code !== entry.current.status_code) {
    changes.push(`type ${entry.previous.status_code} → ${entry.current.status_code}`);
  }
  if (entry.previous.enabled !== entry.current.enabled) changes.push(entry.current.enabled ? "enabled" : "disabled");
  return `Changed ${name}: ${changes.join(", ") || "no differences"}`;
};

const historyView = (model: Model, entries: ReadonlyArray<AuditEntry>, h: H): Html =>
  h.details(
    [h.Class("card"), h.Id("history"), h.Open(model.isHistoryOpen), h.OnToggle((isOpen) => Message.ToggledHistory({ isOpen }))],
    [
      h.summary([], [`History (${entries.length} most recent)`]),
      entries.length === 0
        ? h.p([h.Class("muted")], ["No changes yet."])
        : h.ul(
            [h.Class("plain")],
            entries.map((entry) =>
              h.keyed("li")(String(entry.id), [], [
                h.span(
                  [h.Class("grow")],
                  [describe(entry), h.br([]), h.span([h.Class("muted small")], [`${when(entry.at)} · ${entry.actor}`])],
                ),
                h.button(
                  [
                    h.Class("quiet"),
                    h.Title(
                      entry.previous
                        ? "Restore the link to how it was before this change"
                        : "Remove the link this change created",
                    ),
                    h.OnClick(Message.ClickedUndo({ entryId: entry.id })),
                  ],
                  ["Undo"],
                ),
              ]),
            ),
          ),
    ],
  );

const dashboardView = (model: Model, dashboard: Dashboard, h: H): ReadonlyArray<Html> => {
  const totalVisits = dashboard.redirects.reduce((sum, record) => sum + record.visits_total, 0);
  return [
    h.header(
      [h.Class("topbar")],
      [
        h.h1([], ["Link proxy"]),
        h.span(
          [h.Class("muted")],
          [
            `${dashboard.redirects.length} ${plural(dashboard.redirects.length, "link")} · ${totalVisits.toLocaleString()} visits`,
          ],
        ),
        h.span([h.Class("spacer")], []),
        h.span([h.Class("muted small")], [dashboard.user]),
        h.a([h.Href("/cdn-cgi/access/logout")], ["Sign out"]),
      ],
    ),
    addFormView(model, dashboard, h),
    ...dashboard.hosts.map((host) => hostCard(model, dashboard, host, h)),
    historyView(model, dashboard.entries, h),
  ];
};

const noticeView = (model: Model, h: H): Html =>
  Option.match(model.maybeNotice, {
    onNone: () => h.p([h.Id("status"), h.Role("status"), h.AriaLive("polite"), h.Hidden(true)], []),
    onSome: (notice) =>
      h.p(
        [h.Id("status"), h.Role("status"), h.AriaLive("polite"), ...(notice.isError ? [h.Class("error")] : [])],
        [notice.text],
      ),
  });

export const view = (model: Model, h: H): Document => ({
  title: "Link proxy",
  body: h.div(
    [],
    [
      h.main(
        [h.Id("app")],
        AsyncData.match(model.dashboard, {
          onIdle: () => [loadingView(h)],
          onLoading: () => [loadingView(h)],
          onRefreshing: (dashboard) => dashboardView(model, dashboard, h),
          onFailure: (error) => [errorView(error, h)],
          onStale: ({ data }) => dashboardView(model, data, h),
          onSuccess: (dashboard) => dashboardView(model, dashboard, h),
        }),
      ),
      noticeView(model, h),
    ],
  ),
});

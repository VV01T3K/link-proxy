const ROOT_SLUG = "_root";
const FALLBACK_SLUG = "_fallback";
const app = document.getElementById("app");
const statusEl = document.getElementById("status");
let statusTimer;

/** Tiny DOM builder. Text is always inserted as text nodes, never as HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === false || value == null) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== "list") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...children.flat().filter((child) => child != null && child !== false));
  return el;
}

function notify(message, isError = false) {
  clearTimeout(statusTimer);
  statusEl.textContent = message;
  statusEl.classList.toggle("error", isError);
  statusEl.hidden = false;
  statusTimer = setTimeout(() => (statusEl.hidden = true), isError ? 8000 : 3000);
}

async function api(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
    // When the Cloudflare Access session has ended, Access answers with a redirect to its login page.
    redirect: "manual",
  });
  if (response.type === "opaqueredirect") {
    const error = new Error("Signed out");
    error.status = 401;
    throw error;
  }
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error ?? `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return data;
}

/** Runs an action, showing its error (or a success message) and disabling the button meanwhile. */
async function run(button, action, success) {
  if (button) button.disabled = true;
  try {
    await action();
    if (success) notify(success);
  } catch (error) {
    if (error.status === 401) renderSignedOut();
    else notify(error.message, true);
  } finally {
    if (button) button.disabled = false;
  }
}

function renderSignedOut() {
  app.replaceChildren(
    h(
      "section",
      { className: "card login stack" },
      h("h1", {}, "Link proxy"),
      h("p", {}, "You are not signed in, or your session has ended."),
      h("button", { className: "primary", onclick: () => location.reload() }, "Sign in"),
      h(
        "p",
        { className: "muted small" },
        "Sign-in is handled by Cloudflare Access. If this message keeps coming back, Access is not set up for this site yet: see the README.",
      ),
    ),
  );
}

function sparkline(daily) {
  const ns = "http://www.w3.org/2000/svg";
  const max = Math.max(1, ...daily);
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", "spark");
  svg.setAttribute("viewBox", `0 0 ${daily.length * 4} 24`);
  svg.setAttribute("role", "img");
  const total = daily.reduce((sum, count) => sum + count, 0);
  svg.setAttribute("aria-label", `${total} visits in the last ${daily.length} days`);
  const title = document.createElementNS(ns, "title");
  title.textContent = `${total} in the last ${daily.length} days · ${daily.at(-1)} today`;
  svg.append(title);
  daily.forEach((count, i) => {
    const height = count === 0 ? 1 : Math.max(2, Math.round((count / max) * 24));
    const bar = document.createElementNS(ns, "rect");
    bar.setAttribute("x", i * 4);
    bar.setAttribute("y", 24 - height);
    bar.setAttribute("width", 3);
    bar.setAttribute("height", height);
    if (count === 0) bar.setAttribute("class", "zero");
    svg.append(bar);
  });
  return svg;
}

const COLUMNS = ["Link", "Destination", "Type", "On", "Visits", "Unique", "Last 30 days", "Changed", ""];
const publicPath = (slug) => (slug === ROOT_SLUG ? "/" : slug === FALLBACK_SLUG ? "/*" : `/${slug}`);
/** How a link is named in messages, e.g. `github.example.com/cruise`. */
const linkName = (item) => item.host + publicPath(item.slug);
const apiPath = (item) => `/api/redirects/${item.host}/${item.slug}`;
/** The address a visitor would open. In local development every hostname is served from this page's origin. */
function publicUrl(item) {
  const origin = location.hostname === item.host || location.hostname !== "localhost" ? `https://${item.host}` : location.origin;
  return origin + (item.slug === ROOT_SLUG || item.slug === FALLBACK_SLUG ? "/" : `/${item.slug}`);
}
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const whenShort = (iso) =>
  new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const whenExact = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });

function redirectRow(record, reload) {
  const destination = h("input", {
    type: "url",
    value: record.destination_url,
    title: record.destination_url,
    "aria-label": "Destination",
  });
  const status = h(
    "select",
    { "aria-label": "Redirect type" },
    h("option", { value: "302" }, "302"),
    h("option", { value: "307" }, "307"),
  );
  status.value = String(record.status_code);
  const enabled = h("input", { type: "checkbox", checked: record.enabled, "aria-label": "Enabled" });
  const save = h("button", { className: "quiet primary", disabled: true }, "Save");

  const commit = (button) =>
    run(
      button,
      async () => {
        await api("PUT", apiPath(record), {
          destination_url: destination.value.trim(),
          status_code: Number(status.value),
          enabled: enabled.checked,
        });
        await reload();
      },
      `Saved ${linkName(record)}`,
    );

  destination.addEventListener("input", () => (save.disabled = destination.value.trim() === record.destination_url));
  destination.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !save.disabled) commit(save);
    if (event.key === "Escape") {
      destination.value = record.destination_url;
      save.disabled = true;
    }
  });
  save.addEventListener("click", () => commit(save));
  status.addEventListener("change", () => commit(null));
  enabled.addEventListener("change", () => commit(null));

  const url = publicUrl(record);
  const detailCell = h("td", { colSpan: COLUMNS.length });
  const detail = h("tr", { className: "detail", hidden: true }, detailCell);
  const statsButton = h("button", { className: "quiet", "aria-expanded": "false" }, "Stats");
  statsButton.addEventListener("click", () => {
    if (!detail.hidden) {
      detail.hidden = true;
      statsButton.setAttribute("aria-expanded", "false");
      return;
    }
    run(statsButton, async () => {
      detailCell.replaceChildren(statsPanel(record, await api("GET", `/api/stats/${record.host}/${record.slug}`)));
      detail.hidden = false;
      statsButton.setAttribute("aria-expanded", "true");
    });
  });

  const row = h(
    "tr",
    { className: record.enabled ? "" : "off" },
    h(
      "td",
      { className: "link" },
      h("a", { href: url, target: "_blank", rel: "noreferrer" }, publicPath(record.slug)),
      record.slug === ROOT_SLUG && h("span", { className: "muted small note" }, "bare domain"),
      record.slug === FALLBACK_SLUG && h("span", { className: "muted small note" }, "everything else"),
    ),
    h("td", { className: "dest" }, destination),
    h("td", {}, status),
    h("td", {}, enabled),
    h("td", { className: "num" }, record.visits_total.toLocaleString()),
    h("td", { className: "num" }, record.uniques_total.toLocaleString()),
    h("td", {}, sparkline(record.visits_daily)),
    h("td", { className: "muted small changed", title: when(record.updated_at) }, whenShort(record.updated_at)),
    h(
      "td",
      { className: "actions" },
      save,
      " ",
      statsButton,
      " ",
      h(
        "button",
        {
          className: "quiet",
          onclick: (event) =>
            run(event.currentTarget, () => navigator.clipboard.writeText(url), `Copied ${url}`),
        },
        "Copy",
      ),
      " ",
      h(
        "button",
        {
          className: "quiet danger",
          onclick: (event) => {
            if (!confirm(`Delete ${linkName(record)}? You can undo this from History.`)) return;
            run(
              event.currentTarget,
              async () => {
                await api("DELETE", apiPath(record));
                await reload();
              },
              `Deleted ${linkName(record)}`,
            );
          },
        },
        "Delete",
      ),
    ),
  );
  return [row, detail];
}

function breakdown(title, rows, empty) {
  const max = Math.max(1, ...rows.map((row) => row.count));
  return h(
    "div",
    { className: "breakdown" },
    h("h3", {}, title),
    rows.length === 0
      ? h("p", { className: "muted small" }, empty)
      : h(
          "ul",
          { className: "bars" },
          rows.map((row) =>
            h(
              "li",
              {},
              h("span", { className: "bar-label", title: row.value }, row.value),
              h("meter", { min: 0, max, value: row.count, "aria-hidden": "true" }),
              h("span", { className: "num" }, row.count.toLocaleString()),
            ),
          ),
        ),
  );
}

const regionNames = new Intl.DisplayNames(undefined, { type: "region" });
function countryLabel(code) {
  if (!code) return "unknown country";
  try {
    return regionNames.of(code) ?? code;
  } catch {
    // Not a region code the browser knows; show it as stored.
    return code;
  }
}

function recentVisits(record, visits) {
  return h(
    "div",
    { className: "breakdown recent" },
    h("h3", {}, `Recent visits (latest ${visits.length})`),
    visits.length === 0
      ? h("p", { className: "muted small" }, "No visits yet.")
      : h(
          "ul",
          { className: "visits" },
          visits.map((visit) =>
            h(
              "li",
              {},
              h("time", { dateTime: visit.at }, whenExact(visit.at)),
              h(
                "span",
                { className: "muted" },
                [
                  countryLabel(visit.country),
                  visit.referrer === "(direct)" ? "opened directly" : `from ${visit.referrer}`,
                  visit.new_visitor ? "first visit that day" : "repeat visit that day",
                ].join(" · "),
              ),
              record.slug === FALLBACK_SLUG && visit.path && h("code", {}, visit.path),
            ),
          ),
        ),
  );
}

function statsPanel(record, stats) {
  const countries = stats.countries.map((row) => ({ value: countryLabel(row.value), count: row.count }));
  return h(
    "div",
    { className: "stats" },
    h(
      "p",
      {},
      `Last ${stats.days} days: `,
      h("strong", {}, stats.visits.toLocaleString()),
      ` visit${stats.visits === 1 ? "" : "s"} from `,
      h("strong", {}, stats.uniques.toLocaleString()),
      ` unique visitor${stats.uniques === 1 ? "" : "s"}. `,
      h("span", { className: "muted" }, `${stats.bots.toLocaleString()} more from bots and link previews, not counted.`),
    ),
    h(
      "div",
      { className: "breakdowns" },
      breakdown("Countries", countries, "No visits yet."),
      breakdown("Referring sites", stats.referrers, "No visits yet."),
      record.slug === FALLBACK_SLUG && breakdown("Paths passed through", stats.paths, "No paths yet."),
    ),
    recentVisits(record, stats.recent),
  );
}

function addForm(hosts, reload) {
  const remembered = sessionStorage.getItem("add-host");
  const host = h(
    "select",
    {},
    hosts.map((name) => h("option", { value: name }, name)),
  );
  if (hosts.includes(remembered)) host.value = remembered;
  host.addEventListener("change", () => sessionStorage.setItem("add-host", host.value));
  const slug = h("input", {
    type: "text",
    placeholder: "portfolio",
    required: true,
    pattern: "_root|_fallback|[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?",
    title: "Lowercase letters, digits and inner hyphens, or one of the special names _root and _fallback.",
    autocapitalize: "none",
  });
  const destination = h("input", { type: "url", placeholder: "https://…", required: true });
  return h(
    "form",
    {
      className: "card",
      onsubmit: (event) => {
        event.preventDefault();
        const item = { host: host.value, slug: slug.value.trim() };
        run(
          event.submitter,
          async () => {
            const existing = await api("GET", apiPath(item)).catch((error) =>
              error.status === 404 ? null : Promise.reject(error),
            );
            if (existing) throw new Error(`${linkName(item)} already exists. Edit it in the table below.`);
            await api("PUT", apiPath(item), { destination_url: destination.value.trim() });
            await reload();
          },
          `Added ${linkName(item)}`,
        );
      },
    },
    h("h2", {}, "Add a link"),
    h(
      "div",
      { className: "row" },
      h("label", {}, "Hostname", host),
      h("label", {}, "Short name", slug),
      h("label", { className: "grow" }, "Destination", destination),
      h("button", { className: "primary" }, "Add link"),
    ),
    h(
      "p",
      { className: "muted small" },
      "Special short names: _root redirects the bare hostname. _fallback catches every path without its own link and appends that path to the destination.",
    ),
  );
}

function describe(entry) {
  const path = linkName(entry);
  if (entry.action === "delete") return `Deleted ${path} (was ${entry.previous?.destination_url ?? "unknown"})`;
  if (!entry.previous) return `Created ${path} → ${entry.current.destination_url}`;
  const changes = [];
  if (entry.previous.destination_url !== entry.current.destination_url) {
    changes.push(`destination ${entry.previous.destination_url} → ${entry.current.destination_url}`);
  }
  if (entry.previous.status_code !== entry.current.status_code) {
    changes.push(`type ${entry.previous.status_code} → ${entry.current.status_code}`);
  }
  if (entry.previous.enabled !== entry.current.enabled) changes.push(entry.current.enabled ? "enabled" : "disabled");
  return `Changed ${path}: ${changes.join(", ") || "no differences"}`;
}

/** Puts a link back to how it was before the given history entry. */
async function undo(entry) {
  if (entry.previous) {
    const { destination_url, status_code, enabled } = entry.previous;
    await api("PUT", apiPath(entry), { destination_url, status_code, enabled });
  } else {
    await api("DELETE", apiPath(entry));
  }
}

function historyPanel(entries, reload) {
  return h(
    "details",
    { className: "card", id: "history", open: sessionStorage.getItem("history-open") === "1" },
    h("summary", {}, `History (${entries.length} most recent)`),
    entries.length === 0
      ? h("p", { className: "muted" }, "No changes yet.")
      : h(
          "ul",
          { className: "plain" },
          entries.map((entry) =>
            h(
              "li",
              {},
              h(
                "span",
                { className: "grow" },
                describe(entry),
                h("br"),
                h("span", { className: "muted small" }, `${when(entry.at)} · ${entry.actor}`),
              ),
              h(
                "button",
                {
                  className: "quiet",
                  title: entry.previous
                    ? "Restore the link to how it was before this change"
                    : "Remove the link this change created",
                  onclick: (event) =>
                    run(event.currentTarget, async () => (await undo(entry), await reload()), "Change undone"),
                },
                "Undo",
              ),
            ),
          ),
        ),
  );
}

async function renderDashboard() {
  const reload = renderDashboard;
  const [{ user, hosts }, { redirects }, { entries }] = await Promise.all([
    api("GET", "/api/me"),
    api("GET", "/api/redirects"),
    api("GET", "/api/audit?limit=50"),
  ]);
  const totalVisits = redirects.reduce((sum, record) => sum + record.visits_total, 0);
  // Within a hostname: the bare domain first, then named links, then the catch-all.
  const rank = (record) => (record.slug === ROOT_SLUG ? 0 : record.slug === FALLBACK_SLUG ? 2 : 1);

  const hostCards = hosts.map((host) => {
    const links = redirects.filter((record) => record.host === host).sort((a, b) => rank(a) - rank(b));
    const table =
      links.length === 0
        ? h("p", { className: "muted" }, "No links on this hostname yet.")
        : h(
            "div",
            { className: "table-wrap" },
            h(
              "table",
              {},
              h(
                "thead",
                {},
                h(
                  "tr",
                  {},
                  COLUMNS.map((title) =>
                    h("th", { scope: "col" }, title),
                  ),
                ),
              ),
              h("tbody", {}, links.flatMap((record) => redirectRow(record, reload))),
            ),
          );
    return h("section", { className: "card" }, h("h2", {}, host), table);
  });

  app.replaceChildren(
    h(
      "header",
      { className: "topbar" },
      h("h1", {}, "Link proxy"),
      h(
        "span",
        { className: "muted" },
        `${redirects.length} link${redirects.length === 1 ? "" : "s"} · ${totalVisits.toLocaleString()} visits`,
      ),
      h("span", { className: "spacer" }),
      h("span", { className: "muted small" }, user),
      h("a", { href: "/cdn-cgi/access/logout" }, "Sign out"),
    ),
    addForm(hosts, reload),
    ...hostCards,
    historyPanel(entries, reload),
  );

  // Remember whether History is open across the re-render that follows every change.
  document.getElementById("history").addEventListener("toggle", (event) => {
    sessionStorage.setItem("history-open", event.currentTarget.open ? "1" : "0");
  });
}

async function start() {
  try {
    await renderDashboard();
  } catch (error) {
    if (error.status === 401) renderSignedOut();
    else app.replaceChildren(h("p", {}, `Could not load: ${error.message}`));
  }
}

start();

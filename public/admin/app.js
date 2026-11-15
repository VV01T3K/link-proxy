const ROOT_SLUG = "_root";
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

const publicPath = (slug) => (slug === ROOT_SLUG ? "/" : `/${slug}`);
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function redirectRow(record, reload) {
  const destination = h("input", { type: "url", value: record.destination_url, "aria-label": "Destination" });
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
        await api("PUT", `/api/redirects/${record.slug}`, {
          destination_url: destination.value.trim(),
          status_code: Number(status.value),
          enabled: enabled.checked,
        });
        await reload();
      },
      `Saved ${publicPath(record.slug)}`,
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

  const url = location.origin + publicPath(record.slug);
  return h(
    "tr",
    { className: record.enabled ? "" : "off" },
    h(
      "td",
      { className: "link" },
      h("a", { href: url, target: "_blank", rel: "noreferrer" }, publicPath(record.slug)),
      record.slug === ROOT_SLUG && h("span", { className: "muted small" }, " (bare domain)"),
    ),
    h("td", { className: "dest" }, destination),
    h("td", {}, status),
    h("td", {}, enabled),
    h("td", { className: "num" }, record.visits_total.toLocaleString()),
    h("td", {}, sparkline(record.visits_daily)),
    h("td", { className: "muted small" }, when(record.updated_at)),
    h(
      "td",
      { className: "actions" },
      save,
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
            if (!confirm(`Delete ${publicPath(record.slug)}? You can undo this from History.`)) return;
            run(
              event.currentTarget,
              async () => {
                await api("DELETE", `/api/redirects/${record.slug}`);
                await reload();
              },
              `Deleted ${publicPath(record.slug)}`,
            );
          },
        },
        "Delete",
      ),
    ),
  );
}

function addForm(reload) {
  const slug = h("input", {
    type: "text",
    placeholder: "portfolio",
    required: true,
    pattern: "_root|[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?",
    title: "Lowercase letters, digits and inner hyphens. Use _root for the bare domain.",
    autocapitalize: "none",
  });
  const destination = h("input", { type: "url", placeholder: "https://…", required: true });
  return h(
    "form",
    {
      className: "card",
      onsubmit: (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const name = slug.value.trim();
        run(
          event.submitter,
          async () => {
            const existing = await api("GET", `/api/redirects/${name}`).catch((error) =>
              error.status === 404 ? null : Promise.reject(error),
            );
            if (existing) throw new Error(`${publicPath(name)} already exists. Edit it in the table below.`);
            await api("PUT", `/api/redirects/${name}`, { destination_url: destination.value.trim() });
            form.reset();
            await reload();
            slug.focus();
          },
          `Added ${publicPath(name)}`,
        );
      },
    },
    h("h2", {}, "Add a link"),
    h(
      "div",
      { className: "row" },
      h("label", {}, `Short name (${location.host}/…)`, slug),
      h("label", { className: "grow" }, "Destination", destination),
      h("button", { className: "primary" }, "Add link"),
    ),
    h("p", { className: "muted small" }, "Use the short name _root to redirect the bare domain."),
  );
}

function describe(entry) {
  const path = publicPath(entry.slug);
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
    await api("PUT", `/api/redirects/${entry.slug}`, { destination_url, status_code, enabled });
  } else {
    await api("DELETE", `/api/redirects/${entry.slug}`);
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
  const [{ user }, { redirects }, { entries }] = await Promise.all([
    api("GET", "/api/me"),
    api("GET", "/api/redirects"),
    api("GET", "/api/audit?limit=50"),
  ]);
  // The bare-domain mapping sorts first.
  redirects.sort((a, b) => (b.slug === ROOT_SLUG) - (a.slug === ROOT_SLUG));
  const totalVisits = redirects.reduce((sum, record) => sum + record.visits_total, 0);

  const table =
    redirects.length === 0
      ? h("p", { className: "muted" }, "No links yet. Add your first one above.")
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
                ["Link", "Destination", "Type", "On", "Visits", "Last 30 days", "Changed", ""].map((title) =>
                  h("th", { scope: "col" }, title),
                ),
              ),
            ),
            h("tbody", {}, redirects.map((record) => redirectRow(record, reload))),
          ),
        );

  app.replaceChildren(
    h(
      "header",
      { className: "topbar" },
      h("h1", {}, "Link proxy"),
      h(
        "span",
        { className: "muted" },
        `${location.host} · ${redirects.length} link${redirects.length === 1 ? "" : "s"} · ${totalVisits.toLocaleString()} visits`,
      ),
      h("span", { className: "spacer" }),
      h("span", { className: "muted small" }, user),
      h("a", { href: "/cdn-cgi/access/logout" }, "Sign out"),
    ),
    addForm(reload),
    h("section", { className: "card" }, h("h2", {}, "Links"), table),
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

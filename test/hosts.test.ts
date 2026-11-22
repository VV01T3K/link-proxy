import { describe, expect, it } from "vitest";
import type { AuditEntry, RedirectWithVisits } from "../src/shared/domain.ts";
import { AUTH, HOST, SECOND_HOST, call, env, put } from "./helpers";

const SECOND = `https://${SECOND_HOST}`;

/** Requests a public path on the second hostname. */
function visit(path: string, init?: RequestInit<IncomingRequestCfProperties>): Promise<Response> {
  return call(path, init, env, SECOND);
}

async function listed(host: string, slug: string): Promise<RedirectWithVisits | undefined> {
  const res = await call("/api/redirects", { headers: AUTH });
  const { redirects } = await res.json<{ redirects: RedirectWithVisits[] }>();
  return redirects.find((redirect) => redirect.host === host && redirect.slug === slug);
}

async function removeFallback(): Promise<void> {
  await call(`/api/redirects/${SECOND_HOST}/_fallback`, { method: "DELETE", headers: AUTH });
}

describe("links per hostname", () => {
  it("keeps the same short name separate on each hostname", async () => {
    await put("shared", { destination_url: "https://github.com/first" });
    await put("shared", { destination_url: "https://github.com/second" }, AUTH, SECOND_HOST);
    expect((await call("/shared")).headers.get("Location")).toBe("https://github.com/first");
    expect((await visit("/shared")).headers.get("Location")).toBe("https://github.com/second");
  });

  it("does not serve one hostname's links on the other", async () => {
    await removeFallback();
    await put("only-first", { destination_url: "https://github.com/octocat" });
    expect((await visit("/only-first")).status).toBe(404);
  });

  it("gives each hostname its own root", async () => {
    await removeFallback();
    await call(`/api/redirects/${HOST}/_root`, { method: "DELETE", headers: AUTH });
    await put("_root", { destination_url: "https://github.com/profile" }, AUTH, SECOND_HOST);
    expect((await visit("/")).headers.get("Location")).toBe("https://github.com/profile");
    expect((await call("/")).status).toBe(404);
  });

  it("counts visits and records history per hostname", async () => {
    await put("tally", { destination_url: "https://github.com/a" });
    await put("tally", { destination_url: "https://github.com/b" }, AUTH, SECOND_HOST);
    await visit("/tally");
    await visit("/tally");
    expect((await listed(SECOND_HOST, "tally"))?.visits_total).toBe(2);
    expect((await listed(HOST, "tally"))?.visits_total).toBe(0);

    const audit = await call("/api/audit?limit=200", { headers: AUTH });
    const { entries } = await audit.json<{ entries: AuditEntry[] }>();
    const hosts = entries.filter((entry) => entry.slug === "tally").map((entry) => entry.host);
    expect(hosts.sort()).toEqual([HOST, SECOND_HOST].sort());
  });

  it("rejects a hostname that is not configured", async () => {
    const res = await put("x", { destination_url: "https://github.com/octocat" }, AUTH, "other.example");
    expect(res.status).toBe(400);
  });

  it("refuses a destination on any of its own hostnames", async () => {
    const open = { ...env, ALLOWED_HOSTS: "*" };
    const res = await call(
      `/api/redirects/${HOST}/cross-loop`,
      { method: "PUT", headers: AUTH, body: JSON.stringify({ destination_url: `${SECOND}/shared` }) },
      open,
    );
    expect(res.status).toBe(400);
  });

  it("serves the admin API only on the first hostname", async () => {
    expect((await visit("/api/me", { headers: AUTH })).status).toBe(404);
    expect((await visit("/api/redirects", { headers: AUTH })).status).toBe(404);
    expect((await call("/api/me", { headers: AUTH })).status).toBe(200);
  });
});

describe("fallback pass-through", () => {
  const withFallback = (destination_url = "https://github.com/octocat") =>
    put("_fallback", { destination_url }, AUTH, SECOND_HOST);

  it("appends any undefined path to the fallback address", async () => {
    await withFallback();
    expect((await visit("/Hello-World")).headers.get("Location")).toBe("https://github.com/octocat/Hello-World");
    expect((await visit("/Hello-World/issues/1")).headers.get("Location")).toBe(
      "https://github.com/octocat/Hello-World/issues/1",
    );
    // Names that could never be a link (dots, capitals) are passed through too.
    expect((await visit("/some.repo")).headers.get("Location")).toBe("https://github.com/octocat/some.repo");
  });

  it("sends the bare domain to the fallback address when no root link exists", async () => {
    await call(`/api/redirects/${SECOND_HOST}/_root`, { method: "DELETE", headers: AUTH });
    await withFallback();
    expect((await visit("/")).headers.get("Location")).toBe("https://github.com/octocat/");
  });

  it("lets a named link win over the fallback", async () => {
    await withFallback();
    await put("cruise", { destination_url: "https://github.com/octocat/ResearchCruiseApp" }, AUTH, SECOND_HOST);
    expect((await visit("/cruise")).headers.get("Location")).toBe("https://github.com/octocat/ResearchCruiseApp");
  });

  it("keeps a paused link paused instead of passing it through", async () => {
    await withFallback();
    await put("paused", { destination_url: "https://github.com/octocat/x", enabled: false }, AUTH, SECOND_HOST);
    expect((await visit("/paused")).status).toBe(404);
  });

  it("only applies to its own hostname", async () => {
    await withFallback();
    expect((await call("/never-defined-anywhere")).status).toBe(404);
  });

  it("does not forward the query string", async () => {
    await withFallback();
    expect((await visit("/repo?token=secret")).headers.get("Location")).toBe("https://github.com/octocat/repo");
  });

  it("never passes reserved or internal paths through", async () => {
    await withFallback();
    for (const path of ["/admin/x", "/admin/app.js", "/_root", "/_fallback", "/_fallback/x"]) {
      expect((await visit(path)).status, path).toBe(404);
    }
  });

  it("cannot be steered outside the fallback address", async () => {
    await withFallback("https://github.com/octocat/");
    for (const path of ["//evil.example/x", "/..%2f..%2ftorvalds", "/%2e%2e/torvalds"]) {
      const res = await visit(path);
      const location = res.headers.get("Location");
      if (res.status !== 404) expect(location, path).toMatch(/^https:\/\/github\.com\/octocat\//);
    }
  });

  it.each([
    "/.git/config",
    "/.env",
    "/.svn/entries",
    "/repo/.hidden",
    "/favicon.ico",
    "/manifest.json",
    "/opensearch.xml",
    "/js/twint_ch.js",
    "/assets/js/auth.js",
    "/css/support_parent.css",
    "/wp-login.php",
    "/backup.ZIP",
    "/terraform.tfstate.backup",
    "/settings.py",
    "/_profiler/phpinfo",
    "/v2/_catalog",
  ])("refuses the probe or background request %s without counting it", async (path) => {
    await withFallback();
    const before = (await listed(SECOND_HOST, "_fallback"))?.visits_total ?? 0;
    expect((await visit(path)).status).toBe(404);
    expect((await listed(SECOND_HOST, "_fallback"))?.visits_total).toBe(before);
  });

  it.each([
    ["/link-proxy", "https://github.com/octocat/link-proxy"],
    ["/coPi.md", "https://github.com/octocat/coPi.md"],
    ["/Action.com-Prestashop", "https://github.com/octocat/Action.com-Prestashop"],
    ["/link-proxy/issues/12", "https://github.com/octocat/link-proxy/issues/12"],
    ["/link-proxy/blob/main/src/index.ts", "https://github.com/octocat/link-proxy/blob/main/src/index.ts"],
    ["/link-proxy/blob/main/.gitignore", "https://github.com/octocat/link-proxy/blob/main/.gitignore"],
    ["/link-proxy/tree/main/.github/workflows", "https://github.com/octocat/link-proxy/tree/main/.github/workflows"],
    ["/link-proxy/raw/main/package.json", "https://github.com/octocat/link-proxy/raw/main/package.json"],
  ])("still passes the page %s through", async (path, expected) => {
    await withFallback();
    expect((await visit(path)).headers.get("Location")).toBe(expected);
  });

  it("lets a named link use a name the fallback would refuse", async () => {
    await withFallback();
    await put("readme", { destination_url: "https://github.com/octocat/readme.txt" }, AUTH, SECOND_HOST);
    expect((await visit("/readme")).status).toBe(302);
  });

  it("counts passed-through visits under the fallback", async () => {
    await withFallback();
    const before = (await listed(SECOND_HOST, "_fallback"))?.visits_total ?? 0;
    await visit("/one");
    await visit("/two");
    expect((await listed(SECOND_HOST, "_fallback"))?.visits_total).toBe(before + 2);
  });

  it("stops passing through when disabled", async () => {
    await put("_fallback", { destination_url: "https://github.com/octocat", enabled: false }, AUTH, SECOND_HOST);
    expect((await visit("/anything")).status).toBe(404);
  });
});

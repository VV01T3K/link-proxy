import { describe, expect, it } from "vitest";
import type { AuditEntry, RedirectRecord, RedirectWithVisits } from "../src/shared/domain.ts";
import { ADMIN_EMAIL, AUTH, call, env, put } from "./helpers";

async function listed(slug: string): Promise<RedirectWithVisits | undefined> {
  const res = await call("/api/redirects", { headers: AUTH });
  const { redirects } = await res.json<{ redirects: RedirectWithVisits[] }>();
  return redirects.find((redirect) => redirect.slug === slug);
}

describe("public redirects", () => {
  it("redirects a known slug with 302 and no caching", async () => {
    await put("portfolio", { destination_url: "https://github.com/octocat" });
    const res = await call("/portfolio");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("https://github.com/octocat");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("honours a 307 status code", async () => {
    await put("temp", { destination_url: "https://github.com/octocat/hello", status_code: 307 });
    expect((await call("/temp")).status).toBe(307);
  });

  it("ignores case and trailing slashes, and answers HEAD", async () => {
    await put("mixed", { destination_url: "https://github.com/octocat" });
    expect((await call("/Mixed/")).status).toBe(302);
    expect((await call("/mixed", { method: "HEAD" })).status).toBe(302);
  });

  it("does not forward the incoming query string", async () => {
    await put("noquery", { destination_url: "https://github.com/octocat" });
    const res = await call("/noquery?token=secret");
    expect(res.headers.get("Location")).toBe("https://github.com/octocat");
  });

  it("follows an updated destination immediately", async () => {
    await put("moving", { destination_url: "https://github.com/old" });
    const update = await put("moving", { destination_url: "https://github.com/new" });
    expect(update.status).toBe(200);
    expect((await call("/moving")).headers.get("Location")).toBe("https://github.com/new");
  });

  it("returns 404 for unknown, disabled, nested and reserved paths", async () => {
    await put("off", { destination_url: "https://github.com/octocat", enabled: false });
    for (const path of ["/missing", "/off", "/a/b", "/favicon.ico", "/admin/x", "/_root"]) {
      expect((await call(path)).status, path).toBe(404);
    }
  });

  it("redirects the bare domain only once a root mapping exists", async () => {
    await call("/api/redirects/go.example/_root", { method: "DELETE", headers: AUTH });
    expect((await call("/")).status).toBe(404);
    await put("_root", { destination_url: "https://github.com/octocat" });
    const res = await call("/");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("https://github.com/octocat");
    // The mapping is reachable only as `/`, never under its internal name.
    expect((await call("/_root")).status).toBe(404);
  });

  it("stops redirecting to a host that has left the allowlist", async () => {
    await put("narrowed", { destination_url: "https://gist.github.com/octocat" });
    const res = await call("/narrowed", undefined, { ...env, ALLOWED_HOSTS: "github.com" });
    expect(res.status).toBe(404);
  });

  it("redirects to any https site when the allowlist is *, but never to itself", async () => {
    const open = { ...env, ALLOWED_HOSTS: "*" };
    const body = (destination_url: string) => ({ method: "PUT", headers: AUTH, body: JSON.stringify({ destination_url }) });
    expect((await call("/api/redirects/go.example/anywhere", body("https://example.com/page"), open)).status).toBe(201);
    expect((await call("/anywhere", undefined, open)).headers.get("Location")).toBe("https://example.com/page");
    // Tightening the allowlist again switches the link off without deleting it.
    expect((await call("/anywhere")).status).toBe(404);
    expect((await call("/api/redirects/go.example/loop", body("https://go.example/anywhere"), open)).status).toBe(400);
  });

  it("rejects non-GET methods", async () => {
    const res = await call("/portfolio", { method: "POST" });
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe("GET, HEAD");
  });

  it("sends /admin to the admin page at /admin/", async () => {
    const res = await call("/admin");
    expect(res.status).toBe(307);
    expect(res.headers.get("Location")).toBe("/admin/");
  });

  it("serves a health check", async () => {
    const res = await call("/healthz");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok\n");
  });
});

describe("visit counts", () => {
  it("counts each followed redirect, with today's count last in the daily series", async () => {
    await put("counted", { destination_url: "https://github.com/octocat" });
    expect((await listed("counted"))?.visits_total).toBe(0);

    for (let i = 0; i < 3; i++) await call("/counted");

    const record = await listed("counted");
    expect(record?.visits_total).toBe(3);
    expect(record?.visits_daily).toHaveLength(30);
    expect(record?.visits_daily.at(-1)).toBe(3);
    expect(record?.visits_daily.slice(0, -1).every((count) => count === 0)).toBe(true);
  });

  it("does not count HEAD requests, misses or disabled links", async () => {
    await put("quiet", { destination_url: "https://github.com/octocat" });
    await call("/quiet", { method: "HEAD" });
    await put("quiet", { destination_url: "https://github.com/octocat", enabled: false });
    await call("/quiet");
    expect((await listed("quiet"))?.visits_total).toBe(0);
  });

  it("includes older days in the total but not in the 30-day series", async () => {
    await put("aged", { destination_url: "https://github.com/octocat" });
    await env.DB.prepare("INSERT INTO visits (host, slug, day, count) VALUES ('go.example', 'aged', '2020-01-01', 7)").run();
    await call("/aged");
    const record = await listed("aged");
    expect(record?.visits_total).toBe(8);
    expect(record?.visits_daily.reduce((sum, count) => sum + count, 0)).toBe(1);
  });
});

describe("redirects API", () => {
  it("creates, reads, lists and deletes a mapping", async () => {
    const created = await put("crud", { destination_url: "https://github.com/octocat" });
    expect(created.status).toBe(201);
    const record = await created.json<RedirectRecord>();
    expect(record).toMatchObject({
      slug: "crud",
      destination_url: "https://github.com/octocat",
      status_code: 302,
      enabled: true,
    });
    expect(Date.parse(record.updated_at)).not.toBeNaN();

    const read = await call("/api/redirects/go.example/crud", { headers: AUTH });
    expect(await read.json()).toEqual(record);
    expect(await listed("crud")).toMatchObject(record);

    const deleted = await call("/api/redirects/go.example/crud", { method: "DELETE", headers: AUTH });
    expect(deleted.status).toBe(204);
    expect((await call("/crud")).status).toBe(404);
    expect((await call("/api/redirects/go.example/crud", { headers: AUTH })).status).toBe(404);
    expect((await call("/api/redirects/go.example/crud", { method: "DELETE", headers: AUTH })).status).toBe(404);
  });

  it.each([
    ["disallowed host", { destination_url: "https://example.com/" }],
    ["missing destination", {}],
    ["bad status code", { destination_url: "https://github.com/octocat", status_code: 301 }],
    ["non-boolean enabled", { destination_url: "https://github.com/octocat", enabled: "yes" }],
    ["unknown field", { destination_url: "https://github.com/octocat", status: 307 }],
    ["array body", []],
    ["malformed JSON", "{not json"],
  ])("rejects a PUT with %s", async (_name, body) => {
    const res = await put("invalid-input", body);
    expect(res.status).toBe(400);
    expect((await call("/invalid-input")).status).toBe(404);
  });

  it.each(["api", "healthz", "admin", "Upper", "-lead", "under_score"])("rejects the slug %s", async (slug) => {
    const res = await put(slug, { destination_url: "https://github.com/octocat" });
    expect(res.status).toBe(400);
  });

  it("returns 405 for unsupported methods and 404 for unknown API paths", async () => {
    expect((await call("/api/redirects", { method: "POST", headers: AUTH })).status).toBe(405);
    expect((await call("/api/redirects/go.example/some-slug", { method: "PATCH", headers: AUTH })).status).toBe(405);
    expect((await call("/api/nope", { headers: AUTH })).status).toBe(404);
  });

  it("records an audit trail, newest first, naming who made each change", async () => {
    await put("audited", { destination_url: "https://github.com/one" });
    await put("audited", { destination_url: "https://github.com/two" });
    await call("/api/redirects/go.example/audited", { method: "DELETE", headers: AUTH });

    const res = await call("/api/audit?limit=200", { headers: AUTH });
    const { entries } = await res.json<{ entries: AuditEntry[] }>();
    const mine = entries.filter((entry) => entry.slug === "audited");
    expect(mine.map((entry) => entry.action)).toEqual(["delete", "put", "put"]);
    expect(mine.every((entry) => entry.actor === ADMIN_EMAIL)).toBe(true);
    expect(mine[0].previous?.destination_url).toBe("https://github.com/two");
    expect(mine[0].current).toBeNull();
    expect(mine[1].previous?.destination_url).toBe("https://github.com/one");
    expect(mine[2].previous).toBeNull();
  });

  it("lists changes recorded before links had a hostname", async () => {
    // Snapshots stored before 0002_hosts had no `host`; 0005 fills it in from the row.
    const legacy = JSON.stringify({
      slug: "legacy",
      destination_url: "https://github.com/octocat",
      status_code: 302,
      enabled: true,
      updated_at: "2026-01-01T00:00:00.000Z",
    });
    await env.DB.prepare(
      "INSERT INTO audit (at, action, host, slug, actor, previous, current) VALUES ('2026-01-01T00:00:00.000Z', 'put', 'go.example', 'legacy', 'someone', NULL, ?)",
    )
      .bind(legacy)
      .run();
    const migrations = (env as unknown as { TEST_MIGRATIONS: { name: string; queries: string[] }[] }).TEST_MIGRATIONS;
    const backfill = migrations.find((migration) => migration.name.startsWith("0005"));
    for (const query of backfill?.queries ?? []) await env.DB.prepare(query).run();

    const res = await call("/api/audit?limit=200", { headers: AUTH });
    expect(res.status).toBe(200);
    const { entries } = await res.json<{ entries: AuditEntry[] }>();
    expect(entries.find((entry) => entry.slug === "legacy")?.current?.host).toBe("go.example");
  });

  it("accepts API paths with a trailing slash", async () => {
    expect((await call("/api/me/", { headers: AUTH })).status).toBe(200);
    expect((await call("/api/redirects/", { headers: AUTH })).status).toBe(200);
  });

  it("validates the audit limit", async () => {
    expect((await call("/api/audit?limit=0", { headers: AUTH })).status).toBe(400);
    expect((await call("/api/audit?limit=abc", { headers: AUTH })).status).toBe(400);
  });
});

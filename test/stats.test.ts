import { createScheduledController } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/worker/index.ts";
import type { LinkStats, RedirectWithVisits } from "../src/shared/domain.ts";
import { Option } from "effect";
import { isBot } from "../src/worker/visits.ts";
import { AUTH, BROWSER, HOST, SECOND_HOST, call, env, put } from "./helpers";

const DESTINATION = { destination_url: "https://github.com/octocat" };

interface Visitor {
  ip?: string;
  userAgent?: string;
  country?: string;
  referer?: string;
}

function visit(path: string, visitor: Visitor = {}, origin?: string): Promise<Response> {
  const headers: Record<string, string> = {
    "CF-Connecting-IP": visitor.ip ?? "203.0.113.1",
    "User-Agent": visitor.userAgent ?? BROWSER,
  };
  if (visitor.referer) headers.Referer = visitor.referer;
  const cf = { country: visitor.country ?? "PL" } as IncomingRequestCfProperties;
  return call(path, { headers, cf }, env, origin);
}

async function listed(slug: string, host = HOST): Promise<RedirectWithVisits> {
  const res = await call("/api/redirects", { headers: AUTH });
  const { redirects } = await res.json<{ redirects: RedirectWithVisits[] }>();
  return redirects.find((redirect) => redirect.host === host && redirect.slug === slug)!;
}

async function stats(slug: string, host = HOST): Promise<LinkStats> {
  return (await call(`/api/stats/${host}/${slug}`, { headers: AUTH })).json<LinkStats>();
}

describe("isBot", () => {
  it.each([
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
    "facebookexternalhit/1.1",
    "WhatsApp/2.23.20.0",
    "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
    "TelegramBot (like TwitterBot)",
    "curl/8.5.0",
    "python-requests/2.31.0",
    "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/120.0",
    "UptimeRobot/2.0",
    "",
  ])("treats %j as a bot", (userAgent) => {
    expect(isBot(Option.some(userAgent))).toBe(true);
  });

  it("treats a missing User-Agent as a bot", () => {
    expect(isBot(Option.none())).toBe(true);
  });

  it.each([
    BROWSER,
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
  ])("treats %j as a person", (userAgent) => {
    expect(isBot(Option.some(userAgent))).toBe(false);
  });
});

describe("bot filtering", () => {
  it("still redirects bots but keeps them out of the visit count", async () => {
    await put("bots", DESTINATION);
    const res = await visit("/bots", { userAgent: "Slackbot-LinkExpanding 1.0" });
    expect(res.status).toBe(302);
    await visit("/bots", { userAgent: "curl/8.5.0" });
    await visit("/bots");

    const record = await listed("bots");
    expect(record.visits_total).toBe(1);
    expect(record.uniques_total).toBe(1);
    expect(record.visits_daily.at(-1)).toBe(1);
    expect(await stats("bots")).toMatchObject({ visits: 1, uniques: 1, bots: 2 });
  });

  it("leaves bots out of the breakdowns", async () => {
    await put("bots-dims", DESTINATION);
    await visit("/bots-dims", { userAgent: "Googlebot/2.1", country: "US", referer: "https://google.com/" });
    const result = await stats("bots-dims");
    expect(result.countries).toEqual([]);
    expect(result.referrers).toEqual([]);
  });
});

describe("unique visitors", () => {
  it("counts a returning visitor once per day and different visitors separately", async () => {
    await put("uniq", DESTINATION);
    await visit("/uniq", { ip: "198.51.100.1" });
    await visit("/uniq", { ip: "198.51.100.1" });
    await visit("/uniq", { ip: "198.51.100.1" });
    await visit("/uniq", { ip: "198.51.100.2" });
    // Same address, different browser: counted as another visitor.
    await visit("/uniq", { ip: "198.51.100.1", userAgent: "Mozilla/5.0 Firefox/130.0" });

    const record = await listed("uniq");
    expect(record.visits_total).toBe(5);
    expect(record.uniques_total).toBe(3);
  });

  it("counts the same visitor separately on each link", async () => {
    await put("uniq-a", DESTINATION);
    await put("uniq-b", DESTINATION);
    await visit("/uniq-a", { ip: "198.51.100.9" });
    await visit("/uniq-b", { ip: "198.51.100.9" });
    expect((await listed("uniq-a")).uniques_total).toBe(1);
    expect((await listed("uniq-b")).uniques_total).toBe(1);
  });

  it("never stores the IP address", async () => {
    await put("no-ip", DESTINATION);
    await visit("/no-ip", { ip: "198.51.100.77" });
    const dump = JSON.stringify(
      await env.DB.batch([
        env.DB.prepare("SELECT * FROM visitors"),
        env.DB.prepare("SELECT * FROM visits"),
        env.DB.prepare("SELECT * FROM visit_dims"),
        env.DB.prepare("SELECT * FROM salts"),
      ]),
    );
    expect(dump).not.toContain("198.51.100.77");
    const row = await env.DB.prepare("SELECT hash FROM visitors WHERE slug = 'no-ip'").first<{ hash: string }>();
    expect(row?.hash).toMatch(/^[0-9a-f]{32}$/);
  });

  it("forgets past days' fingerprints and salts on the scheduled cleanup, keeping totals", async () => {
    await put("purge", DESTINATION);
    await visit("/purge", { ip: "198.51.100.50" });
    await env.DB.batch([
      env.DB.prepare("INSERT INTO visitors (host, slug, day, hash) VALUES (?, 'purge', '2020-01-01', 'old')").bind(HOST),
      env.DB.prepare("INSERT INTO salts (day, salt) VALUES ('2020-01-01', 'old-salt')"),
      env.DB.prepare(
        "INSERT INTO visit_dims (host, slug, day, kind, value, count) VALUES (?, 'purge', '2020-01-01', 'country', 'DE', 4)",
      ).bind(HOST),
      env.DB.prepare("INSERT INTO visits (host, slug, day, count, uniques, bots) VALUES (?, 'purge', '2020-01-01', 9, 4, 0)").bind(
        HOST,
      ),
    ]);

    await worker.scheduled(createScheduledController(), env);

    const count = async (sql: string) => (await env.DB.prepare(sql).first<{ n: number }>())!.n;
    expect(await count("SELECT COUNT(*) AS n FROM visitors WHERE day = '2020-01-01'")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM salts WHERE day = '2020-01-01'")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM visit_dims WHERE day = '2020-01-01'")).toBe(0);
    // Today's fingerprint survives, so the visitor is still counted once today.
    expect(await count("SELECT COUNT(*) AS n FROM visitors WHERE slug = 'purge'")).toBe(1);
    const record = await listed("purge");
    expect(record.visits_total).toBe(10);
    expect(record.uniques_total).toBe(5);
  });
});

describe("breakdowns", () => {
  it("totals visits by country, most frequent first", async () => {
    await put("geo", DESTINATION);
    await visit("/geo", { country: "PL", ip: "198.51.100.11" });
    await visit("/geo", { country: "PL", ip: "198.51.100.12" });
    await visit("/geo", { country: "DE", ip: "198.51.100.13" });
    expect((await stats("geo")).countries).toEqual([
      { value: "PL", count: 2 },
      { value: "DE", count: 1 },
    ]);
  });

  it("totals visits by referring site, storing only its hostname", async () => {
    await put("refs", DESTINATION);
    await visit("/refs", { referer: "https://news.ycombinator.com/item?id=123&secret=abc" });
    await visit("/refs", { referer: "https://news.ycombinator.com/" });
    await visit("/refs");
    await visit("/refs", { referer: "not a url" });
    // Arriving from one of the proxy's own hostnames is not a referral.
    await visit("/refs", { referer: `https://${SECOND_HOST}/somewhere` });

    const result = await stats("refs");
    expect(result.referrers).toEqual([
      { value: "(direct)", count: 3 },
      { value: "news.ycombinator.com", count: 2 },
    ]);
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("records which paths were passed through a fallback", async () => {
    const origin = `https://${SECOND_HOST}`;
    await put("_fallback", DESTINATION, AUTH, SECOND_HOST);
    const before = (await stats("_fallback", SECOND_HOST)).paths;
    const prior = (value: string) => before.find((row) => row.value === value)?.count ?? 0;
    await visit("/stats-repo", {}, origin);
    await visit("/stats-repo", {}, origin);
    await visit("/stats-repo/issues", {}, origin);

    const { paths } = await stats("_fallback", SECOND_HOST);
    expect(paths.find((row) => row.value === "/stats-repo")?.count).toBe(prior("/stats-repo") + 2);
    expect(paths.find((row) => row.value === "/stats-repo/issues")?.count).toBe(prior("/stats-repo/issues") + 1);
  });

  it("does not record paths for named links", async () => {
    await put("named", DESTINATION);
    await visit("/named");
    expect((await stats("named")).paths).toEqual([]);
  });

  it("returns zeros for a link nobody has visited", async () => {
    await put("lonely", DESTINATION);
    expect(await stats("lonely")).toEqual({
      days: 30,
      visits: 0,
      uniques: 0,
      bots: 0,
      countries: [],
      referrers: [],
      paths: [],
      recent: [],
    });
  });
});

describe("recent visits", () => {
  it("lists each visit by a person with its time, newest first", async () => {
    await put("timeline", DESTINATION);
    const started = Date.now();
    await visit("/timeline", { ip: "198.51.100.21", country: "PL", referer: "https://www.linkedin.com/feed/" });
    await visit("/timeline", { ip: "198.51.100.21", country: "PL" });
    await visit("/timeline", { ip: "198.51.100.22", country: "DE" });
    await visit("/timeline", { userAgent: "Slackbot-LinkExpanding 1.0" });

    const { recent } = await stats("timeline");
    expect(recent.map(({ country, referrer, new_visitor, path }) => ({ country, referrer, new_visitor, path }))).toEqual([
      { country: "DE", referrer: "(direct)", new_visitor: true, path: null },
      { country: "PL", referrer: "(direct)", new_visitor: false, path: null },
      { country: "PL", referrer: "www.linkedin.com", new_visitor: true, path: null },
    ]);
    for (const entry of recent) {
      const at = Date.parse(entry.at);
      expect(at).toBeGreaterThanOrEqual(started - 1000);
      expect(at).toBeLessThanOrEqual(Date.now() + 1000);
    }
  });

  it("includes the path for visits passed through a fallback", async () => {
    await put("_fallback", DESTINATION, AUTH, SECOND_HOST);
    await visit("/timeline-repo/pulls", {}, `https://${SECOND_HOST}`);
    const { recent } = await stats("_fallback", SECOND_HOST);
    expect(recent[0].path).toBe("/timeline-repo/pulls");
  });

  it("keeps only the 50 most recent visits in the response", async () => {
    await put("busy", DESTINATION);
    const insert = env.DB.prepare(
      "INSERT INTO visit_log (host, slug, at, country, referrer, path, new_visitor) VALUES (?, 'busy', ?, 'PL', '(direct)', NULL, 0)",
    );
    await env.DB.batch(
      Array.from({ length: 60 }, (_, i) => insert.bind(HOST, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString())),
    );
    const { recent } = await stats("busy");
    expect(recent).toHaveLength(50);
    expect(recent[0].at).toBe("2026-01-01T00:59:00.000Z");
  });

  it("drops log entries past the retention period on the scheduled cleanup", async () => {
    await put("old-log", DESTINATION);
    await visit("/old-log");
    await env.DB.prepare(
      "INSERT INTO visit_log (host, slug, at, country, referrer, path, new_visitor) VALUES (?, 'old-log', '2020-01-01T00:00:00.000Z', 'PL', '(direct)', NULL, 1)",
    )
      .bind(HOST)
      .run();
    await worker.scheduled(createScheduledController(), env);
    const { recent } = await stats("old-log");
    expect(recent).toHaveLength(1);
    expect(recent[0].at.startsWith("2020")).toBe(false);
  });

  it("stores nothing that identifies the visitor", async () => {
    await put("log-privacy", DESTINATION);
    await visit("/log-privacy", { ip: "198.51.100.88", referer: "https://example.org/private/page?user=42" });
    const dump = JSON.stringify((await env.DB.prepare("SELECT * FROM visit_log WHERE slug = 'log-privacy'").all()).results);
    expect(dump).not.toContain("198.51.100.88");
    expect(dump).not.toContain("user=42");
    expect(dump).not.toContain("Mozilla");
  });
});

describe("stats API", () => {
  it("requires sign-in", async () => {
    expect((await call(`/api/stats/${HOST}/geo`)).status).toBe(401);
  });

  it("rejects unknown hostnames, bad names and other methods", async () => {
    expect((await call("/api/stats/other.example/geo", { headers: AUTH })).status).toBe(404);
    expect((await call(`/api/stats/${HOST}/Bad_Name`, { headers: AUTH })).status).toBe(404);
    expect((await call(`/api/stats/${HOST}`, { headers: AUTH })).status).toBe(404);
    expect((await call(`/api/stats/${HOST}/geo`, { method: "POST", headers: AUTH })).status).toBe(405);
  });
});

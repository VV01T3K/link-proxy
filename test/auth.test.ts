import { describe, expect, it } from "vitest";
import type { AuditEntry } from "../src/shared/domain.ts";
import {
  ADMIN_EMAIL,
  AUD,
  AUTH,
  ORIGIN,
  TEAM,
  accessToken,
  call,
  env,
  generateSecretKey,
  generateSigningKey,
  keySetFetches,
  put,
  withToken,
} from "./helpers";

const DESTINATION = { destination_url: "https://github.com/octocat" };

async function statusWith(headers: Record<string, string>): Promise<number> {
  return (await call("/api/redirects", { headers })).status;
}

describe("Cloudflare Access tokens", () => {
  it("accepts a valid token and reports who is signed in", async () => {
    const res = await call("/api/me", { headers: AUTH });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ user: ADMIN_EMAIL, hosts: ["go.example", "github.example"] });
  });

  it("rejects a request with no token", async () => {
    expect(await statusWith({})).toBe(401);
    expect((await call("/api/me")).status).toBe(401);
  });

  it("rejects a token for another application, team or time", async () => {
    expect(await statusWith(withToken(await accessToken(undefined, { audience: "other-app" })))).toBe(401);
    expect(await statusWith(withToken(await accessToken(undefined, { issuer: "https://evil.cloudflareaccess.com" })))).toBe(401);
    expect(await statusWith(withToken(await accessToken(undefined, { expiresInSeconds: -60 })))).toBe(401);
  });

  it("rejects a token signed by someone else's key", async () => {
    const stranger = await generateSigningKey();
    expect(await statusWith(withToken(await accessToken(undefined, { key: stranger.privateKey })))).toBe(401);
  });

  it("rejects unsigned, symmetric-key and malformed tokens", async () => {
    const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    const claims = { email: ADMIN_EMAIL, iss: `https://${TEAM}`, aud: AUD, exp: Math.floor(Date.now() / 1000) + 600 };
    const unsigned = `${encode({ alg: "none", kid: "test-key" })}.${encode(claims)}.`;
    const symmetric = await accessToken({ email: ADMIN_EMAIL }, { key: await generateSecretKey() });
    for (const token of [unsigned, symmetric, "not-a-token", ""]) {
      expect(await statusWith(withToken(token)), token.slice(0, 24)).toBe(401);
    }
  });

  it("rejects a valid signature that names no user", async () => {
    expect(await statusWith(withToken(await accessToken({ sub: "someone" })))).toBe(401);
  });

  it("accepts an Access service token and labels it in the audit log", async () => {
    const service = withToken(await accessToken({ common_name: "backup-script.access" }));
    expect((await put("by-service", DESTINATION, service)).status).toBe(201);
    const audit = await call("/api/audit?limit=200", { headers: AUTH });
    const { entries } = await audit.json<{ entries: AuditEntry[] }>();
    expect(entries.find((entry) => entry.slug === "by-service")?.actor).toBe("service:backup-script.access");
  });

  it("fetches the Access key set once, not on every request", async () => {
    await call("/api/me", { headers: AUTH });
    const before = keySetFetches.count;
    for (let i = 0; i < 3; i++) expect((await call("/api/me", { headers: AUTH })).status).toBe(200);
    expect(keySetFetches.count).toBe(before);
  });

  it("no longer accepts a bearer token", async () => {
    expect(await statusWith({ Authorization: "Bearer test-token" })).toBe(401);
  });
});

describe("configuration", () => {
  it.each([
    ["audience missing", { ACCESS_AUD: "" }],
    ["team domain missing", { ACCESS_TEAM_DOMAIN: "" }],
    ["team domain malformed", { ACCESS_TEAM_DOMAIN: "not a domain" }],
  ])("rejects every request when Access is not configured: %s", async (_name, override) => {
    const res = await call("/api/redirects", { headers: AUTH }, { ...env, ...override });
    expect(res.status).toBe(401);
  });

  it("accepts the team domain written as a URL", async () => {
    const res = await call("/api/me", { headers: AUTH }, { ...env, ACCESS_TEAM_DOMAIN: `https://${TEAM}/` });
    expect(res.status).toBe(200);
  });
});

describe("cross-site requests", () => {
  it("refuses writes sent from another site, even with a valid token", async () => {
    const res = await put("csrf", DESTINATION, { ...AUTH, Origin: "https://evil.example" });
    expect(res.status).toBe(401);
    expect((await call("/csrf")).status).toBe(404);
  });

  it("allows writes from the admin page and from scripts", async () => {
    expect((await put("same-origin", DESTINATION, { ...AUTH, Origin: ORIGIN })).status).toBe(201);
    expect((await put("no-origin", DESTINATION)).status).toBe(201);
  });
});

describe("local development sign-in", () => {
  const devEnv = { ...env, ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "", DEV_ACCESS_EMAIL: "dev@localhost" };

  it("signs in as the configured user on localhost", async () => {
    const res = await call("/api/me", undefined, devEnv, "http://localhost:8787");
    expect(await res.json()).toMatchObject({ user: "dev@localhost" });
  });

  it("is ignored on any other hostname", async () => {
    expect((await call("/api/me", undefined, devEnv)).status).toBe(401);
    expect((await call("/api/me", undefined, devEnv, "https://localhost.evil.example")).status).toBe(401);
  });

  it("still refuses cross-site writes", async () => {
    const res = await call(
      "/api/redirects/go.example/dev-csrf",
      { method: "PUT", headers: { Origin: "https://evil.example" }, body: JSON.stringify(DESTINATION) },
      devEnv,
      "http://localhost:8787",
    );
    expect(res.status).toBe(401);
  });
});

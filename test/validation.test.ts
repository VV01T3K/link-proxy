import { Result } from "effect";
import { describe, expect, it } from "vitest";
import { isValidSlug } from "../src/shared/domain.ts";
import { DEFAULT_ALLOWED_HOSTS, parseAllowedHosts } from "../src/worker/env.ts";
import { validateDestination } from "../src/worker/validation.ts";

describe("isValidSlug", () => {
  it.each(["a", "portfolio", "my-repo", "a1", "x".repeat(64)])("accepts %s", (slug) => {
    expect(isValidSlug(slug)).toBe(true);
  });

  it.each(["", "-a", "a-", "A", "a_b", "a.b", "a/b", "api", "healthz", "x".repeat(65)])("rejects %j", (slug) => {
    expect(isValidSlug(slug)).toBe(false);
  });
});

describe("parseAllowedHosts", () => {
  it("falls back to the defaults when unset or blank", () => {
    expect(parseAllowedHosts(undefined)).toEqual(DEFAULT_ALLOWED_HOSTS);
    expect(parseAllowedHosts(" , ")).toEqual(DEFAULT_ALLOWED_HOSTS);
  });

  it("trims and lowercases entries", () => {
    expect(parseAllowedHosts(" GitHub.com , docs.github.com")).toEqual(["github.com", "docs.github.com"]);
  });
});

describe("validateDestination", () => {
  const hosts = DEFAULT_ALLOWED_HOSTS;
  const OWN = ["go.example", "github.example"];

  it("accepts and normalises an allowed https URL", () => {
    expect(validateDestination("https://GitHub.com/octocat?tab=repositories#top", hosts, OWN)).toEqual(
      Result.succeed("https://github.com/octocat?tab=repositories#top"),
    );
  });

  it.each([
    ["http scheme", "http://github.com/octocat"],
    ["javascript scheme", "javascript:alert(1)"],
    ["other host", "https://example.com/"],
    ["lookalike suffix", "https://github.com.evil.example/"],
    ["subdomain not on the list", "https://evil.github.com/"],
    ["userinfo trick", "https://github.com@evil.example/"],
    ["credentials", "https://user:pass@github.com/"],
    ["explicit port", "https://github.com:8443/"],
    ["relative path", "/octocat"],
    ["empty string", ""],
    ["non-string", 42],
    ["too long", "https://github.com/" + "a".repeat(2048)],
  ])("rejects %s", (_name, input) => {
    expect(Result.isFailure(validateDestination(input, hosts, OWN))).toBe(true);
  });

  it("accepts any https host when the allowlist contains *", () => {
    expect(validateDestination("https://example.com/page", ["*"], OWN)).toEqual(Result.succeed("https://example.com/page"));
    expect(Result.isFailure(validateDestination("http://example.com/", ["*"], OWN))).toBe(true);
    expect(Result.isFailure(validateDestination("https://user:pass@example.com/", ["*"], OWN))).toBe(true);
  });

  it("never accepts a link back to the proxy itself", () => {
    expect(Result.isFailure(validateDestination("https://go.example/other", ["*"], OWN))).toBe(true);
    expect(Result.isFailure(validateDestination("https://GO.example/other", ["go.example"], OWN))).toBe(true);
    expect(Result.isFailure(validateDestination("https://github.example/", ["*"], OWN))).toBe(true);
  });
});

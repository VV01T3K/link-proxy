/**
 * The Worker's bindings, the configuration read from them, and the per-invocation
 * execution context.
 */
import type { D1Database, ExecutionContext } from "@cloudflare/workers-types";
import { Config, ConfigProvider, Context, Effect, Layer, Option } from "effect";

/** The Worker's bindings. `alchemy.run.ts` declares the same names. */
export interface Env {
  DB: D1Database;
  /** Comma-separated hostnames served, each with its own links. The first carries the admin page and API. */
  LINK_HOSTS?: string;
  /** Comma-separated destination hostnames, or `*` for any https site. */
  ALLOWED_HOSTS?: string;
  /** Cloudflare Access team domain, e.g. `myteam.cloudflareaccess.com`. */
  ACCESS_TEAM_DOMAIN?: string;
  /** Application Audience (AUD) tag of the Access application protecting the admin paths. */
  ACCESS_AUD?: string;
  /** Local development only: act as this user when the request is for localhost. */
  DEV_ACCESS_EMAIL?: string;
}

/** The current invocation's `waitUntil`, provided with every request. */
export class ExecutionCtx extends Context.Service<ExecutionCtx, Pick<ExecutionContext, "waitUntil">>()(
  "link-proxy/ExecutionCtx",
) {}

export const DEFAULT_ALLOWED_HOSTS: ReadonlyArray<string> = ["github.com", "gist.github.com"];
export const ANY_HOST = "*";

const hostList = (raw: string): ReadonlyArray<string> =>
  raw
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host.length > 0);

export const parseAllowedHosts = (raw: string | undefined): ReadonlyArray<string> => {
  const hosts = hostList(raw ?? "");
  return hosts.length > 0 ? hosts : DEFAULT_ALLOWED_HOSTS;
};

/** Accepts the domain with or without a scheme or trailing slash. */
export const normalizeTeamDomain = (raw: string): Option.Option<string> => {
  const domain = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) ? Option.some(domain) : Option.none();
};

const optionalText = (name: string) =>
  Config.String(name).pipe(
    Config.option,
    Config.map(Option.filter((value) => value.trim().length > 0)),
  );

const config = Config.all({
  linkHosts: Config.String("LINK_HOSTS").pipe(Config.withDefault(""), Config.map(hostList)),
  allowedHosts: Config.String("ALLOWED_HOSTS").pipe(Config.withDefault(""), Config.map(parseAllowedHosts)),
  accessTeamDomain: optionalText("ACCESS_TEAM_DOMAIN").pipe(Config.map(Option.flatMap(normalizeTeamDomain))),
  accessAud: optionalText("ACCESS_AUD"),
  devAccessEmail: optionalText("DEV_ACCESS_EMAIL"),
});

export class AppConfig extends Context.Service<
  AppConfig,
  {
    /** Configured hostnames, lowercased. Empty when `LINK_HOSTS` is not set. */
    readonly linkHosts: ReadonlyArray<string>;
    readonly allowedHosts: ReadonlyArray<string>;
    readonly accessTeamDomain: Option.Option<string>;
    readonly accessAud: Option.Option<string>;
    readonly devAccessEmail: Option.Option<string>;
  }
>()("link-proxy/AppConfig") {
  /** Reads the configuration from the Worker's bindings. */
  static readonly fromEnv = (env: Env) =>
    Layer.effect(AppConfig, Effect.map(config.parse(ConfigProvider.fromUnknown(env)), AppConfig.of));
}

/** Runs an effect after the response is sent, keeping the Worker alive until it settles. */
export const runInBackground = <A, E, R>(
  label: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<void, never, R | ExecutionCtx> =>
  Effect.gen(function* () {
    const ctx = yield* ExecutionCtx;
    const services = yield* Effect.context<R>();
    ctx.waitUntil(
      Effect.runPromiseWith(services)(
        effect.pipe(Effect.catchCause((cause) => Effect.logError(`${label} failed`, cause))),
      ),
    );
  });

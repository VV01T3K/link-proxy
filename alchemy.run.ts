/**
 * Everything the link proxy runs on, as one Alchemy stack: the D1 database, the
 * Cloudflare Access application in front of the admin paths, and the Worker that
 * serves the redirects, the API and the Foldkit admin page.
 *
 * `bun run deploy` deploys the `prod` stage; `bun run dev` runs it all locally.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { defaultProviderMode } from "alchemy/ProviderMode";
import { Stage } from "alchemy/Stage";
import { Config, Effect, Layer, Option } from "effect";

/** Every hostname served, each with its own links. The first carries the admin page and API. */
const LINK_HOSTS = ["go.wsiwiec.com", "github.wsiwiec.com"];
const ADMIN_HOST = LINK_HOSTS[0];
/** Which sites a redirect may point at: `*` for any https site, or exact hostnames separated by commas. */
const ALLOWED_HOSTS = "*";
/** The Zero Trust team domain that signs Access tokens. */
const ACCESS_TEAM_DOMAIN = "vv01t3k-g.cloudflareaccess.com";

/** Paths Vite's dev server serves modules from. */
const VITE_DEV_PATHS = ["!/@vite/*", "!/@id/*", "!/@fs/*", "!/src/*", "!/node_modules/*"];

/** Comma-separated list, read from the deploy environment (`.env`). */
const list = (name: string) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Config.map((raw) =>
      raw
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  );

export const Database = Cloudflare.D1.Database("Database", {
  name: "link-proxy",
  // Applied on every deploy. A database migrated by Wrangler is adopted with its history.
  migrations: "./migrations",
});

export default Alchemy.Stack(
  "LinkProxy",
  {
    providers: Cloudflare.providers(),
    // Production state lives in the Cloudflare account; local development keeps its own in `.alchemy/`.
    state: Layer.unwrap(
      Effect.gen(function* () {
        return (yield* Stage) === "prod" ? Cloudflare.state() : Alchemy.localState();
      }),
    ),
  },
  Effect.gen(function* () {
    const isLocal = (yield* defaultProviderMode) === "local";
    const db = yield* Database;

    // People who may use the admin page, and Access service tokens for scripts.
    const allowedEmails = yield* list("ACCESS_ALLOWED_EMAILS");
    const serviceTokenIds = yield* list("ACCESS_SERVICE_TOKEN_IDS");
    // The id of an Access application made by hand, to take it over (and keep its AUD tag).
    const existingApplicationId = yield* Config.option(Config.String("ACCESS_APPLICATION_ID"));

    // Only the admin paths are behind Access: visitors following a link never log in.
    // Access has no local emulation, so `alchemy dev` signs in as a stand-in user instead.
    const access = isLocal
      ? undefined
      : yield* Cloudflare.Access.Application("Admin", {
          type: "self_hosted",
          name: "link-proxy",
          ...Option.match(existingApplicationId, { onNone: () => ({}), onSome: (applicationId) => ({ applicationId }) }),
          destinations: [
            { type: "public", uri: `${ADMIN_HOST}/admin` },
            { type: "public", uri: `${ADMIN_HOST}/api` },
          ],
          policies: [
            { name: "Owner", decision: "allow", include: allowedEmails.map((email) => ({ email })) },
            ...(serviceTokenIds.length > 0
              ? [
                  {
                    name: "Scripts",
                    decision: "non_identity" as const,
                    include: serviceTokenIds.map((tokenId) => ({ serviceToken: { tokenId } })),
                  },
                ]
              : []),
          ],
      });

    const worker = yield* Cloudflare.Website.Foldkit("LinkProxy", {
      name: "link-proxy",
      main: "src/worker/index.ts",
      compatibility: { date: "2026-11-01" },
      domain: { name: ADMIN_HOST, aliases: LINK_HOSTS.slice(1) },
      workersDev: { enabled: false, previewsEnabled: false },
      // Daily cleanup of visitor fingerprints (see src/worker/visits.ts).
      crons: ["17 0 * * *"],
      observability: { enabled: true },
      env: {
        DB: db,
        LINK_HOSTS: LINK_HOSTS.join(","),
        ALLOWED_HOSTS,
        ACCESS_TEAM_DOMAIN,
        ...(access ? { ACCESS_AUD: access.aud } : { DEV_ACCESS_EMAIL: "dev@localhost" }),
      },
      assets: {
        // The admin page is static and served straight from assets; every other path is the Worker's.
        // Under `alchemy dev` the page comes from Vite's dev server, which also serves its own modules.
        runWorkerFirst: ["/*", "!/admin/*", ...(isLocal ? VITE_DEV_PATHS : [])],
        notFoundHandling: "none",
      },
    });

    return { url: worker.url };
  }),
);

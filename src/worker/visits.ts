/**
 * Visit counting and statistics. Only running totals are stored: the visitor's IP
 * address is used to compute a salted daily fingerprint and is never written.
 */
import { D1Client } from "@effect/sql-d1";
import { Array as Arr, Clock, Context, DateTime, Effect, Layer, Option, Ref, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Hex } from "effect/encoding";
import { type Breakdown, DIRECT_REFERRER, FALLBACK_SLUG, LinkStats, VISIT_DAYS } from "../shared/domain.ts";
import { dayOf, daysBefore, millisBefore } from "./days.ts";

const DETAIL_RETENTION_DAYS = 90;
const RECENT_VISITS = 50;
const TOP_N = 10;
const MAX_VALUE_LENGTH = 120;

// Crawlers, link-preview fetchers, monitors and scripted clients. A missing User-Agent counts as a bot too.
const BOT_PATTERN =
  /bot\b|bot\/|crawl|spider|slurp|preview|scrape|monitor|uptime|pingdom|lighthouse|headless|facebookexternalhit|whatsapp|embedly|quora link|curl\/|wget|python|go-http-client|okhttp|axios|node-fetch|undici|java\/|libwww|httpclient|postman|insomnia/i;

export const isBot = (userAgent: Option.Option<string>): boolean =>
  Option.match(userAgent, { onNone: () => true, onSome: (agent) => agent === "" || BOT_PATTERN.test(agent) });

/** One followed redirect, as the redirect handler saw it. */
export interface Visit {
  readonly host: string;
  /** Every hostname this deployment serves; referrers from them count as direct. */
  readonly ownHosts: ReadonlyArray<string>;
  /** The mapping that produced the redirect. */
  readonly slug: string;
  /** The requested path, without trailing slashes. */
  readonly path: string;
  readonly userAgent: Option.Option<string>;
  readonly ip: string;
  readonly referer: Option.Option<string>;
  readonly country: Option.Option<string>;
}

/** The referring site's hostname. Visits arriving from the proxy's own hostnames count as direct. */
export const referrerOf = (referer: Option.Option<string>, ownHosts: ReadonlyArray<string>): string =>
  referer.pipe(
    Option.filter((value) => URL.canParse(value)),
    Option.map((value) => new URL(value).hostname.toLowerCase()),
    Option.filter((hostname) => hostname !== "" && !ownHosts.includes(hostname)),
    Option.map((hostname) => hostname.slice(0, MAX_VALUE_LENGTH)),
    Option.getOrElse(() => DIRECT_REFERRER),
  );

const decodeStats = Schema.decodeUnknownEffect(LinkStats);

export class Visits extends Context.Service<
  Visits,
  {
    readonly record: (visit: Visit) => Effect.Effect<void>;
    /** The last {@link VISIT_DAYS} days of one link. */
    readonly stats: (host: string, slug: string) => Effect.Effect<LinkStats>;
    /** Removes fingerprints and salts from past days, and breakdowns and the visit log past their retention. */
    readonly purge: Effect.Effect<void>;
  }
>()("link-proxy/Visits") {
  static readonly layer = Layer.effect(
    Visits,
    Effect.gen(function* () {
      const sql = yield* D1Client.D1Client;
      const digest = yield* Digest.Digest;
      const random = yield* SecureRandom.SecureRandom;
      // Reused within an isolate so most visits need no extra query for the salt.
      const cachedSalt = yield* Ref.make(Option.none<{ readonly day: string; readonly salt: string }>());

      const dailySalt = Effect.fn("Visits.dailySalt")(function* (day: string) {
        const cached = (yield* Ref.get(cachedSalt)).pipe(Option.filter((entry) => entry.day === day));
        if (Option.isSome(cached)) return cached.value.salt;
        const candidate = Hex.encode(yield* random.randomBytes(16));
        // Whichever request gets here first each day sets the salt; everyone else reads it back.
        const rows = yield* sql<{ salt: string }>`
          INSERT INTO salts (day, salt) VALUES (${day}, ${candidate})
          ON CONFLICT (day) DO UPDATE SET day = day RETURNING salt`;
        const salt = Arr.head(rows).pipe(
          Option.map((row) => row.salt),
          Option.getOrElse(() => candidate),
        );
        yield* Ref.set(cachedSalt, Option.some({ day, salt }));
        return salt;
      });

      const visitorHash = Effect.fn("Visits.visitorHash")(function* (day: string, visit: Visit) {
        const salt = yield* dailySalt(day);
        const input = new TextEncoder().encode(`${salt}|${visit.ip}|${Option.getOrElse(visit.userAgent, () => "")}`);
        const hash = yield* digest.digest(Digest.sha256, input);
        return Hex.encode(hash.slice(0, 16));
      });

      const record = Effect.fn("Visits.record")(function* (visit: Visit) {
        const now = yield* Clock.currentTimeMillis;
        const day = dayOf(now);
        const { host, slug } = visit;

        if (isBot(visit.userAgent)) {
          yield* sql`INSERT INTO visits (host, slug, day, count, uniques, bots) VALUES (${host}, ${slug}, ${day}, 0, 0, 1)
                     ON CONFLICT (host, slug, day) DO UPDATE SET bots = bots + 1`;
          return;
        }

        const referrer = referrerOf(visit.referer, visit.ownHosts);
        const passedPath =
          slug === FALLBACK_SLUG && visit.path !== "" ? Option.some(visit.path.slice(0, MAX_VALUE_LENGTH)) : Option.none();
        const dimension = (kind: string, value: string) =>
          sql`INSERT INTO visit_dims (host, slug, day, kind, value, count) VALUES (${host}, ${slug}, ${day}, ${kind}, ${value}, 1)
              ON CONFLICT (host, slug, day, kind, value) DO UPDATE SET count = count + 1`;
        const hash = yield* visitorHash(day, visit);

        const [, firstSeen] = yield* sql.batch([
          sql`INSERT INTO visits (host, slug, day, count, uniques, bots) VALUES (${host}, ${slug}, ${day}, 1, 0, 0)
              ON CONFLICT (host, slug, day) DO UPDATE SET count = count + 1`,
          // Returns a row only the first time this visitor is seen on this link today.
          sql`INSERT INTO visitors (host, slug, day, hash) VALUES (${host}, ${slug}, ${day}, ${hash})
              ON CONFLICT DO NOTHING RETURNING 1`,
          dimension("referrer", referrer),
          ...Option.toArray(Option.map(visit.country, (country) => dimension("country", country))),
          ...Option.toArray(Option.map(passedPath, (path) => dimension("path", path))),
        ]);
        const isNewVisitor = firstSeen.length > 0;

        yield* sql.batch([
          sql`INSERT INTO visit_log (host, slug, at, country, referrer, path, new_visitor)
              VALUES (${host}, ${slug}, ${DateTime.formatIso(DateTime.makeUnsafe(now))}, ${Option.getOrNull(visit.country)},
                      ${referrer}, ${Option.getOrNull(passedPath)}, ${isNewVisitor ? 1 : 0})`,
          ...(isNewVisitor
            ? [sql`UPDATE visits SET uniques = uniques + 1 WHERE host = ${host} AND slug = ${slug} AND day = ${day}`]
            : []),
        ]);
      }, (effect) => Effect.orDie(effect));

      const stats = Effect.fn("Visits.stats")(function* (host: string, slug: string) {
        const since = daysBefore(yield* Clock.currentTimeMillis, VISIT_DAYS - 1);
        const [totals, dims, log] = yield* sql.batch([
          sql<{ visits: number; uniques: number; bots: number }>`
            SELECT COALESCE(SUM(count), 0) AS visits, COALESCE(SUM(uniques), 0) AS uniques, COALESCE(SUM(bots), 0) AS bots
            FROM visits WHERE host = ${host} AND slug = ${slug} AND day >= ${since}`,
          sql<{ kind: string; value: string; count: number }>`
            SELECT kind, value, SUM(count) AS count FROM visit_dims
            WHERE host = ${host} AND slug = ${slug} AND day >= ${since} GROUP BY kind, value ORDER BY count DESC, value`,
          sql<{ at: string; country: string | null; referrer: string; path: string | null; new_visitor: number }>`
            SELECT at, country, referrer, path, new_visitor FROM visit_log
            WHERE host = ${host} AND slug = ${slug} ORDER BY id DESC LIMIT ${RECENT_VISITS}`,
        ]);
        const top = (kind: string): ReadonlyArray<Breakdown> =>
          dims
            .filter((row) => row.kind === kind)
            .slice(0, TOP_N)
            .map(({ value, count }) => ({ value, count }));
        return yield* decodeStats({
          days: VISIT_DAYS,
          ...totals[0],
          countries: top("country"),
          referrers: top("referrer"),
          paths: top("path"),
          recent: log.map((row) => ({ ...row, new_visitor: row.new_visitor === 1 })),
        });
      }, (effect) => Effect.orDie(effect));

      const purge = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const today = dayOf(now);
        yield* sql.batch([
          sql`DELETE FROM visitors WHERE day < ${today}`,
          sql`DELETE FROM salts WHERE day < ${today}`,
          sql`DELETE FROM visit_dims WHERE day < ${daysBefore(now, DETAIL_RETENTION_DAYS)}`,
          sql`DELETE FROM visit_log WHERE at < ${new Date(millisBefore(now, DETAIL_RETENTION_DAYS)).toISOString()}`,
        ]);
      }).pipe(Effect.orDie, Effect.withSpan("Visits.purge"));

      return Visits.of({ record, stats, purge });
    }),
  );
}

/**
 * Links and their change history, stored in D1.
 */
import { D1Client } from "@effect/sql-d1";
import { Array as Arr, Clock, Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import {
  AuditAction,
  AuditEntry,
  RedirectRecord,
  RedirectWithVisits,
  StatusCode,
  VISIT_DAYS,
} from "../shared/domain.ts";
import { lastDays } from "./days.ts";

const RedirectRow = Schema.Struct({
  ...RedirectRecord.fields,
  enabled: Schema.Number,
});
type RedirectRow = typeof RedirectRow.Encoded;

const RecordJson = Schema.fromJsonString(RedirectRecord);

// Audit rows store each side of the change as JSON text.
const AuditRow = Schema.Struct({
  ...AuditEntry.fields,
  previous: Schema.NullOr(RecordJson),
  current: Schema.NullOr(RecordJson),
});

const decodeRecord = Schema.decodeUnknownEffect(RedirectRecord);
const decodeListed = Schema.decodeUnknownEffect(Schema.Array(RedirectWithVisits));
const decodeAuditRows = Schema.decodeUnknownEffect(Schema.Array(AuditRow));
const encodeRecordJson = Schema.encodeEffect(RecordJson);

const fromRow = (row: RedirectRow) => ({ ...row, enabled: row.enabled === 1 });

export interface LinkChange {
  readonly host: string;
  readonly slug: string;
  readonly actor: string;
  readonly previous: Option.Option<RedirectRecord>;
}

export class Links extends Context.Service<
  Links,
  {
    readonly get: (host: string, slug: string) => Effect.Effect<Option.Option<RedirectRecord>>;
    /** Every link, with its visit totals and a count per day for the last {@link VISIT_DAYS} days. */
    readonly list: Effect.Effect<ReadonlyArray<RedirectWithVisits>>;
    /** Creates or replaces a link and records the change. */
    readonly put: (
      change: LinkChange,
      input: { readonly destination_url: string; readonly status_code: StatusCode; readonly enabled: boolean },
    ) => Effect.Effect<RedirectRecord>;
    /** Deletes an existing link and records the change. Its visit counts stay. */
    readonly remove: (change: LinkChange & { readonly previous: Option.Some<RedirectRecord> }) => Effect.Effect<void>;
    /** The most recent changes, newest first. */
    readonly audit: (limit: number) => Effect.Effect<ReadonlyArray<AuditEntry>>;
  }
>()("link-proxy/Links") {
  static readonly layer = Layer.effect(
    Links,
    Effect.gen(function* () {
      const sql = yield* D1Client.D1Client;

      const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

      const auditStatement = (
        action: AuditAction,
        change: LinkChange,
        current: Option.Option<RedirectRecord>,
        at: string,
      ) =>
        Effect.gen(function* () {
          const previousJson = yield* Effect.transposeOption(Option.map(change.previous, encodeRecordJson));
          const currentJson = yield* Effect.transposeOption(Option.map(current, encodeRecordJson));
          return sql`INSERT INTO audit (at, action, host, slug, actor, previous, current)
            VALUES (${at}, ${action}, ${change.host}, ${change.slug}, ${change.actor},
                    ${Option.getOrNull(previousJson)}, ${Option.getOrNull(currentJson)})`;
        });

      const get = Effect.fn("Links.get")(function* (host: string, slug: string) {
        const rows = yield* sql<RedirectRow>`SELECT * FROM redirects WHERE host = ${host} AND slug = ${slug}`;
        return yield* Effect.transposeOption(Option.map(Arr.head(rows), (row) => decodeRecord(fromRow(row))));
      }, (effect) => Effect.orDie(effect));

      const list = Effect.gen(function* () {
        const days = lastDays(yield* Clock.currentTimeMillis, VISIT_DAYS);
        const [redirects, totals, daily] = yield* sql.batch([
          sql<RedirectRow>`SELECT * FROM redirects ORDER BY host, slug`,
          sql<{ host: string; slug: string; total: number; uniques: number }>`
            SELECT host, slug, SUM(count) AS total, SUM(uniques) AS uniques FROM visits GROUP BY host, slug`,
          sql<{ host: string; slug: string; day: string; count: number }>`
            SELECT host, slug, day, count FROM visits WHERE day >= ${days[0]}`,
        ]);
        const key = (row: { host: string; slug: string }) => `${row.host} ${row.slug}`;
        const totalByLink = new Map(totals.map((row) => [key(row), row]));
        const countByDay = new Map(daily.map((row) => [`${key(row)} ${row.day}`, row.count]));
        return yield* decodeListed(
          redirects.map((row) => ({
            ...fromRow(row),
            visits_total: totalByLink.get(key(row))?.total ?? 0,
            uniques_total: totalByLink.get(key(row))?.uniques ?? 0,
            visits_daily: days.map((day) => countByDay.get(`${key(row)} ${day}`) ?? 0),
          })),
        );
      }).pipe(Effect.orDie, Effect.withSpan("Links.list"));

      const put = Effect.fn("Links.put")(function* (
        change: LinkChange,
        input: { readonly destination_url: string; readonly status_code: StatusCode; readonly enabled: boolean },
      ) {
        const at = yield* nowIso;
        const current: RedirectRecord = { host: change.host, slug: change.slug, ...input, updated_at: at };
        yield* sql.batch([
          sql`INSERT INTO redirects (host, slug, destination_url, status_code, enabled, updated_at)
              VALUES (${current.host}, ${current.slug}, ${current.destination_url}, ${current.status_code},
                      ${current.enabled ? 1 : 0}, ${current.updated_at})
              ON CONFLICT (host, slug) DO UPDATE SET destination_url = excluded.destination_url,
                status_code = excluded.status_code, enabled = excluded.enabled, updated_at = excluded.updated_at`,
          yield* auditStatement("put", change, Option.some(current), at),
        ]);
        return current;
      }, (effect) => Effect.orDie(effect));

      const remove = Effect.fn("Links.remove")(function* (change: LinkChange) {
        const at = yield* nowIso;
        yield* sql.batch([
          sql`DELETE FROM redirects WHERE host = ${change.host} AND slug = ${change.slug}`,
          yield* auditStatement("delete", change, Option.none(), at),
        ]);
      }, (effect) => Effect.orDie(effect));

      const audit = Effect.fn("Links.audit")(function* (limit: number) {
        return yield* decodeAuditRows(yield* sql`SELECT * FROM audit ORDER BY id DESC LIMIT ${limit}`);
      }, (effect) => Effect.orDie(effect));

      return Links.of({ get, list, put, remove, audit });
    }),
  );
}

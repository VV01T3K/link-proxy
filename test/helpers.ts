import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as testEnv } from "cloudflare:workers";
import { Effect, Layer, Redacted, Schema } from "effect";
import { Mac, SecureRandom, Signature } from "effect/crypto";
import { Jwk, Jwt } from "effect/jose";
import { vi } from "vitest";
import worker, { type Env } from "../src/worker/index.ts";

export const env = testEnv as unknown as Env;
export const ORIGIN = "https://go.example";
export const TEAM = "test.cloudflareaccess.com";
export const AUD = "test-aud";
export const ADMIN_EMAIL = "admin@example.com";
const KEY_ID = "test-key";
export const BROWSER = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

const CryptoLive = Layer.mergeAll(Signature.layerWebCrypto, Mac.layerWebCrypto).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto),
);

/** Runs an Effect the tests need, with Web Crypto available. */
export const run = <A, E>(
  effect: Effect.Effect<A, E, Signature.Signature | Mac.Mac | SecureRandom.SecureRandom>,
): Promise<A> => Effect.runPromise(Effect.provide(effect, CryptoLive));

/** A fresh RS256 key pair, as Access would sign with. */
export const generateSigningKey = (kid = KEY_ID) =>
  run(
    Effect.gen(function* () {
      const pair = yield* Jwk.generateKeyPair({ algorithm: "RS256", kid });
      return { publicJwk: pair.publicKey, privateKey: yield* Jwk.importPrivate(pair.privateKey, "RS256") };
    }),
  );

// Stand in for Cloudflare Access: one signing key, published at the team's certs URL.
const accessKey = await generateSigningKey();

/** How many times the Worker has fetched the Access key set. */
export const keySetFetches = { count: 0 };

vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url === `https://${TEAM}/cdn-cgi/access/certs`) {
    keySetFetches.count++;
    return Response.json({ keys: [accessKey.publicJwk] });
  }
  throw new Error(`unexpected outbound fetch: ${url}`);
});

export const TestClaims = Schema.Struct({
  email: Schema.optionalKey(Schema.String),
  common_name: Schema.optionalKey(Schema.String),
  sub: Schema.optionalKey(Schema.String),
  iss: Schema.String,
  aud: Schema.String,
  iat: Schema.Number,
  exp: Schema.Number,
});

interface TokenOptions {
  issuer?: string;
  audience?: string;
  /** How long the token stays valid, in seconds; negative for one that has already expired. */
  expiresInSeconds?: number;
  key?: Jwk.SigningKey;
}

/** A key Access does not know: an HMAC secret, as an attacker could choose themselves. */
export const generateSecretKey = () =>
  run(Effect.flatMap(Jwk.generateSecret("HS256", { kid: KEY_ID }), (secret) => Jwk.importSecret(secret, "HS256")));

/** Signs an Access-style token. Defaults produce one the Worker accepts. */
export function accessToken(
  claims: { email?: string; common_name?: string; sub?: string } = { email: ADMIN_EMAIL },
  options: TokenOptions = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return run(
    Jwt.sign(
      TestClaims,
      {
        ...claims,
        iss: options.issuer ?? `https://${TEAM}`,
        aud: options.audience ?? AUD,
        iat: now,
        exp: now + (options.expiresInSeconds ?? 3600),
      },
      options.key ?? accessKey.privateKey,
      { kid: KEY_ID },
    ).pipe(Effect.map(Redacted.value)),
  );
}

export function withToken(token: string): Record<string, string> {
  return { "Cf-Access-Jwt-Assertion": token };
}

/** Headers of a request that Access has let through for the admin user. */
export const AUTH = withToken(await accessToken());

/** Sends a request through the Worker and waits for background work (visit counting) to finish. */
export async function call(
  path: string,
  init?: RequestInit<IncomingRequestCfProperties>,
  withEnv: Env = env,
  origin = ORIGIN,
): Promise<Response> {
  const ctx = createExecutionContext();
  // Requests look like a browser unless a test sets its own User-Agent.
  const headers = new Headers(init?.headers);
  if (!headers.has("User-Agent")) headers.set("User-Agent", BROWSER);
  const response = await worker.fetch(
    new Request<unknown, IncomingRequestCfProperties>(origin + path, { ...init, headers }) as unknown as globalThis.Request,
    withEnv,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response as unknown as Response;
}

export const HOST = "go.example";
export const SECOND_HOST = "github.example";

export function put(
  slug: string,
  body: unknown,
  headers: Record<string, string> = AUTH,
  host = HOST,
): Promise<Response> {
  return call(`/api/redirects/${host}/${slug}`, {
    method: "PUT",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

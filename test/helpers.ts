import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as testEnv } from "cloudflare:workers";
import { type JWTPayload, SignJWT, exportJWK, generateKeyPair } from "jose";
import { vi } from "vitest";
import worker, { type Env } from "../src/index";

export const env = testEnv as unknown as Env;
export const ORIGIN = "https://go.example";
export const TEAM = "test.cloudflareaccess.com";
export const AUD = "test-aud";
export const ADMIN_EMAIL = "admin@example.com";
const KEY_ID = "test-key";
export const BROWSER = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

// Stand in for Cloudflare Access: one signing key, published at the team's certs URL.
const accessKey = await generateKeyPair("RS256", { extractable: true });
const publicJwk = { ...(await exportJWK(accessKey.publicKey)), kid: KEY_ID, alg: "RS256", use: "sig" };

vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url === `https://${TEAM}/cdn-cgi/access/certs`) return Response.json({ keys: [publicJwk] });
  throw new Error(`unexpected outbound fetch: ${url}`);
});

interface TokenOptions {
  issuer?: string;
  audience?: string;
  expiresIn?: string;
  key?: CryptoKey;
}

/** Signs an Access-style token. Defaults produce one the Worker accepts. */
export function accessToken(claims: JWTPayload = { email: ADMIN_EMAIL }, options: TokenOptions = {}): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: KEY_ID })
    .setIssuer(options.issuer ?? `https://${TEAM}`)
    .setAudience(options.audience ?? AUD)
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? "1h")
    .sign(options.key ?? accessKey.privateKey);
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
    new Request<unknown, IncomingRequestCfProperties>(origin + path, { ...init, headers }),
    withEnv,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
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

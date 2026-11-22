/**
 * The Worker's entry module. Each set of bindings gets one app, built on first use:
 * in production that is once per isolate.
 */
import type { ExecutionContext } from "@cloudflare/workers-types";
import { type App, makeApp } from "./app.ts";
import type { Env } from "./env.ts";

export type { Env } from "./env.ts";

const apps = new WeakMap<Env, App>();

const appFor = (env: Env): App => {
  const existing = apps.get(env);
  if (existing) return existing;
  const app = makeApp(env);
  apps.set(env, app);
  return app;
};

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => appFor(env).fetch(request, ctx),
  scheduled: (_controller: unknown, env: Env): Promise<void> => appFor(env).scheduled(),
};

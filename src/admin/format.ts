import { FALLBACK_SLUG, ROOT_SLUG } from "../shared/domain.ts";

/** The path visitors use: `/` for the bare domain and `/*` for the fallback. */
export const publicPath = (slug: string): string =>
  slug === ROOT_SLUG ? "/" : slug === FALLBACK_SLUG ? "/*" : `/${slug}`;

/** How a link is named in messages, e.g. `github.example.com/cruise`. */
export const linkName = (link: { readonly host: string; readonly slug: string }): string =>
  link.host + publicPath(link.slug);

/** The address a visitor would open. In local development every hostname is served from this page's origin. */
export const publicUrl = (
  link: { readonly host: string; readonly slug: string },
  page: { readonly pageHostname: string; readonly pageOrigin: string },
): string => {
  const isLocal = page.pageHostname === "localhost" && page.pageHostname !== link.host;
  const origin = isLocal ? page.pageOrigin : `https://${link.host}`;
  return origin + (link.slug === ROOT_SLUG || link.slug === FALLBACK_SLUG ? "/" : `/${link.slug}`);
};

export const when = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export const whenShort = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export const whenExact = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });

const regionNames = new Intl.DisplayNames(undefined, { type: "region" });

export const countryLabel = (code: string | null): string => {
  if (!code) return "unknown country";
  try {
    return regionNames.of(code) ?? code;
  } catch {
    // Not a region code the browser knows; show it as stored.
    return code;
  }
};

export const plural = (count: number, word: string): string => `${word}${count === 1 ? "" : "s"}`;

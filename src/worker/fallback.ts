// Second path segments under which a path is a file browser view, where dotfiles
// and any file extension are legitimate (e.g. `/repo/blob/main/.gitignore`).
const FILE_VIEWS = new Set(["blob", "tree", "raw", "blame", "commits", "edit", "-"]);

// Extensions requested by vulnerability scanners and by browsers on their own
// (favicon, manifest), never by someone following a link to a page.
const PROBE_EXTENSIONS = new Set([
  "js", "mjs", "css", "map", "json", "xml", "txt", "ico", "png", "jpg", "jpeg", "gif", "svg", "webp",
  "woff", "woff2", "ttf", "html", "htm", "php", "asp", "aspx", "jsp", "cgi", "env", "sql", "db", "sqlite",
  "bak", "old", "zip", "tar", "gz", "tgz", "rar", "7z", "log", "ini", "yml", "yaml", "conf", "config",
  "pem", "key", "sh", "py", "rb", "toml", "lock", "tfvars", "tfstate", "backup", "axd",
]);

/**
 * Whether a fallback should pass this path on. Scanner probes such as
 * `/.git/config`, `/_profiler` and `/js/app.js`, and browser background requests such as
 * `/favicon.ico`, are refused so they neither redirect nor count as visits.
 */
export function isPassThroughPath(path: string): boolean {
  const segments = path.split("/").filter(Boolean);
  if (segments.length >= 3 && FILE_VIEWS.has(segments[1].toLowerCase())) return true;
  // Hidden files and framework internals (`/.env`, `/_profiler/phpinfo`).
  if (segments.some((segment) => segment.startsWith(".") || segment.startsWith("_"))) return false;
  const extension = /\.([a-z0-9]+)$/i.exec(segments.at(-1) ?? "")?.[1].toLowerCase();
  return !extension || !PROBE_EXTENSIONS.has(extension);
}

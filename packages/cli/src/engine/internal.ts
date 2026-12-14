/**
 * The private engines: sinedied/zoon-internal cloned into internal/ (git-ignored), each of its engines/<name>/ linked
 * as engines/<name> and its TODO.md as TODO.md, so every command, page and skill finds them where the others are.
 * The links are listed in the repository's info/exclude, never committed. Without access (a fork) nothing is linked.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { paths, ROOT, run } from "./util.ts";

export const INTERNAL_REPO = "https://github.com/sinedied/zoon-internal.git";

const BEGIN = "# zoon's private engines, linked by opz internal (never commit them)";
const END = "# end of zoon's private engines";

export interface InternalLink {
  /** The link: engines/<name> or TODO.md. */
  path: string;
  /** What it points to, in internal/. */
  target: string;
}

export interface LinkResult {
  /** Links in place (new or already there). */
  linked: string[];
  /** Links into internal/ whose target is gone. */
  removed: string[];
  /** Paths a link can't take: a real file or folder, or a link that points elsewhere. */
  blocked: string[];
}

export interface SyncResult {
  action: "cloned" | "pulled" | "skipped" | "pull failed" | "not a clone";
  /** Git's last line when it failed. */
  message?: string;
}

/** What internal/ has to link: each engines/<name>/ with a plug.json, and TODO.md. */
export function internalLinks(root = ROOT): InternalLink[] {
  const p = paths(root);
  const engines = join(p.internal, "engines");
  const links: InternalLink[] = existsSync(engines)
    ? readdirSync(engines)
        .sort()
        .filter((name) => existsSync(join(engines, name, "plug.json")))
        .map((name) => ({ path: join(p.engines, name), target: join(engines, name) }))
    : [];
  const todo = join(p.internal, "TODO.md");
  if (existsSync(todo)) links.push({ path: join(root, "TODO.md"), target: todo });
  return links;
}

const inside = (path: string, dir: string) => path.startsWith(dir + sep);

/** Where a symlink points (absolute), or null when the path is no symlink. */
function linkTarget(path: string): string | null {
  const st = lstatSync(path, { throwIfNoEntry: false });
  return st?.isSymbolicLink() ? resolve(dirname(path), readlinkSync(path)) : null;
}

/** The symlinks opz internal may have made: those of engines/ and TODO.md. */
function existingLinks(root: string): string[] {
  const p = paths(root);
  const out = existsSync(p.engines) ? readdirSync(p.engines).map((f) => join(p.engines, f)) : [];
  out.push(join(root, "TODO.md"));
  return out.filter((f) => linkTarget(f) !== null);
}

/** Links internal/'s engines and TODO.md (relative links), removes stale ones, lists them in info/exclude. */
export function linkInternal(root = ROOT): LinkResult {
  const internal = paths(root).internal;
  const want = internalLinks(root);
  const result: LinkResult = { linked: [], removed: [], blocked: [] };
  for (const path of existingLinks(root)) {
    if (inside(linkTarget(path)!, internal) && !want.some((l) => l.path === path)) {
      rmSync(path);
      result.removed.push(path);
    }
  }
  for (const l of want) {
    const rel = relative(dirname(l.path), l.target);
    const target = linkTarget(l.path);
    if (target === l.target) {
      result.linked.push(l.path);
      continue;
    }
    if (target && inside(target, internal)) rmSync(l.path);
    else if (lstatSync(l.path, { throwIfNoEntry: false })) {
      result.blocked.push(l.path);
      continue;
    }
    symlinkSync(rel, l.path, l.path.endsWith(".md") ? "file" : "dir");
    result.linked.push(l.path);
  }
  writeExclude(root, result.linked);
  return result;
}

/** Clones internal/ (or pulls it when it is a clone already). A clone that fails (no access) skips them. */
export function syncInternal(root = ROOT, url = process.env.ZOON_INTERNAL_REPO || INTERNAL_REPO): SyncResult {
  const internal = paths(root).internal;
  // never wait on a password or a host key: without access it fails right away
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
  };
  const lastLine = (s: string) => s.trim().split("\n").at(-1) ?? "";
  if (!existsSync(internal)) {
    const r = run("git", ["clone", "--quiet", url, internal], { cwd: root, env });
    if (r.code === 0) return { action: "cloned" };
    rmSync(internal, { recursive: true, force: true });
    return { action: "skipped", message: lastLine(r.stderr || r.stdout) };
  }
  if (!existsSync(join(internal, ".git"))) return { action: "not a clone" };
  const r = run("git", ["-C", internal, "pull", "--ff-only", "--quiet"], { env });
  return r.code === 0 ? { action: "pulled" } : { action: "pull failed", message: lastLine(r.stderr || r.stdout) };
}

/** The repository's info/exclude (shared by its worktrees), or null outside a git repository. */
function excludeFile(root: string): string | null {
  const r = run("git", ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"], { cwd: root });
  if (r.code !== 0) return null;
  const top = run("git", ["rev-parse", "--show-toplevel"], { cwd: root });
  return top.code === 0 && realpathSync(top.stdout.trim()) === realpathSync(root) ? r.stdout.trim() : null;
}

/** Replaces opz internal's block of info/exclude with one pattern per link. */
function writeExclude(root: string, links: readonly string[]): void {
  const file = excludeFile(root);
  if (!file) return;
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = text.split("\n");
  const begin = lines.indexOf(BEGIN);
  const end = lines.indexOf(END, begin);
  const kept = (begin >= 0 && end > begin ? [...lines.slice(0, begin), ...lines.slice(end + 1)] : lines)
    .join("\n")
    .trimEnd();
  const patterns = links.map((l) => `/${relative(root, l).split(sep).join("/")}`);
  const block = patterns.length ? `${BEGIN}\n${patterns.join("\n")}\n${END}\n` : "";
  const next = [kept, block].filter(Boolean).join("\n\n");
  const out = next.endsWith("\n") || !next ? next : `${next}\n`;
  if (out === text) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, out);
}

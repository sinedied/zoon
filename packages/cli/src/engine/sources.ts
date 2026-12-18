/**
 * The engine repositories cloned beside zoon's own and linked into engines/, so every command, page and skill finds
 * their engines where the others are:
 * - internal: sinedied/zoon-internal, zoon's private engines (maintainers only), and its TODO.md linked as TODO.md.
 *   Without access (a fork) nothing is linked.
 * - community: sinedied/zoon-community, the engines OP-Z users contribute (in their own slot and plug id range).
 * Each is cloned into its folder (git-ignored), each of its engines/<name>/ linked as engines/<name>. The links are
 * listed in the repository's info/exclude (a block per source), never committed.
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

export type SourceName = "internal" | "community";

export interface Source {
  name: SourceName;
  /** Its clone's folder, at the repository's root. */
  dir: string;
  /** The repository cloned by default. */
  url: string;
  /** The environment variable that replaces it (a fork's URL). */
  env: string;
  /** Also links its TODO.md as TODO.md. */
  todo: boolean;
  /** The markers of its block in info/exclude. */
  begin: string;
  end: string;
}

export const INTERNAL_REPO = "https://github.com/sinedied/zoon-internal.git";
export const COMMUNITY_REPO = "https://github.com/sinedied/zoon-community.git";

export const SOURCES: Readonly<Record<SourceName, Source>> = {
  internal: {
    name: "internal",
    dir: "internal",
    url: INTERNAL_REPO,
    env: "ZOON_INTERNAL_REPO",
    todo: true,
    begin: "# zoon's private engines, linked by opz internal (never commit them)",
    end: "# end of zoon's private engines",
  },
  community: {
    name: "community",
    dir: "community",
    url: COMMUNITY_REPO,
    env: "ZOON_COMMUNITY_REPO",
    todo: false,
    begin: "# zoon-community's engines, linked by opz community (never commit them)",
    end: "# end of zoon-community's engines",
  },
};

export interface SourceLink {
  /** The link: engines/<name> or TODO.md. */
  path: string;
  /** What it points to, in the source's clone. */
  target: string;
}

export interface LinkResult {
  /** Links in place (new or already there). */
  linked: string[];
  /** Links into the source's clone whose target is gone. */
  removed: string[];
  /** Paths a link can't take: a real file or folder, or a link that points elsewhere. */
  blocked: string[];
}

export interface SyncResult {
  action: "cloned" | "pulled" | "skipped" | "pull failed" | "not a clone";
  /** Git's last line when it failed. */
  message?: string;
}

/** The source's clone: <root>/internal or <root>/community. */
export function sourceDir(name: SourceName, root = ROOT): string {
  return join(root, SOURCES[name].dir);
}

/** What a source's clone has to link: each engines/<name>/ with a plug.json, and TODO.md for internal. */
export function sourceLinks(name: SourceName, root = ROOT): SourceLink[] {
  const p = paths(root);
  const clone = sourceDir(name, root);
  const engines = join(clone, "engines");
  const links: SourceLink[] = existsSync(engines)
    ? readdirSync(engines)
        .sort()
        .filter((engine) => existsSync(join(engines, engine, "plug.json")))
        .map((engine) => ({ path: join(p.engines, engine), target: join(engines, engine) }))
    : [];
  const todo = join(clone, "TODO.md");
  if (SOURCES[name].todo && existsSync(todo)) links.push({ path: join(root, "TODO.md"), target: todo });
  return links;
}

const inside = (path: string, dir: string) => path.startsWith(dir + sep);

/** Where a symlink points (absolute), or null when the path is no symlink. */
function linkTarget(path: string): string | null {
  const st = lstatSync(path, { throwIfNoEntry: false });
  return st?.isSymbolicLink() ? resolve(dirname(path), readlinkSync(path)) : null;
}

/** The symlinks a source may have made: those of engines/ and TODO.md. */
function existingLinks(root: string): string[] {
  const p = paths(root);
  const out = existsSync(p.engines) ? readdirSync(p.engines).map((f) => join(p.engines, f)) : [];
  out.push(join(root, "TODO.md"));
  return out.filter((f) => linkTarget(f) !== null);
}

/** Links a source's engines (and TODO.md) relative, removes its stale links, lists them in info/exclude. */
export function linkSource(name: SourceName, root = ROOT): LinkResult {
  const clone = sourceDir(name, root);
  const want = sourceLinks(name, root);
  const result: LinkResult = { linked: [], removed: [], blocked: [] };
  for (const path of existingLinks(root)) {
    if (inside(linkTarget(path)!, clone) && !want.some((l) => l.path === path)) {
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
    if (target && inside(target, clone)) rmSync(l.path);
    else if (lstatSync(l.path, { throwIfNoEntry: false })) {
      result.blocked.push(l.path);
      continue;
    }
    symlinkSync(rel, l.path, l.path.endsWith(".md") ? "file" : "dir");
    result.linked.push(l.path);
  }
  writeExclude(root, SOURCES[name], result.linked);
  return result;
}

/** Clones a source (or pulls it when it is a clone already). A clone that fails (no access) skips it. */
export function syncSource(name: SourceName, root = ROOT, url?: string): SyncResult {
  const source = SOURCES[name];
  const clone = sourceDir(name, root);
  const from = url || process.env[source.env] || source.url;
  // never wait on a password or a host key: without access it fails right away
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
  };
  const lastLine = (s: string) => s.trim().split("\n").at(-1) ?? "";
  if (!existsSync(clone)) {
    const r = run("git", ["clone", "--quiet", from, clone], { cwd: root, env });
    if (r.code === 0) return { action: "cloned" };
    rmSync(clone, { recursive: true, force: true });
    return { action: "skipped", message: lastLine(r.stderr || r.stdout) };
  }
  if (!existsSync(join(clone, ".git"))) return { action: "not a clone" };
  const r = run("git", ["-C", clone, "pull", "--ff-only", "--quiet"], { env });
  return r.code === 0 ? { action: "pulled" } : { action: "pull failed", message: lastLine(r.stderr || r.stdout) };
}

/** The source an engine folder really lives in (through its link), or null for zoon's own engines. */
export function engineSource(dir: string, root = ROOT): SourceName | null {
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    real = resolve(dir);
  }
  for (const name of Object.keys(SOURCES) as SourceName[]) {
    const clone = sourceDir(name, root);
    const base = existsSync(clone) ? realpathSync(clone) : clone;
    if (inside(real, base)) return name;
  }
  return null;
}

/** The repository's info/exclude (shared by its worktrees), or null outside a git repository. */
function excludeFile(root: string): string | null {
  const r = run("git", ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"], { cwd: root });
  if (r.code !== 0) return null;
  const top = run("git", ["rev-parse", "--show-toplevel"], { cwd: root });
  return top.code === 0 && realpathSync(top.stdout.trim()) === realpathSync(root) ? r.stdout.trim() : null;
}

/** Replaces a source's block of info/exclude with one pattern per link. */
function writeExclude(root: string, source: Source, links: readonly string[]): void {
  const file = excludeFile(root);
  if (!file) return;
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = text.split("\n");
  const begin = lines.indexOf(source.begin);
  const end = lines.indexOf(source.end, begin);
  const kept = (begin >= 0 && end > begin ? [...lines.slice(0, begin), ...lines.slice(end + 1)] : lines)
    .join("\n")
    .trimEnd();
  const patterns = links.map((l) => `/${relative(root, l).split(sep).join("/")}`);
  const block = patterns.length ? `${source.begin}\n${patterns.join("\n")}\n${source.end}\n` : "";
  const next = [kept, block].filter(Boolean).join("\n\n");
  const out = next.endsWith("\n") || !next ? next : `${next}\n`;
  if (out === text) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, out);
}

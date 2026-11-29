/**
 * Dev server only: the engines page's player plays every engine of `engines/` from its current source.
 * `GET /@zoon/player-wasm?name=<plug.json name>` answers the engine's WebAssembly module (an effect's with supasaw
 * linked in as its source), the one `opz wasm` writes into its `build/wasm/` (the lab's file, so both share it):
 * built again when it is missing or older than what it is built from (the engine's and the source synth's .c, .h and
 * plug.json, the SDK headers, the host model). Without the WebAssembly toolchain, the engine's `dist/<name>.wasm` when
 * it has one. Errors answer JSON `{ error }`.
 */

import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

export const PLAYER_WASM_API = "/@zoon/player-wasm";
const ROOT = resolve(import.meta.dirname, "../../..");
const CLI = join(ROOT, "packages/cli/src/cli.ts");
/** The synth an effect's module links in as its source (packages/cli/src/engine/wasm.ts PLAYER_SOURCE). */
const PLAYER_SOURCE = "supasaw";

export interface PlayerWasmOptions {
  enginesDir: string;
  /** What every engine's module is built from too (the SDK headers, the host model). */
  shared: readonly string[];
  /** `opz wasm <dir> [--source <dir>]`: ok, or why not (`missing`: no WebAssembly toolchain). */
  build: (dir: string, source: string | null) => Promise<{ ok: boolean; missing?: boolean; log: string }>;
}

interface Engine {
  dir: string;
  name: string;
  kind: string;
}

function engines(dir: string): Engine[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => {
    const plug = join(dir, f, "plug.json");
    if (!existsSync(plug)) return [];
    try {
      const m = JSON.parse(readFileSync(plug, "utf8")) as { name?: string; kind?: string };
      return m.name && m.kind ? [{ dir: join(dir, f), name: m.name, kind: m.kind }] : [];
    } catch {
      return [];
    }
  });
}

/** The newest .c, .h or plug.json in a folder (and its subfolders when `deep`), 0 when none. */
function newest(dir: string, deep: boolean): number {
  if (!existsSync(dir)) return 0;
  let t = 0;
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, d.name);
    if (d.isDirectory()) {
      if (deep) t = Math.max(t, newest(path, true));
    } else if (/\.(c|h)$/.test(d.name) || d.name === "plug.json") t = Math.max(t, statSync(path).mtimeMs);
  }
  return t;
}

/** One build per module at a time: a second try while it builds waits for the same one. */
const building = new Map<string, Promise<{ file: string } | { error: string }>>();

/** The first line of a build's log worth showing: its first error, else its first line. */
function firstError(log: string): string {
  const lines = log.split("\n").map((l) => l.trim());
  return (lines.find((l) => /error/i.test(l)) ?? lines.find(Boolean) ?? "the build failed").replace(`${ROOT}/`, "");
}

/** The module of the engine named `name` (its plug.json name), built when it is missing or stale; null: no such engine. */
export async function playerWasm(
  name: string,
  o: PlayerWasmOptions,
): Promise<{ file: string } | { error: string } | null> {
  const list = engines(o.enginesDir);
  const e = list.find((x) => x.name === name);
  if (!e) return null;
  const source = e.kind === "fx" ? (list.find((x) => x.name === PLAYER_SOURCE) ?? null) : null;
  const file = join(e.dir, "build", "wasm", `${e.name}${source ? `+${source.name}` : ""}.wasm`);
  const inputs = Math.max(
    newest(e.dir, false),
    source ? newest(source.dir, false) : 0,
    ...o.shared.map((d) => newest(d, true)),
  );
  const built = existsSync(file) ? statSync(file).mtimeMs : 0;
  if (built >= inputs && built > 0) return { file };
  let job = building.get(file);
  if (!job) {
    job = o
      .build(e.dir, source?.dir ?? null)
      .then((r) => {
        if (r.ok) return { file };
        const dist = join(e.dir, "dist", `${e.name}.wasm`);
        if (r.missing && existsSync(dist)) return { file: dist };
        return { error: r.missing ? r.log : firstError(r.log) };
      })
      .finally(() => building.delete(file));
    building.set(file, job);
  }
  return job;
}

/** `opz wasm <dir> [--source <dir>] --json` in a child process: the dev server stays responsive while it builds. */
function buildWithCli(dir: string, source: string | null): Promise<{ ok: boolean; missing?: boolean; log: string }> {
  return new Promise((done) => {
    const args = [CLI, "wasm", dir, "--json", ...(source ? ["--source", source] : [])];
    const child = spawn(process.execPath, args, { cwd: ROOT });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => done({ ok: false, log: e.message }));
    child.on("close", (code) => {
      if (code === 3) return done({ ok: false, missing: true, log: stderr.replace(/^opz:\s*/, "").trim() });
      let log = stderr.trim();
      try {
        log = (JSON.parse(stdout) as { log: string }).log || log;
      } catch {
        // not JSON: the CLI failed before building (a bad plug.json), its message on stderr
      }
      done({ ok: code === 0, log });
    });
  });
}

export function playerWasmPlugin(
  options: PlayerWasmOptions = {
    enginesDir: join(ROOT, "engines"),
    shared: ["dev/sdk/include", "dev/sim/src", "dev/sim/wasm"].map((d) => join(ROOT, d)),
    build: buildWithCli,
  },
): Plugin {
  return {
    name: "zoon-player-wasm",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "", "http://localhost");
        if (url.pathname !== PLAYER_WASM_API) return next();
        const reply = (status: number, body: Buffer | string, type: string) => {
          res.statusCode = status;
          res.setHeader("Content-Type", type);
          res.setHeader("Cache-Control", "no-store");
          res.end(body);
        };
        try {
          const r = await playerWasm(url.searchParams.get("name") ?? "", options);
          if (!r) return reply(404, JSON.stringify({ error: "no such engine in engines/" }), "application/json");
          if ("error" in r) return reply(500, JSON.stringify({ error: r.error }), "application/json");
          reply(200, readFileSync(r.file), "application/wasm");
        } catch (e) {
          reply(500, JSON.stringify({ error: (e as Error).message }), "application/json");
        }
      });
    },
  };
}

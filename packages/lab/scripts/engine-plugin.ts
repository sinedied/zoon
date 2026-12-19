/**
 * The lab's dev-server side: lists the engines (engines/*, nothing else), builds an engine's
 * WebAssembly module with the host model (`opz wasm`), watches its sources, the SDK headers and the host model, and
 * rebuilds on save. The page gets `lab:build` events and hot-swaps the module into its AudioWorklet.
 *
 *   GET  /@lab/engines              EngineInfo[]
 *   POST /@lab/build?engine=ID[&source=SYNTH][&fx1=FX][&fx2=FX]   build if needed → BuildResult (an effect with a
 *        synth linked in: opz wasm --source, NAME+SOURCE.wasm; zoon effects on FX1/FX2: --fx1/--fx2, +fx1-FX)
 *   GET  /@lab/wasm?engine=ID[&source=SYNTH][&fx1=FX][&fx2=FX]    the last good module
 *   POST /@lab/bake?engine=ID       { tweaks, tables } → plug.json with them as defaults (an explicit button)
 *   POST /@lab/preset?engine=ID     PresetRequest → presets.json with the preset written (write mode in the page)
 *   GET  /@lab/loops                the WAV and AIFF files of packages/lab/loops/ (names; `lab:loops` when it changes)
 *   GET  /@lab/loop?name=NAME       one of them
 */

import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  type EngineManifest,
  type EngineStatus,
  isEngineStatus,
  type Preset,
  parseEngineStatus,
  readmeDescription,
  validateManifest,
  validatePresets,
} from "@zoon/core";
import {
  nextPresetIndex,
  PRESETS_PER_SLOT,
  presetName,
  presetsFileJson,
  writePreset,
} from "@zoon/core/play/presets.ts";
import type { Plugin, ViteDevServer } from "vite";
import {
  API,
  type BuildResult,
  type BuildTarget,
  buildKey,
  type EngineInfo,
  EVENTS,
  type PresetRequest,
  parseBuildKey,
} from "../src/model/engines.ts";
import { isLoopName, LOOPS_DIR, type LoopsEvent, sortLoops } from "../src/model/loops.ts";
import { bakeTables, type TableValues } from "../src/model/tables.ts";
import { bakePattern, bakeTweaks, manifestJson, type TweakValues } from "../src/model/tweaks.ts";

export const ROOT = resolve(import.meta.dirname, "../../..");
const CLI = join(ROOT, "packages/cli/src/cli.ts");
/** What a change in these folders affects: every engine (host model, SDK headers). */
const SHARED = [join(ROOT, "dev/sdk/include"), join(ROOT, "dev/sim/src"), join(ROOT, "dev/sim/wasm")];
const LOOPS = join(ROOT, LOOPS_DIR);

/** The loop files of packages/lab/loops/, in the picker's order (none when the folder is missing). */
export function listLoops(dir = LOOPS): string[] {
  if (!existsSync(dir)) return [];
  return sortLoops(
    readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => d.name),
  );
}

/** A loop file's path: only a plain loop name, only in the folder, only when it is there. */
export function loopPath(name: string, dir = LOOPS): string | null {
  if (!isLoopName(name)) return null;
  const path = resolve(dir, name);
  return dirname(path) === resolve(dir) && statSync(path, { throwIfNoEntry: false })?.isFile() ? path : null;
}

/** The status table of engines/README.md, by engine file name (as the app and `opz catalog` read it). */
function readStatuses(engines: string): Map<string, EngineStatus> {
  const file = join(engines, "README.md");
  if (!existsSync(file)) return new Map();
  try {
    return new Map(
      parseEngineStatus(readFileSync(file, "utf8")).flatMap((r) =>
        isEngineStatus(r.status) ? [[r.engine, r.status] as const] : [],
      ),
    );
  } catch {
    return new Map();
  }
}

function readEngine(id: string, dir: string, statuses: ReadonlyMap<string, EngineStatus>): EngineInfo | null {
  const plug = join(dir, "plug.json");
  if (!existsSync(plug)) return null;
  try {
    const manifest = JSON.parse(readFileSync(plug, "utf8")) as EngineManifest;
    const presetsPath = join(dir, typeof manifest.presets === "string" ? manifest.presets : "presets.json");
    const presets = existsSync(presetsPath) ? (JSON.parse(readFileSync(presetsPath, "utf8")) as Preset[]) : [];
    const readme = join(dir, "README.md");
    const status = statuses.get(manifest.name);
    const samples = readdirSync(dir).some(
      (f) => f.endsWith(".c") && /\bgetSample\b/.test(readFileSync(join(dir, f), "utf8")),
    );
    return {
      id,
      dir: relative(ROOT, dir),
      name: manifest.name,
      kind: manifest.kind,
      manifest,
      presets: Array.isArray(presets) ? presets : [],
      description: existsSync(readme) ? readmeDescription(readFileSync(readme, "utf8")) : undefined,
      ...(status ? { status } : {}),
      ...(samples ? { samples } : {}),
    };
  } catch {
    return null;
  }
}

/** Every active engine folder of engines/ with a plug.json (not SDK templates, tests, or inactive source). */
export function listEngines(root = ROOT): EngineInfo[] {
  const engines = join(root, "engines");
  const out: EngineInfo[] = [];
  if (existsSync(engines)) {
    // the folder's own types: no stat that a folder removed meanwhile (an e2e copy) could throw on; a link (a private
    // engine of internal/, opz internal) by where it points
    const folders = readdirSync(engines, { withFileTypes: true }).filter(
      (d) =>
        d.isDirectory() ||
        (d.isSymbolicLink() && statSync(join(engines, d.name), { throwIfNoEntry: false })?.isDirectory()),
    );
    const statuses = readStatuses(engines);
    for (const folder of folders.map((d) => d.name).sort()) {
      const dir = join(engines, folder);
      const e = readEngine(`engines/${folder}`, dir, statuses);
      if (e) out.push(e);
    }
  }
  return out;
}

function engineDir(id: string): string | null {
  const m = /^engines\/([a-z0-9_-]+)$/.exec(id);
  if (!m) return null;
  const dir = join(ROOT, "engines", m[1]!);
  return existsSync(join(dir, "plug.json")) ? dir : null;
}

const nameOf = (dir: string) => (JSON.parse(readFileSync(join(dir, "plug.json"), "utf8")) as EngineManifest).name;

export { buildKey, parseBuildKey };

/** A target's engine folders (null when one is gone). */
interface BuildDirs {
  dir: string;
  source: string | null;
  fx1: string | null;
  fx2: string | null;
}

function buildDirs(t: BuildTarget): BuildDirs | null {
  const dir = engineDir(t.engine);
  const linked = (id: string | null) => (id ? engineDir(id) : null);
  const d = { dir: dir ?? "", source: linked(t.source), fx1: linked(t.fx1), fx2: linked(t.fx2) };
  if (!dir || (t.source && !d.source) || (t.fx1 && !d.fx1) || (t.fx2 && !d.fx2)) return null;
  return d;
}

/** Where `opz wasm` writes a target's module (packages/cli/src/engine/wasm.ts wasmPath). */
function wasmFile(d: BuildDirs): string {
  const name = `${nameOf(d.dir)}${d.source ? `+${nameOf(d.source)}` : ""}${d.fx1 ? `+fx1-${nameOf(d.fx1)}` : ""}${
    d.fx2 ? `+fx2-${nameOf(d.fx2)}` : ""
  }`;
  return join(d.dir, "build", "wasm", `${name}.wasm`);
}

/** The builds a change rebuilds: `affected`'s engines, whether built alone or linked in (source, FX1, FX2). */
export function keysToRebuild(ids: readonly string[], keys: readonly string[]): string[] {
  return keys.filter((k) => {
    const t = parseBuildKey(k);
    return ids.includes(k) || [t.engine, t.source, t.fx1, t.fx2].some((id) => id !== null && ids.includes(id));
  });
}

/** A result's linked engines, as the page matches them (absent when none). */
function tagOf(t: BuildTarget): Pick<BuildResult, "source" | "fx1" | "fx2"> {
  return {
    ...(t.source ? { source: t.source } : {}),
    ...(t.fx1 ? { fx1: t.fx1 } : {}),
    ...(t.fx2 ? { fx2: t.fx2 } : {}),
  };
}

/** The engine ids a changed file affects, and whether the module must be rebuilt (vs only the list re-read). */
export function affected(file: string, active: readonly string[]): { ids: string[]; rebuild: boolean } {
  const abs = resolve(file);
  const isSource = /\.(c|h)$/.test(abs);
  if (SHARED.some((d) => abs.startsWith(d + sep))) return { ids: isSource ? [...active] : [], rebuild: isSource };
  const m = /^engines[/\\]([^/\\]+)[/\\](.+)$/.exec(relative(ROOT, abs));
  if (!m) return { ids: [], rebuild: false };
  const rest = m[2]!;
  if (/^(build|dist|tests|node_modules)[/\\]/.test(rest)) return { ids: [], rebuild: false };
  const id = `engines/${m[1]}`;
  if (isSource || rest === "plug.json") return { ids: [id], rebuild: true };
  if (rest === "presets.json" || rest === "README.md") return { ids: [id], rebuild: false };
  return { ids: [], rebuild: false };
}

/**
 * Write the current sound into an engine's presets.json: over the preset at `index` (its name kept unless a new one
 * is given), or as a new preset at the slot's next free index. Only inside the engine's folder; the result must pass
 * the presets validation; the file keeps the repository's formatting. Throws with a message for the page.
 */
export function savePreset(dir: string, req: PresetRequest): { presets: Preset[]; preset: Preset } {
  const manifest = JSON.parse(readFileSync(join(dir, "plug.json"), "utf8")) as EngineManifest;
  const path = resolve(
    dir,
    typeof manifest.presets === "string" && manifest.presets ? manifest.presets : "presets.json",
  );
  if (!path.startsWith(resolve(dir) + sep)) throw new Error("presets.json must be inside the engine's folder");
  const list = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Preset[]) : [];
  if (!Array.isArray(list)) throw new Error("presets.json is not an array");
  const slot = Number(req.slot);
  const index = req.index === null || req.index === undefined ? nextPresetIndex(list, slot) : Number(req.index);
  if (index === null) throw new Error(`slot ${slot} holds ${PRESETS_PER_SLOT} presets: the device keeps no more`);
  const existing = list.find((x) => x.slot === slot && x.index === index);
  const name = presetName(req.name ?? "") || existing?.name;
  if (!name) throw new Error("a new preset needs a name");
  const preset: Preset = { slot, index, name, default_octave: Number(req.default_octave), values: req.values };
  const presets = writePreset(list, preset);
  const v = validatePresets(presets, manifest.kind);
  if (v.errors.length) throw new Error(v.errors.join("\n"));
  writeFileSync(path, presetsFileJson(presets));
  return { presets, preset: presets.find((x) => x.slot === slot && x.index === index)! };
}

interface BuildState {
  version: number;
  last: BuildResult | null;
  running: Promise<BuildResult> | null;
  dirty: boolean;
}

/** `opz wasm <dir> [--source <synth>] [--fx1 <fx>] [--fx2 <fx>] --json` in a child process (the dev server stays
 * responsive). */
function runBuild(key: string, d: BuildDirs, version: number): Promise<BuildResult> {
  const t0 = Date.now();
  const target = parseBuildKey(key);
  const id = target.engine;
  const tag = tagOf(target);
  return new Promise((done) => {
    const args = [CLI, "wasm", d.dir, "--json"];
    if (d.source) args.push("--source", d.source);
    if (d.fx1) args.push("--fx1", d.fx1);
    if (d.fx2) args.push("--fx2", d.fx2);
    const child = spawn(process.execPath, args, { cwd: ROOT });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => done({ engine: id, ...tag, ok: false, version, log: e.message, ms: Date.now() - t0 }));
    child.on("close", (code) => {
      const ms = Date.now() - t0;
      if (code === 3) {
        const missing = stderr.replace(/^opz:\s*/, "").trim();
        done({ engine: id, ...tag, ok: false, version, log: missing, missing, ms });
        return;
      }
      let log = stderr.trim();
      try {
        log = (JSON.parse(stdout) as { log: string }).log || log;
      } catch {
        // not JSON: the CLI failed before building (bad plug.json): its message is on stderr
      }
      log = log.replaceAll(`${ROOT}${sep}`, "");
      done({ engine: id, ...tag, ok: code === 0, version: code === 0 ? version + 1 : version, log, ms });
    });
  });
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function send(res: ServerResponse, status: number, body: unknown, type = "application/json"): void {
  res.statusCode = status;
  res.setHeader("Content-Type", type);
  res.setHeader("Cache-Control", "no-store");
  res.end(type === "application/json" ? JSON.stringify(body) : (body as Buffer));
}

export function enginePlugin(): Plugin {
  const builds = new Map<string, BuildState>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let server: ViteDevServer | null = null;

  const state = (id: string): BuildState => {
    let s = builds.get(id);
    if (!s) builds.set(id, (s = { version: 0, last: null, running: null, dirty: true }));
    return s;
  };

  /** Build now, or once more after the running build when sources changed meanwhile. */
  const build = (key: string, dirs: BuildDirs): Promise<BuildResult> => {
    const s = state(key);
    if (s.running) {
      s.dirty = true;
      return s.running;
    }
    s.dirty = false;
    const target = parseBuildKey(key);
    server?.ws.send({
      type: "custom",
      event: EVENTS.build,
      data: { ...(s.last ?? {}), engine: target.engine, ...tagOf(target), building: true },
    });
    s.running = runBuild(key, dirs, s.version).then((r) => {
      s.version = r.version;
      s.last = r;
      s.running = null;
      server?.ws.send({ type: "custom", event: EVENTS.build, data: r });
      if (s.dirty) void build(key, dirs);
      return r;
    });
    return s.running;
  };

  const changed = (file: string) => {
    /* the status table: every engine's status (no build) */
    if (relative(ROOT, resolve(file)) === join("engines", "README.md")) {
      server?.ws.send({ type: "custom", event: EVENTS.engines, data: listEngines() });
      return;
    }
    const { ids, rebuild } = affected(file, [...builds.keys()]);
    if (!ids.length) return;
    server?.ws.send({ type: "custom", event: EVENTS.engines, data: listEngines() });
    if (!rebuild) return;
    for (const key of keysToRebuild(ids, [...builds.keys()])) {
      const dirs = buildDirs(parseBuildKey(key));
      if (!dirs) continue;
      clearTimeout(timers.get(key));
      timers.set(
        key,
        setTimeout(() => void build(key, dirs), 120),
      );
    }
  };

  /** A file of packages/lab/loops/ added, removed or changed: the page gets the list, and which file to load again. */
  const loopsChanged = (file: string, ev: "change" | "add" | "unlink") => {
    const abs = resolve(file);
    if (dirname(abs) !== LOOPS || !isLoopName(relative(LOOPS, abs))) return;
    const data: LoopsEvent = { names: listLoops() };
    if (ev === "change") data.changed = relative(LOOPS, abs);
    server?.ws.send({ type: "custom", event: EVENTS.loops, data });
  };

  /** A watcher event; never throws: an exception here would stop the dev server. */
  const onChange = (file: string, ev: "change" | "add" | "unlink") => {
    try {
      changed(file);
      loopsChanged(file, ev);
    } catch (e) {
      server?.config.logger.warn(`lab: ${(e as Error).message}`);
    }
  };

  return {
    name: "zoon-lab-engines",
    apply: "serve",
    configureServer(s) {
      server = s;
      s.watcher.add([join(ROOT, "engines"), LOOPS, ...SHARED]);
      for (const ev of ["change", "add", "unlink"] as const) s.watcher.on(ev, (file: string) => onChange(file, ev));

      s.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://lab");
        if (!url.pathname.startsWith("/@lab/")) return next();
        try {
          if (url.pathname === API.engines) return send(res, 200, listEngines());
          if (url.pathname === API.loops) return send(res, 200, listLoops());
          if (url.pathname === API.loop) {
            const path = loopPath(url.searchParams.get("name") ?? "");
            if (!path) return send(res, 404, { error: "no such loop" });
            return send(res, 200, readFileSync(path), "application/octet-stream");
          }
          const p = (name: string) => url.searchParams.get(name) || null;
          const target: BuildTarget = { engine: p("engine") ?? "", source: p("source"), fx1: p("fx1"), fx2: p("fx2") };
          const dirs = buildDirs(target);
          if (!dirs) {
            const gone = [target.engine, target.source, target.fx1, target.fx2].find(
              (x) => x !== null && !engineDir(x),
            );
            return send(res, 404, { error: `no engine ${gone ?? target.engine}` });
          }
          const dir = dirs.dir;
          const key = buildKey(target);

          if (url.pathname === API.build && req.method === "POST") {
            const st = state(key);
            const r = st.last && !st.dirty && !st.running ? st.last : await build(key, dirs);
            return send(res, 200, r);
          }
          if (url.pathname === API.wasm) {
            const file = wasmFile(dirs);
            if (!existsSync(file)) return send(res, 404, { error: "not built" });
            return send(res, 200, readFileSync(file), "application/wasm");
          }
          if (url.pathname === API.bake && req.method === "POST") {
            const { tweaks, tables, pattern } = JSON.parse(await readBody(req)) as {
              tweaks: TweakValues;
              tables?: TableValues;
              pattern?: number[];
            };
            const path = join(dir, "plug.json");
            const manifest = JSON.parse(readFileSync(path, "utf8")) as EngineManifest;
            const tuned = bakeTables(bakeTweaks(manifest, tweaks ?? {}), tables ?? {});
            const baked = Array.isArray(pattern) ? bakePattern(tuned, pattern) : tuned;
            const v = validateManifest(baked);
            if (v.errors.length) return send(res, 400, { error: v.errors.join("\n") });
            writeFileSync(path, manifestJson(baked));
            return send(res, 200, { ok: true, manifest: baked });
          }
          if (url.pathname === API.preset && req.method === "POST") {
            try {
              return send(res, 200, savePreset(dir, JSON.parse(await readBody(req)) as PresetRequest));
            } catch (e) {
              return send(res, 400, { error: (e as Error).message });
            }
          }
          return send(res, 404, { error: "unknown request" });
        } catch (e) {
          return send(res, 500, { error: (e as Error).message });
        }
      });
    },
  };
}

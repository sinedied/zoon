/**
 * The workbench's dev-server side: lists the engines (engines/* and the SDK templates), builds an engine's
 * WebAssembly module with the host model (`opz wasm`), watches its sources, the SDK headers and the host model, and
 * rebuilds on save. The page gets `bench:build` events and hot-swaps the module into its AudioWorklet.
 *
 *   GET  /@bench/engines              EngineInfo[]
 *   POST /@bench/build?engine=ID      build if needed → BuildResult
 *   GET  /@bench/wasm?engine=ID       the last good module
 *   POST /@bench/bake?engine=ID       { tweaks } → plug.json with them as defaults (an explicit button in the page)
 *   POST /@bench/preset?engine=ID     PresetRequest → presets.json with the preset written (write mode in the page)
 */

import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, relative, resolve, sep } from "node:path";
import { type EngineManifest, type Preset, validateManifest, validatePresets } from "@op-zoo/opz";
import type { Plugin, ViteDevServer } from "vite";
import { API, type BuildResult, type EngineInfo, EVENTS, type PresetRequest } from "../src/model/engines.ts";
import { nextPresetIndex, PRESETS_PER_SLOT, presetName, presetsFileJson, writePreset } from "../src/model/presets.ts";
import { bakeTweaks, manifestJson, type TweakValues } from "../src/model/tweaks.ts";

export const ROOT = resolve(import.meta.dirname, "../../..");
const CLI = join(ROOT, "dev/cli/src/cli.ts");
const KINDS = ["synth", "drum", "fx"] as const;
/** What a change in these folders affects: every engine (host model, SDK headers). */
const SHARED = [join(ROOT, "dev/sdk/include"), join(ROOT, "dev/sim/src"), join(ROOT, "dev/sim/wasm")];

function firstParagraph(markdown: string): string | undefined {
  const blocks = markdown
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter((b) => b && !/^(#|\||```|>|<!--)/.test(b));
  return blocks[0]?.replace(/\s+/g, " ");
}

function readEngine(id: string, dir: string, template: boolean): EngineInfo | null {
  const plug = join(dir, "plug.json");
  if (!existsSync(plug)) return null;
  try {
    const manifest = JSON.parse(readFileSync(plug, "utf8")) as EngineManifest;
    const presetsPath = join(dir, typeof manifest.presets === "string" ? manifest.presets : "presets.json");
    const presets = existsSync(presetsPath) ? (JSON.parse(readFileSync(presetsPath, "utf8")) as Preset[]) : [];
    const readme = join(dir, "README.md");
    return {
      id,
      dir: relative(ROOT, dir),
      name: manifest.name,
      kind: manifest.kind,
      template,
      manifest,
      presets: Array.isArray(presets) ? presets : [],
      description: existsSync(readme) ? firstParagraph(readFileSync(readme, "utf8")) : undefined,
    };
  } catch {
    return null;
  }
}

/** Every engine folder with a plug.json, then the three SDK templates. */
export function listEngines(root = ROOT): EngineInfo[] {
  const engines = join(root, "engines");
  const out: EngineInfo[] = [];
  if (existsSync(engines)) {
    for (const folder of readdirSync(engines).sort()) {
      const dir = join(engines, folder);
      if (!statSync(dir).isDirectory()) continue;
      const e = readEngine(`engines/${folder}`, dir, false);
      if (e) out.push(e);
    }
  }
  for (const kind of KINDS) {
    const e = readEngine(`templates/${kind}`, join(root, "dev/sdk/templates", kind), true);
    if (e) out.push(e);
  }
  return out;
}

function engineDir(id: string): string | null {
  const m = /^(engines|templates)\/([a-z0-9_-]+)$/.exec(id);
  if (!m) return null;
  const dir = m[1] === "engines" ? join(ROOT, "engines", m[2]!) : join(ROOT, "dev/sdk/templates", m[2]!);
  return existsSync(join(dir, "plug.json")) ? dir : null;
}

function wasmFile(dir: string): string {
  const manifest = JSON.parse(readFileSync(join(dir, "plug.json"), "utf8")) as EngineManifest;
  return join(dir, "build", "wasm", `${manifest.name}.wasm`);
}

/** The engine ids a changed file affects, and whether the module must be rebuilt (vs only the list re-read). */
export function affected(file: string, active: readonly string[]): { ids: string[]; rebuild: boolean } {
  const abs = resolve(file);
  const isSource = /\.(c|h)$/.test(abs);
  if (SHARED.some((d) => abs.startsWith(d + sep))) return { ids: isSource ? [...active] : [], rebuild: isSource };
  const m =
    /^engines[/\\]([^/\\]+)[/\\](.+)$/.exec(relative(ROOT, abs)) ??
    /^dev[/\\]sdk[/\\]templates[/\\]([^/\\]+)[/\\](.+)$/.exec(relative(ROOT, abs));
  if (!m) return { ids: [], rebuild: false };
  const rest = m[2]!;
  if (/^(build|dist|tests|node_modules)[/\\]/.test(rest)) return { ids: [], rebuild: false };
  const id = `${abs.startsWith(join(ROOT, "engines") + sep) ? "engines" : "templates"}/${m[1]}`;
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

/** `opz wasm <dir> --json` in a child process (the dev server stays responsive). */
function runBuild(id: string, dir: string, version: number): Promise<BuildResult> {
  const t0 = Date.now();
  return new Promise((done) => {
    const child = spawn(process.execPath, [CLI, "wasm", dir, "--json"], { cwd: ROOT });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => done({ engine: id, ok: false, version, log: e.message, ms: Date.now() - t0 }));
    child.on("close", (code) => {
      const ms = Date.now() - t0;
      if (code === 3) {
        const missing = stderr.replace(/^opz:\s*/, "").trim();
        done({ engine: id, ok: false, version, log: missing, missing, ms });
        return;
      }
      let log = stderr.trim();
      try {
        log = (JSON.parse(stdout) as { log: string }).log || log;
      } catch {
        // not JSON: the CLI failed before building (bad plug.json): its message is on stderr
      }
      log = log.replaceAll(`${ROOT}${sep}`, "");
      done({ engine: id, ok: code === 0, version: code === 0 ? version + 1 : version, log, ms });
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
  const build = (id: string, dir: string): Promise<BuildResult> => {
    const s = state(id);
    if (s.running) {
      s.dirty = true;
      return s.running;
    }
    s.dirty = false;
    server?.ws.send({ type: "custom", event: EVENTS.build, data: { ...(s.last ?? {}), engine: id, building: true } });
    s.running = runBuild(id, dir, s.version).then((r) => {
      s.version = r.version;
      s.last = r;
      s.running = null;
      server?.ws.send({ type: "custom", event: EVENTS.build, data: r });
      if (s.dirty) void build(id, dir);
      return r;
    });
    return s.running;
  };

  const onChange = (file: string) => {
    const { ids, rebuild } = affected(file, [...builds.keys()]);
    if (!ids.length) return;
    server?.ws.send({ type: "custom", event: EVENTS.engines, data: listEngines() });
    if (!rebuild) return;
    for (const id of ids) {
      const dir = engineDir(id);
      if (!dir || !builds.has(id)) continue;
      clearTimeout(timers.get(id));
      timers.set(
        id,
        setTimeout(() => void build(id, dir), 120),
      );
    }
  };

  return {
    name: "op-zoo-bench-engines",
    apply: "serve",
    configureServer(s) {
      server = s;
      s.watcher.add([join(ROOT, "engines"), join(ROOT, "dev/sdk/templates"), ...SHARED]);
      for (const ev of ["change", "add", "unlink"] as const) s.watcher.on(ev, onChange);

      s.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://bench");
        if (!url.pathname.startsWith("/@bench/")) return next();
        try {
          if (url.pathname === API.engines) return send(res, 200, listEngines());
          const id = url.searchParams.get("engine") ?? "";
          const dir = engineDir(id);
          if (!dir) return send(res, 404, { error: `no engine ${id}` });

          if (url.pathname === API.build && req.method === "POST") {
            const st = state(id);
            const r = st.last && !st.dirty && !st.running ? st.last : await build(id, dir);
            return send(res, 200, r);
          }
          if (url.pathname === API.wasm) {
            const file = wasmFile(dir);
            if (!existsSync(file)) return send(res, 404, { error: "not built" });
            return send(res, 200, readFileSync(file), "application/wasm");
          }
          if (url.pathname === API.bake && req.method === "POST") {
            if (id.startsWith("templates/")) return send(res, 400, { error: "the SDK templates are not written to" });
            const { tweaks } = JSON.parse(await readBody(req)) as { tweaks: TweakValues };
            const path = join(dir, "plug.json");
            const baked = bakeTweaks(JSON.parse(readFileSync(path, "utf8")) as EngineManifest, tweaks ?? {});
            const v = validateManifest(baked);
            if (v.errors.length) return send(res, 400, { error: v.errors.join("\n") });
            writeFileSync(path, manifestJson(baked));
            return send(res, 200, { ok: true, manifest: baked });
          }
          if (url.pathname === API.preset && req.method === "POST") {
            if (id.startsWith("templates/")) return send(res, 400, { error: "the SDK templates are not written to" });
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

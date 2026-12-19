import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { catalogPlugin, isCatalogSource, readCatalog } from "../scripts/catalog-plugin.ts";

const FIXTURE = join(import.meta.dirname, "fixtures/fx_fixture");
let root = "";

/** The fixture engine in `parent/folder`: its plug id, where its binary sits (dist/ or build/), the binary's mtime. */
function engine(parent: string, folder: string, plugId: number, where: "dist" | "build", corrupt = false, mtime = 0) {
  const dir = join(parent, folder);
  mkdirSync(join(dir, where), { recursive: true });
  const manifest = JSON.parse(readFileSync(join(FIXTURE, "plug.json"), "utf8"));
  manifest.plug.id = plugId;
  writeFileSync(join(dir, "plug.json"), JSON.stringify(manifest));
  cpSync(join(FIXTURE, "presets.json"), join(dir, "presets.json"));
  const bytes = readFileSync(join(FIXTURE, "fx_fixture.engine"));
  if (corrupt) bytes[20] ^= 0xff;
  const file = join(dir, where, "fx_fixture.engine");
  writeFileSync(file, bytes);
  if (mtime) utimesSync(file, mtime, mtime);
}

/** An engines/ folder with one engine: its plug id, and where its binary sits (dist/ or build/). */
function engines(plugId: number, where: "dist" | "build", corrupt = false): string {
  root = mkdtempSync(join(tmpdir(), "oz-catalog-"));
  engine(root, "fx_fixture", plugId, where, corrupt);
  return root;
}

/** engines/ (one dev build with `engineId`, or none) and dev/engines/test/ with two shared-probe builds. */
function withTestEngines(engineId = 0): { enginesDir: string; testEnginesDir: string } {
  root = mkdtempSync(join(tmpdir(), "oz-catalog-"));
  const enginesDir = join(root, "engines");
  const testEnginesDir = join(root, "dev", "engines", "test");
  mkdirSync(enginesDir);
  if (engineId) engine(enginesDir, "fx_fixture", engineId, "build");
  engine(testEnginesDir, "older_probe", 62901, "build", false, 1_000_000);
  engine(testEnginesDir, "newer_probe", 62901, "build", false, 2_000_000);
  return { enginesDir, testEnginesDir };
}

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** engines/ with zoon's fixture, and a community clone with one engine linked into engines/ as `name`. */
function withCommunity(name: string, corrupt = false): string {
  root = mkdtempSync(join(tmpdir(), "oz-catalog-"));
  const enginesDir = join(root, "engines");
  engine(enginesDir, "fx_fixture", 62000, "dist");
  engine(join(root, "community/engines"), name, 62500, "dist", corrupt);
  symlinkSync(join("..", "community/engines", name), join(enginesDir, name), "dir");
  const table = (rows: string) => `# x\n\n| Engine | Kind | Status | CPU |\n|---|---|---|---|\n${rows}\n`;
  writeFileSync(join(enginesDir, "README.md"), table("| `fx_fixture` | fx | released | 1 |"));
  writeFileSync(join(root, "community/engines/README.md"), table("| `fx_fixture` | fx | experimental | 2 |"));
  return enginesDir;
}

describe("engine catalog", () => {
  it("marks community engines and reads their rows from the community's table", () => {
    const entries = readCatalog(withCommunity("other"));
    expect(entries.map((e) => [e.manifest.plug.id, e.community, e.status])).toEqual([
      [62000, undefined, "released"],
      [62500, true, "experimental"],
    ]);
  });

  it("reloads for a community engine's files, watched in the community's engines folder", () => {
    const dirs = ["/z/engines", "/z/dev/engines/test", "/z/community/engines"];
    expect(isCatalogSource("/z/community/engines/alias/plug.json", dirs)).toBe(true);
    expect(isCatalogSource("/z/community/engines/alias/build/alias.engine", dirs)).toBe(true);
    expect(isCatalogSource("/z/community/engines/README.md", dirs)).toBe(true);
    expect(isCatalogSource("/z/community/engines/alias/alias.c", dirs)).toBe(false);
    expect(isCatalogSource("/z/community/start.md", dirs)).toBe(false);
  });

  it("leaves a broken community engine out with a warning, never failing the build", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const entries = readCatalog(withCommunity("other", true));
    expect(entries.map((e) => e.manifest.plug.id)).toEqual([62000]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/engines\/other \(a community engine\) left out/));
    warn.mockRestore();
  });

  it("embeds released engines from dist/", () => {
    const [entry] = readCatalog(engines(62000, "dist"));
    expect(entry.manifest.name).toBe("fx_fixture");
    expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("embeds a released engine under the plug id it was tested with", () => {
    const [entry] = readCatalog(engines(62907, "dist"));
    expect(entry.manifest.plug.id).toBe(62907);
  });

  it("embeds work in progress from build/ on the dev server only, every engine labelled with its version", () => {
    const dir = engines(62900, "build");
    expect(readCatalog(dir)).toEqual([]);
    const [entry] = readCatalog(dir, { includeBuilds: true });
    expect(entry.label).toBe("v1");
    expect(entry.manifest.summary).not.toContain(entry.label);
    const [released] = readCatalog(engines(62000, "dist"), { includeBuilds: true });
    expect(released.label).toBe("v1");
  });

  it("embeds the newest test-engine build per plug id on the dev server only", () => {
    const { enginesDir, testEnginesDir } = withTestEngines();
    expect(readCatalog(enginesDir, { testEnginesDir })).toEqual([]);
    const entries = readCatalog(enginesDir, { includeBuilds: true, testEnginesDir });
    expect(entries).toHaveLength(1);
    expect(entries[0].manifest.plug.id).toBe(62901);
    expect(entries[0].label).toBe("test engine newer_probe");
  });

  it("never lets a test engine shadow an engine with the same plug id", () => {
    const { enginesDir, testEnginesDir } = withTestEngines(62901);
    const entries = readCatalog(enginesDir, { includeBuilds: true, testEnginesDir });
    expect(entries).toHaveLength(1);
    expect(entries[0].label).toBe("v1");
  });

  it("embeds the icon and the status row, and leaves out an icon opz catalog would refuse", () => {
    const dir = engines(62000, "dist");
    const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24z"/></svg>';
    writeFileSync(join(dir, "fx_fixture", "icon.svg"), icon);
    writeFileSync(
      join(dir, "README.md"),
      "| Engine | Kind | Status | CPU |\n|---|---|---|---|\n| `fx_fixture` | fx | released | 90 |\n",
    );
    const [entry] = readCatalog(dir);
    expect(entry.icon).toBe(icon);
    expect(entry.status).toBe("released");
    expect(entry.label).toBeUndefined();
    writeFileSync(join(dir, "fx_fixture", "icon.svg"), icon.replace("<path", '<path onload="x()"'));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(readCatalog(dir)[0].icon).toBeUndefined();
    expect(warn.mock.calls.join()).toMatch(/icon.svg left out: no event handlers/);
    warn.mockRestore();
  });

  it("embeds the player's WebAssembly from dist/, an effect's with the source synth it links", () => {
    const dir = engines(62000, "dist");
    expect(readCatalog(dir)[0]!.wasm).toBeUndefined();
    writeFileSync(join(dir, "fx_fixture", "dist", "fx_fixture.wasm"), new Uint8Array([0, 97, 115, 109]));
    const [entry] = readCatalog(dir);
    expect(entry!.wasm).toBe("AGFzbQ==");
    expect(entry!.wasmSource).toBe("supasaw");
  });

  it("fails the build on a binary the OP-Z loader would refuse", () => {
    expect(() => readCatalog(engines(62000, "dist", true))).toThrow(/loader checks/);
  });

  it("reloads on the dev server when a build or the presets change, not only plug.json", () => {
    const { enginesDir, testEnginesDir } = withTestEngines(62000);
    const plugin = catalogPlugin(enginesDir, testEnginesDir);
    const hook = <T>(h: unknown) => (typeof h === "function" ? h : (h as { handler: T }).handler) as T;
    hook<(c: unknown) => void>(plugin.configResolved)({ command: "serve", mode: "development" });
    const id = hook<(id: string) => string>(plugin.resolveId)("virtual:zoon-catalog");
    const watched: string[] = [];
    hook<(this: unknown, id: string) => string>(plugin.load).call({ addWatchFile: (f: string) => watched.push(f) }, id);
    const engine = join(enginesDir, "fx_fixture");
    expect(watched).toEqual(
      expect.arrayContaining([
        join(engine, "plug.json"),
        join(engine, "presets.json"),
        join(engine, "build", "fx_fixture.engine"),
        join(testEnginesDir, "newer_probe", "build", "fx_fixture.engine"),
      ]),
    );
  });

  it("reloads on the dev server when an icon, a build or an engine appears, not on other files", () => {
    vi.useFakeTimers();
    const enginesDir = join(tmpdir(), "engines");
    const testEnginesDir = join(tmpdir(), "dev", "engines", "test");
    const plugin = catalogPlugin(enginesDir, testEnginesDir);
    const hook = <T>(h: unknown) => (typeof h === "function" ? h : (h as { handler: T }).handler) as T;
    hook<(c: unknown) => void>(plugin.configResolved)({ command: "serve", mode: "development" });
    const listeners: Record<string, (file: string) => void> = {};
    const sent: unknown[] = [];
    const invalidated: unknown[] = [];
    const mod = {};
    hook<(s: unknown) => void>(plugin.configureServer)({
      watcher: { add: () => {}, on: (ev: string, fn: (file: string) => void) => (listeners[ev] = fn) },
      environments: {
        client: {
          moduleGraph: { getModuleById: () => mod, invalidateModule: (m: unknown) => invalidated.push(m) },
          hot: { send: (p: unknown) => sent.push(p) },
        },
      },
    });
    const reloads = (event: string, ...path: string[]) => {
      sent.length = 0;
      listeners[event](join(...path));
      vi.runAllTimers();
      return sent.length;
    };
    expect(reloads("add", enginesDir, "stage", "icon.svg")).toBe(1);
    expect(reloads("add", enginesDir, "stage", "build", "stage.engine")).toBe(1);
    expect(reloads("unlink", testEnginesDir, "host_probe", "dist", "host_probe.engine")).toBe(1);
    expect(reloads("add", enginesDir, "stage", "dist", "stage.wasm")).toBe(1);
    // the player's dev builds never reload the page that asked for them
    expect(reloads("add", enginesDir, "stage", "build", "wasm", "stage+supasaw.wasm")).toBe(0);
    expect(reloads("add", enginesDir, "stage", "build", "sim", "renders", "a.wav")).toBe(0);
    expect(reloads("add", tmpdir(), "elsewhere", "icon.svg")).toBe(0);
    expect(invalidated).toEqual([mod, mod, mod, mod]);
    vi.useRealTimers();
  });

  it("reloads when a file of a symlinked engine changes, which Vite tracks by its real path", () => {
    vi.useFakeTimers();
    const enginesDir = join(tmpdir(), "engines");
    const plugin = catalogPlugin(enginesDir, join(tmpdir(), "dev", "engines", "test"));
    const hook = <T>(h: unknown) => (typeof h === "function" ? h : (h as { handler: T }).handler) as T;
    hook<(c: unknown) => void>(plugin.configResolved)({ command: "serve", mode: "development" });
    const listeners: Record<string, (file: string) => void> = {};
    const sent: unknown[] = [];
    const tracked = join(enginesDir, "stage", "plug.json");
    hook<(s: unknown) => void>(plugin.configureServer)({
      watcher: { add: () => {}, on: (ev: string, fn: (file: string) => void) => (listeners[ev] = fn) },
      environments: {
        client: {
          moduleGraph: {
            getModuleById: () => ({}),
            invalidateModule: () => {},
            getModulesByFile: (f: string) => (f === tracked ? new Set([{}]) : undefined),
          },
          hot: { send: (p: unknown) => sent.push(p) },
        },
      },
    });
    const reloads = (...path: string[]) => {
      sent.length = 0;
      listeners.change(join(...path));
      vi.runAllTimers();
      return sent.length;
    };
    expect(reloads(enginesDir, "nori", "build", "nori.engine")).toBe(1);
    expect(reloads(enginesDir, "nori", "plug.json")).toBe(1);
    // Vite reloads the files it tracks itself, and other files never reload
    expect(reloads(enginesDir, "stage", "plug.json")).toBe(0);
    expect(reloads(enginesDir, "nori", "nori.c")).toBe(0);
    vi.useRealTimers();
  });
});

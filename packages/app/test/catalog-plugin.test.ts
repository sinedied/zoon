import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { catalogPlugin, readCatalog } from "../scripts/catalog-plugin.ts";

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

describe("engine catalog", () => {
  it("embeds released engines from dist/", () => {
    const [entry] = readCatalog(engines(62000, "dist"));
    expect(entry.manifest.name).toBe("fx_fixture");
    expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("embeds a released engine under the plug id it was tested with", () => {
    const [entry] = readCatalog(engines(62907, "dist"));
    expect(entry.manifest.plug.id).toBe(62907);
  });

  it("embeds work in progress from build/ on the dev server only", () => {
    const dir = engines(62900, "build");
    expect(readCatalog(dir)).toEqual([]);
    const [entry] = readCatalog(dir, { includeBuilds: true });
    expect(entry.label).toBe("dev build");
    expect(entry.manifest.summary).not.toMatch(/dev build/);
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
    expect(entries[0].label).toBe("dev build");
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

  it("plays the lab's newer build of an engine on the dev server only", () => {
    const dir = engines(62000, "dist");
    const dist = join(dir, "fx_fixture", "dist", "fx_fixture.wasm");
    const lab = join(dir, "fx_fixture", "build", "wasm", "fx_fixture+supasaw.wasm");
    writeFileSync(dist, new Uint8Array([1]));
    mkdirSync(join(dir, "fx_fixture", "build", "wasm"), { recursive: true });
    writeFileSync(lab, new Uint8Array([2]));
    utimesSync(dist, 1_000_000, 1_000_000);
    expect(readCatalog(dir)[0]!.wasm).toBe("AQ==");
    expect(readCatalog(dir, { includeBuilds: true })[0]!.wasm).toBe("Ag==");
    utimesSync(lab, 500_000, 500_000);
    expect(readCatalog(dir, { includeBuilds: true })[0]!.wasm).toBe("AQ==");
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
    expect(reloads("add", enginesDir, "stage", "build", "wasm", "stage+supasaw.wasm")).toBe(1);
    expect(reloads("add", enginesDir, "stage", "build", "wasm", "stage+supasaw+fx1-space.wasm")).toBe(0);
    expect(reloads("add", enginesDir, "stage", "build", "sim", "renders", "a.wav")).toBe(0);
    expect(reloads("add", tmpdir(), "elsewhere", "icon.svg")).toBe(0);
    expect(invalidated).toEqual([mod, mod, mod, mod, mod]);
    vi.useRealTimers();
  });
});

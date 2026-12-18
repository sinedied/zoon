/**
 * Every zoon engine's names as the virtual module `virtual:zoon-engines`: each folder with a plug.json under
 * engines/ (the private ones linked from internal/ and the community's from community/ too), dev/engines/test/ and
 * dev/engines/inactive/, built or not, with its presets, icon and status row (a community engine's from
 * community/engines/README.md). The screen names what an OP-Z plays from them. Dev server only: a change
 * to one of these files reloads the page.
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { type EngineManifest, type EngineStatus, isEngineStatus, type Preset, parseEngineStatus } from "@zoon/core";
import type { Plugin } from "vite";

const VIRTUAL_ID = "virtual:zoon-engines";
const RESOLVED_ID = `\0${VIRTUAL_ID}`;

export interface ScreenEngine {
  manifest: EngineManifest;
  presets: Preset[];
  icon?: string;
  status?: EngineStatus;
  /** Where it lives: "engines", "test", "inactive". */
  group: "engines" | "test" | "inactive";
}

function folders(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => {
      try {
        return statSync(join(dir, d)).isDirectory() && existsSync(join(dir, d, "plug.json"));
      } catch {
        return false;
      }
    })
    .sort();
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function statusRows(file: string) {
  return existsSync(file) ? parseEngineStatus(readFileSync(file, "utf8")) : [];
}

export function readEngines(root: string): ScreenEngine[] {
  const rows = statusRows(join(root, "engines/README.md"));
  const communityRows = statusRows(join(root, "community/engines/README.md"));
  const community = existsSync(join(root, "community")) ? realpathSync(join(root, "community")) + sep : null;
  const groups = [
    ["engines", join(root, "engines")],
    ["test", join(root, "dev/engines/test")],
    ["inactive", join(root, "dev/engines/inactive")],
  ] as const;
  const out: ScreenEngine[] = [];
  for (const [group, dir] of groups) {
    for (const folder of folders(dir)) {
      const at = join(dir, folder);
      const manifest = readJson<EngineManifest>(join(at, "plug.json"));
      if (!manifest?.plug || !manifest.name) continue;
      const presets = readJson<Preset[]>(join(at, manifest.presets ?? "presets.json")) ?? [];
      const icon = existsSync(join(at, "icon.svg")) ? readFileSync(join(at, "icon.svg"), "utf8") : undefined;
      const own = community && realpathSync(at).startsWith(community) ? communityRows : rows;
      const status = own.find((r) => r.engine === manifest.name)?.status;
      const entry: ScreenEngine = { manifest, presets: Array.isArray(presets) ? presets : [], group };
      if (icon) entry.icon = icon;
      if (status && isEngineStatus(status)) entry.status = status;
      out.push(entry);
    }
  }
  return out;
}

const SOURCE = /^[^/]+\/([^/]+\.json|icon\.svg)$|^README\.md$/;

export function enginesPlugin(root = resolve(import.meta.dirname, "../../..")): Plugin {
  const dirs = ["engines", "dev/engines/test", "dev/engines/inactive"].map((d) => join(root, d));
  return {
    name: "zoon-screen-engines",
    configureServer(server) {
      server.watcher.add(dirs);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const reload = (file: string) => {
        const hit = dirs.some((dir) => {
          const rel = relative(dir, file).split(sep).join("/");
          return !rel.startsWith("..") && SOURCE.test(rel);
        });
        if (!hit) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          const client = server.environments.client;
          const mod = client.moduleGraph.getModuleById(RESOLVED_ID);
          if (!mod) return;
          client.moduleGraph.invalidateModule(mod);
          client.hot.send({ type: "full-reload" });
        }, 100);
      };
      for (const event of ["add", "unlink", "change"] as const) server.watcher.on(event, reload);
    },
    resolveId(id) {
      return id === VIRTUAL_ID ? RESOLVED_ID : undefined;
    },
    load(id) {
      if (id !== RESOLVED_ID) return undefined;
      return `export default ${JSON.stringify(readEngines(root))};`;
    },
  };
}

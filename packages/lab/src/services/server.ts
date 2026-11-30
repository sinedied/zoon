/**
 * The lab dev server's API (scripts/engine-plugin.ts): engines, builds, modules, baking tweaks and tables,
 * presets, the loop files of packages/lab/loops/.
 */

import type { EngineManifest, Preset } from "@zoon/core";
import {
  API,
  type BuildResult,
  type BuildTarget,
  buildQuery,
  buildTarget,
  type EngineInfo,
  EVENTS,
  type PresetRequest,
} from "../model/engines.ts";
import type { LoopsEvent } from "../model/loops.ts";
import type { TableValues } from "../model/tables.ts";
import type { TweakValues } from "../model/tweaks.ts";

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body;
}

const q = (engine: string) => buildQuery(buildTarget(engine));

export const server = {
  engines: async (): Promise<EngineInfo[]> => json(await fetch(API.engines)),
  /** Build what `target` links (the engine, a source synth, zoon effects on FX1/FX2) if needed. */
  build: async (target: BuildTarget): Promise<BuildResult> =>
    json(await fetch(API.build + buildQuery(target), { method: "POST" })),
  async wasm(target: BuildTarget, version: number): Promise<ArrayBuffer> {
    const res = await fetch(`${API.wasm}${buildQuery(target)}&v=${version}`);
    if (!res.ok) throw new Error(`the module is not available (${res.status})`);
    return res.arrayBuffer();
  },
  /** Writes the tweaks, the tables and the tape's grid (when given) into plug.json as its defaults. */
  bake: async (
    engine: string,
    tweaks: TweakValues,
    tables: TableValues = {},
    pattern?: readonly number[],
  ): Promise<{ ok: boolean; manifest: EngineManifest }> =>
    json(
      await fetch(API.bake + q(engine), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tweaks, tables, pattern }),
      }),
    ),
  loops: async (): Promise<string[]> => json(await fetch(API.loops)),
  async loop(name: string): Promise<ArrayBuffer> {
    const res = await fetch(`${API.loop}?name=${encodeURIComponent(name)}`);
    if (!res.ok) throw new Error(`not in packages/lab/loops (${res.status})`);
    return res.arrayBuffer();
  },
  preset: async (engine: string, req: PresetRequest): Promise<{ presets: Preset[]; preset: Preset }> =>
    json(
      await fetch(API.preset + q(engine), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(req),
      }),
    ),
};

/** Dev-server pushes: rebuilt modules, changed engine lists, the loops folder changed. */
export function onServerEvents(handlers: {
  build(r: BuildResult): void;
  engines(list: EngineInfo[]): void;
  loops(e: LoopsEvent): void;
}): void {
  if (!import.meta.hot) return;
  import.meta.hot.on(EVENTS.build, (r: BuildResult) => handlers.build(r));
  import.meta.hot.on(EVENTS.engines, (list: EngineInfo[]) => handlers.engines(list));
  import.meta.hot.on(EVENTS.loops, (e: LoopsEvent) => handlers.loops(e));
}

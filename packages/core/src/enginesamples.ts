/**
 * Engine samples: a zoon engine played with a sample the user picked. Each sample is a plug of its own (an id in
 * SAMPLE_PLUG_IDS) on the engine's file, naming an OP-Z pack in `samples`: the OS hands that pack to the engine
 * (`init`'s second argument is its id, crc32 of the path, and `getSample` serves its slices). The pack goes one folder
 * deep (`samplepacks/<file>.aif`: the file service can't write into `samplepacks/user/`), the plug in
 * `settings/patch.json`'s top-level `plugs[]` (no version check), as TE's app adds its downloadable packs. Removing the
 * plug deletes its pack.
 */

import { type EngineBundle, isSamplePlugId, SAMPLE_PLUG_IDS } from "./engine/index.ts";
import { NOTHING_CHANGED, OpzRefusedError } from "./errors.ts";
import { bundleProblems, devicePresets, enginePath, type PatchOptions } from "./formats/patch.ts";
import { deviceJson } from "./json.ts";
import { decodeAiff, OPZ_SAMPLE_RATE } from "./samples/aiff.ts";
import { DRUM_MAX_FRAMES } from "./samples/op1.ts";

export interface EngineSample {
  /** In SAMPLE_PLUG_IDS. */
  plugId: number;
  /** What TE's app calls the plug. */
  name: string;
  /** `samplepacks/<file>.aif` (engineSamplePath). */
  path: string;
  /** The pack: an OP-Z pack (mono, 16-bit, 44.1 kHz, `op-1` metadata of type sampler or drum). */
  data: Uint8Array;
}

/** A sample plug's version: the top-level import overwrites a plug whatever its version. */
export const ENGINE_SAMPLE_VERSION = 1;

const PATH_RE = /^samplepacks\/[^/\\]+\.aif$/i;

/** Where a sample's pack goes on the OP-Z. */
export function engineSamplePath(file: string): string {
  return `samplepacks/${file}`;
}

/** Why `data` isn't an OP-Z pack an engine can be given (empty: fine). */
export function samplePackProblems(data: Uint8Array): string[] {
  let file: ReturnType<typeof decodeAiff>;
  try {
    file = decodeAiff(data);
  } catch (e) {
    return [`not an AIFF file the OP-Z reads (${(e as Error).message})`];
  }
  const out: string[] = [];
  if (file.channels.length !== 1) out.push(`${file.channels.length} channels, the OP-Z plays mono packs`);
  if (file.bits !== 16) out.push(`${file.bits}-bit, the OP-Z plays 16-bit packs`);
  if (file.sampleRate !== OPZ_SAMPLE_RATE)
    out.push(`${file.sampleRate} Hz, the OP-Z plays ${OPZ_SAMPLE_RATE} Hz packs`);
  const frames = file.channels[0]?.length ?? 0;
  if (frames === 0) out.push("no sound in it");
  if (frames > DRUM_MAX_FRAMES) out.push(`${frames} frames, a pack holds ${DRUM_MAX_FRAMES} at most`);
  let type: unknown;
  try {
    type = file.op1 === null ? null : JSON.parse(file.op1)?.type;
  } catch {
    type = undefined;
  }
  if (type !== "sampler" && type !== "drum") out.push("no OP-Z pack metadata (op-1, sampler or drum)");
  return out;
}

/** Why these samples can't be given to `bundle`'s engine (empty: fine). The device's state is checked by `Opz`. */
export function engineSamplesProblems(bundle: EngineBundle, samples: readonly EngineSample[]): string[] {
  const out = bundleProblems(bundle);
  const ids = new Set<number>();
  const paths = new Set<string>();
  for (const s of samples) {
    const label = `sample plug ${s.plugId}`;
    if (!Number.isInteger(s.plugId) || !isSamplePlugId(s.plugId)) {
      out.push(`plug id ${s.plugId} is not a sample plug's (${SAMPLE_PLUG_IDS.first}–${SAMPLE_PLUG_IDS.last})`);
    }
    if (ids.has(s.plugId)) out.push(`plug id ${s.plugId} is listed twice`);
    ids.add(s.plugId);
    if (typeof s.name !== "string" || !s.name) out.push(`${label} has no name`);
    if (typeof s.path !== "string" || !PATH_RE.test(s.path)) {
      out.push(`${label}: "${s.path}" is not samplepacks/<file>.aif`);
    } else if (paths.has(s.path.toLowerCase())) out.push(`${s.path} is listed twice`);
    if (typeof s.path === "string") paths.add(s.path.toLowerCase());
    out.push(...samplePackProblems(s.data).map((p) => `${label}: ${p}`));
  }
  return out;
}

/** settings/patch.json adding `samples` as plugs of `bundle`'s engine (top-level `plugs[]`, no engine, no slot). */
export function buildEngineSamplesPatch(
  bundle: EngineBundle,
  samples: readonly Omit<EngineSample, "data">[],
  options: PatchOptions = {},
): Uint8Array {
  const problems = bundleProblems(bundle);
  if (problems.length) {
    throw new OpzRefusedError(`Can't add the samples: ${problems.join("; ")}. ${NOTHING_CHANGED}`);
  }
  const m = bundle.manifest;
  const presets = devicePresets(bundle.presets);
  const doc: Record<string, unknown> = {
    plugs: samples.map((s) => ({
      id: s.plugId,
      version: ENGINE_SAMPLE_VERSION,
      name: s.name,
      engine: enginePath(m.name),
      samples: s.path,
      trackmask: m.plug.trackmask,
      flags: m.plug.flags,
      parameter_names: [...m.plug.parameter_names],
      presets,
    })),
  };
  if (options.nonce !== undefined) doc.nonce = options.nonce;
  return deviceJson(doc);
}

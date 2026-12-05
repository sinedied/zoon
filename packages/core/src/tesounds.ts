/**
 * teenage engineering's plugs as the owner knows them: the names and type lines of TE's OP-Z guide (§ 24 reference)
 * for the engine files on the device, the tracks each one may sit on, and the drum track each of TE's kits is made
 * for. Names only: no TE material.
 */

/** What a TE engine plays: an instrument, an effect, or the tape or master plug. */
export type TeSoundKind = "synth" | "drum" | "fx" | "tape" | "master";

export interface TeSound {
  /** The engine file's name: `engines/<engine>.engine`. */
  engine: string;
  /** Its name in TE's guide. */
  name: string;
  kind: TeSoundKind;
  /** Tracks it may sit on (bit n = track n). */
  tracks: number;
  /** TE's type line. */
  type: string;
  /** Why it is kept off a track of its kind (the one exception: delay on fx 2). */
  limit?: string;
}

const SYNTHS = 0x0f0;
const DRUMS = 0x00f;
/** fx 1, fx 2 and tape slots 2–10 (every pool holds these effects). */
const EFFECTS = 0x700;

/**
 * TE's engines (OS 1.2.45). Paired with the guide's names by their knobs and the docs (dev/docs/host.md: `reverb` reads
 * amount/cutoff as rymd does, `fdnreverb` takes its pre-delay from the keys as the guide's reverb); `chord` = shade and
 * `fm003b` = uranus are inferred (the two names left). The drum and synth sample players play packs, named by their
 * file instead.
 */
export const TE_SOUNDS: readonly TeSound[] = [
  { engine: "analoga", name: "analog", kind: "synth", tracks: SYNTHS, type: "saw, sub, noise with filter envelope" },
  { engine: "ministringshort", name: "bow", kind: "synth", tracks: SYNTHS, type: "string synthesis" },
  { engine: "cluster", name: "cluster", kind: "synth", tracks: SYNTHS, type: "clustered oscillators" },
  { engine: "digital", name: "digital", kind: "synth", tracks: SYNTHS, type: "digital raw engine" },
  { engine: "electric", name: "electric", kind: "synth", tracks: SYNTHS, type: "complex and transforming" },
  { engine: "ep", name: "ep", kind: "synth", tracks: SYNTHS, type: "8 different fm piano algorithms" },
  { engine: "organ", name: "organ", kind: "synth", tracks: SYNTHS, type: "8 different fm organ algorithms" },
  { engine: "saw013a", name: "saw", kind: "synth", tracks: SYNTHS, type: "filtered waves" },
  { engine: "synthsampler", name: "sample", kind: "synth", tracks: SYNTHS, type: "PCM sample player" },
  { engine: "chord", name: "shade", kind: "synth", tracks: SYNTHS, type: "smooth piano" },
  { engine: "fm003b", name: "uranus", kind: "synth", tracks: SYNTHS, type: "clean bass" },
  { engine: "volt", name: "volt", kind: "synth", tracks: SYNTHS, type: "multi oscillator electric synthesis" },
  { engine: "sampleplayergain", name: "drum kit", kind: "drum", tracks: DRUMS, type: "drum sample player" },
  {
    engine: "delay",
    name: "delay",
    kind: "fx",
    tracks: 0x500,
    type: "basic digital delay",
    limit: "its 2 MB buffer only fits fx 1 and tape",
  },
  { engine: "reverb", name: "rymd", kind: "fx", tracks: EFFECTS, type: "digital reverb" },
  { engine: "fdnreverb", name: "reverb", kind: "fx", tracks: EFFECTS, type: "clean reverb with light modulation" },
  { engine: "dist", name: "dist", kind: "fx", tracks: EFFECTS, type: "overdrive distortion" },
  { engine: "crush", name: "crush", kind: "fx", tracks: EFFECTS, type: "vector semilinear crusher" },
  { engine: "chorus2", name: "chorus-80", kind: "fx", tracks: EFFECTS, type: "oldschool chorus" },
  { engine: "tapetwo", name: "tape", kind: "tape", tracks: 0x400, type: "tape loops" },
  { engine: "chorus", name: "chorus", kind: "master", tracks: 0x800, type: "master chorus" },
];

/**
 * TE's factory packs that TE's app doesn't offer, so zoon doesn't either: `UserSampler` (plug 144), the kit the OS
 * loads when the drum sampler starts a recording [code `0x8012a040`; its role inferred], and `CuckooC_open` (plug 139).
 */
export const HIDDEN_TE_PACKS: readonly string[] = ["samplepacks/UserSampler.aif", "samplepacks/CuckooC_open.aif"];

/** Whether a plug's pack is one of TE's that only the OS uses (`HIDDEN_TE_PACKS`). */
export function isHiddenTePack(samples: string): boolean {
  return HIDDEN_TE_PACKS.includes(samples);
}

/**
 * The drum track a TE kit is made for, as the factory unit lays them out and TE's app offers them: `TeKicks` on kick,
 * `redSnares` on snare, `CuckooPerc` and `zVinyl` on perc, `SebaFX` and `GrantFX` on sample. Null: any drum track.
 */
export function kitTrack(samples: string): number | null {
  const name = samples.slice(samples.lastIndexOf("/") + 1).replace(/\.aif$/i, "");
  if (/kicks?$/i.test(name)) return 0;
  if (/snares?$/i.test(name)) return 1;
  if (/percs?$/i.test(name) || name === "zVinyl") return 2;
  if (/fx$/i.test(name)) return 3;
  return null;
}

/** The TE sound of an engine file (`engines/saw013a.engine` or `saw013a`), if it is one. */
export function teSound(engine: string): TeSound | undefined {
  const stem = engine.slice(engine.lastIndexOf("/") + 1).replace(/\.engine$/, "");
  return TE_SOUNDS.find((s) => s.engine === stem);
}

/**
 * The guide's name for a TE engine name older backups stored (`saw013a` → `saw`); other names unchanged, and so is a
 * name that already is a guide name (`reverb` names both the `fdnreverb` engine and the `reverb` file).
 */
export function teDisplayName(name: string): string {
  const sound = teSound(name);
  if (!sound || sound.kind === "drum" || TE_SOUNDS.some((s) => s.name === name)) return name;
  return sound.name;
}

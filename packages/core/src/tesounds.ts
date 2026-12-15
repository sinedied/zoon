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
  /**
   * P1 and P2's names: TE's guide § 24 for the synths, TE's app (its bundled plug metadata) for the drum kits, the
   * names zoon's host model gives the effects (play/params.ts FX_MODELS), and what TE's app shows on the tape and
   * master tracks.
   */
  labels: readonly [string, string];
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
  {
    engine: "analoga",
    name: "analog",
    kind: "synth",
    tracks: SYNTHS,
    type: "saw, sub, noise with filter envelope",
    labels: ["oscillator mix", "envelope amount"],
  },
  {
    engine: "ministringshort",
    name: "bow",
    kind: "synth",
    tracks: SYNTHS,
    type: "string synthesis",
    labels: ["tension", "chorus"],
  },
  {
    engine: "cluster",
    name: "cluster",
    kind: "synth",
    tracks: SYNTHS,
    type: "clustered oscillators",
    labels: ["tone", "gravity"],
  },
  {
    engine: "digital",
    name: "digital",
    kind: "synth",
    tracks: SYNTHS,
    type: "digital raw engine",
    labels: ["octave", "feedback"],
  },
  {
    engine: "electric",
    name: "electric",
    kind: "synth",
    tracks: SYNTHS,
    type: "complex and transforming",
    labels: ["cross mod", "x mod"],
  },
  {
    engine: "ep",
    name: "ep",
    kind: "synth",
    tracks: SYNTHS,
    type: "8 different fm piano algorithms",
    labels: ["algorithm", "tone"],
  },
  {
    engine: "organ",
    name: "organ",
    kind: "synth",
    tracks: SYNTHS,
    type: "8 different fm organ algorithms",
    labels: ["oscillator algorithm", "algorithm tweak"],
  },
  {
    engine: "saw013a",
    name: "saw",
    kind: "synth",
    tracks: SYNTHS,
    type: "filtered waves",
    labels: ["envelope", "tone"],
  },
  {
    engine: "synthsampler",
    name: "sample",
    kind: "synth",
    tracks: SYNTHS,
    type: "PCM sample player",
    labels: ["crush", "param 2"],
  },
  { engine: "chord", name: "shade", kind: "synth", tracks: SYNTHS, type: "smooth piano", labels: ["detune", "drive"] },
  { engine: "fm003b", name: "uranus", kind: "synth", tracks: SYNTHS, type: "clean bass", labels: ["tone", "feedback"] },
  {
    engine: "volt",
    name: "volt",
    kind: "synth",
    tracks: SYNTHS,
    type: "multi oscillator electric synthesis",
    labels: ["oscillator variation", "oscillator modulation"],
  },
  {
    engine: "sampleplayergain",
    name: "drum kit",
    kind: "drum",
    tracks: DRUMS,
    type: "drum sample player",
    labels: ["pitch", "accent"],
  },
  {
    engine: "delay",
    name: "delay",
    kind: "fx",
    tracks: 0x500,
    type: "basic digital delay",
    labels: ["feedback", "tone"],
    limit: "its 2 MB buffer only fits fx 1 and tape",
  },
  { engine: "reverb", name: "rymd", kind: "fx", tracks: EFFECTS, type: "digital reverb", labels: ["decay", "tone"] },
  {
    engine: "fdnreverb",
    name: "reverb",
    kind: "fx",
    tracks: EFFECTS,
    type: "clean reverb with light modulation",
    labels: ["decay", "tone"],
  },
  {
    engine: "dist",
    name: "dist",
    kind: "fx",
    tracks: EFFECTS,
    type: "overdrive distortion",
    labels: ["amount", "cutoff"],
  },
  {
    engine: "crush",
    name: "crush",
    kind: "fx",
    tracks: EFFECTS,
    type: "vector semilinear crusher",
    labels: ["amount", "cutoff"],
  },
  {
    engine: "chorus2",
    name: "chorus-80",
    kind: "fx",
    tracks: EFFECTS,
    type: "oldschool chorus",
    labels: ["speed", "depth"],
  },
  { engine: "tapetwo", name: "tape", kind: "tape", tracks: 0x400, type: "tape loops", labels: ["speed", "fine"] },
  {
    engine: "chorus",
    name: "chorus",
    kind: "master",
    tracks: 0x800,
    type: "master chorus",
    labels: ["chorus", "drive"],
  },
];

/** A TE pack as TE's app names it: its plug's name in TE's plug list, and the tracks it allows (bit n = track n). */
export interface TePack {
  name: string;
  tracks: number;
}

const KICK = 0x1;
const SNARE = 0x2;
const PERC = 0x4;
const SAMPLE = 0x8;

/** Four kits of one maker, kick to fx: their file stems and TE's names. */
function kits(files: readonly string[], names: readonly string[]): [string, TePack][] {
  return files.map((file, i) => [file, { name: names[i]!, tracks: [KICK, SNARE, PERC, SAMPLE][i]! }]);
}

/**
 * TE's packs by file stem (`samplepacks/<stem>.aif`), named and placed as in TE's plug list, which TE's OP-Z app
 * downloads and shows (`teenage.engineering/_api/id/products/…/dlcs`, 2026-12-05). Names only: no TE material.
 */
const TE_PACKS = new Map<string, TePack>([
  ...kits(["TeKicks", "TeSnares", "TePercs", "TeFX"], ["te-kicks", "te-snares", "te-perc", "te-fx"]),
  ...kits(["AlainKicks", "AlainSnares", "AlainPerc", "AlainFX"], ["z-kicks", "z-snares", "z-perc", "z-fx"]),
  ...kits(
    ["CuckooKicks", "CuckooSnares", "CuckooPerc", "CuckooFX"],
    ["cuckoo kicks", "cuckoo snares", "cuckoo perc", "cuckoo fx"],
  ),
  ...kits(["SebaKicks", "SebaSnares", "SebaPerc", "SebaFX"], ["seba kicks", "seba snares", "seba perc", "seba fx"]),
  ...kits(
    ["redmountKicks", "redmountSnares", "redmountPerc", "redmountFX"],
    ["rdmt kicks", "rdmt snares", "rdmt perc", "rdmt fx"],
  ),
  ["zVinyl", { name: "vinyl", tracks: PERC | SAMPLE }],
  ["GrantFX", { name: "nedavine fx", tracks: SAMPLE }],
  ["CuckooC_keypawn", { name: "cuckoo pawn", tracks: SYNTHS }],
]);

/** A pack's file stem: `samplepacks/TeKicks.aif` or `TeKicks.aif` → `TeKicks`; null for any other folder. */
function packStem(samples: string): string | null {
  const m = /^(?:samplepacks\/)?([^/]+)\.aif$/i.exec(samples);
  return m ? m[1]! : null;
}

/** TE's name and tracks for one of its packs (a plug's `samples`, or the pack's file name on the disk). */
export function tePack(samples: string): TePack | undefined {
  const stem = packStem(samples);
  return stem === null ? undefined : TE_PACKS.get(stem);
}

/**
 * TE's factory packs that TE's app doesn't offer, so zoon doesn't either: `UserSampler` (plug 144), the kit the OS
 * loads when the drum sampler starts a recording [code `0x8012a040`; its role inferred]; `CuckooC_open` (139); and the
 * `red` kits (125–128), factory content in no factory slot that TE's app replaced with redmount's vol. 1 [inferred:
 * other samples].
 */
export const HIDDEN_TE_PACKS: readonly string[] = [
  "samplepacks/UserSampler.aif",
  "samplepacks/CuckooC_open.aif",
  "samplepacks/redKicks.aif",
  "samplepacks/redSnares.aif",
  "samplepacks/redPerc.aif",
  "samplepacks/redFX.aif",
];

/** Whether a plug's pack is one of TE's that TE's app doesn't offer (`HIDDEN_TE_PACKS`). */
export function isHiddenTePack(samples: string): boolean {
  return HIDDEN_TE_PACKS.includes(samples);
}

/**
 * The drum tracks a TE kit is made for (bit n = track n), as TE's plug list has them: `TeKicks` on kick, `zVinyl` on
 * perc and sample, `GrantFX` on sample. A kit it doesn't list goes by its name (`…Kicks` on kick, `…Snares` on
 * snare, `…Perc(s)` on perc, `…FX` on sample). Null: any drum track.
 */
export function kitTracks(samples: string): number | null {
  const pack = tePack(samples);
  if (pack) return pack.tracks;
  const name = packStem(samples) ?? "";
  if (/kicks?$/i.test(name)) return KICK;
  if (/snares?$/i.test(name)) return SNARE;
  if (/percs?$/i.test(name)) return PERC;
  if (/fx$/i.test(name)) return SAMPLE;
  return null;
}

/** The TE sound of an engine file (`engines/saw013a.engine` or `saw013a`), if it is one. */
export function teSound(engine: string): TeSound | undefined {
  const stem = engine.slice(engine.lastIndexOf("/") + 1).replace(/\.engine$/, "");
  return TE_SOUNDS.find((s) => s.engine === stem);
}

/**
 * TE's name for an engine or pack name older backups stored (`saw013a` → `saw`, `TeKicks` → `te-kicks`); other names
 * unchanged, and so is a name that already is a guide name (`reverb` names both the `fdnreverb` engine and the `reverb`
 * file).
 */
export function teDisplayName(name: string): string {
  const pack = TE_PACKS.get(name);
  if (pack) return pack.name;
  const sound = teSound(name);
  if (!sound || sound.kind === "drum" || TE_SOUNDS.some((s) => s.name === name)) return name;
  return sound.name;
}

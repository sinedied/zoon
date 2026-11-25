/** The engine contract's findings (websim's ws_contract bits), worded as opzsim's warnings. Pure: no DOM. */

const NAMES = [
  "P1",
  "P2",
  "attack",
  "decay",
  "sustain",
  "release",
  "FX1 send",
  "FX2 send",
  "filter",
  "resonance",
  "pan",
  "level",
  "portamento",
  "LFO depth",
  "LFO speed",
  "LFO target",
  "LFO shape",
  "note style",
];

const BITS: ReadonlyArray<readonly [number, string]> = [
  [1, "render skipped updateParametersADSR on a sounding voice: note-offs and the envelope knobs never reach it"],
  [2, "velocity changed nothing: scale the voice by it (opz_velocity_q31)"],
  [4, "P1 never changed the sound in render: read it every block (knob moves, the LFO, step locks)"],
  [8, "P2 never changed the sound in render: read it every block"],
  [16, "level changed nothing: the OS never applies it, the engine must (opz_voice_gains)"],
  [32, "pan changed nothing: the OS never applies it, the engine must (opz_voice_gains)"],
  [64, "render ignores pitch: portamento, legato, bend and vibrato do nothing"],
  [128, "render reads the filter knobs without plug flag 0x04: the OS filters the track as well"],
  [256, "plug flag 0x04 (the engine filters) but the filter knobs change nothing"],
];

/**
 * One sentence per problem; empty when the engine keeps the contract (or no probe has run yet). A drum engine may read
 * byte 17: gate and loop are its own (opzsim asks its scenarios for `allow host`).
 */
export function contractMessages(bits: number, hostBits: number, drum = false): string[] {
  const out = BITS.filter(([b]) => bits & b).map(([, text]) => text);
  for (let i = 0; i < NAMES.length; i++) {
    if (drum && i === 17) continue;
    if (hostBits & (1 << i)) out.push(`render reads params[${i}] (${NAMES[i]}), which the OS handles: leave it`);
  }
  return out;
}

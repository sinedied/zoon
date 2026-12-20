/**
 * The engine's WebAssembly build (engine + zoon's host model, dev/sim/wasm/websim.c): its exports, the WASI
 * imports it needs, instantiation and setup. Shared by the AudioWorklet and the tests; no DOM, no Web Audio.
 */

export interface Ws {
  memory: WebAssembly.Memory;
  malloc(n: number): number;
  free(p: number): void;
  ws_setup(track: number, params: number): number;
  ws_note(note: number, velocity: number): void;
  ws_param(index: number, value: number): void;
  ws_track_param(track: number, index: number, value: number): void;
  ws_param_word(track: number, index: number): number;
  ws_engine_word(track: number, index: number): number;
  ws_bend(cents: number): void;
  ws_tweak(i: number, v: number): void;
  ws_tweak_get(i: number): number;
  ws_tweak_count(): number;
  /** A cell of the live tables (plug.json "tables": the table's offset + row × columns + column). */
  ws_table?(cell: number, v: number): void;
  ws_table_get?(cell: number): number;
  /** Cells of every table (modules built before tables existed lack these). */
  ws_table_cells?(): number;
  /** Before ws_setup: where a genome engine's 32 bytes go (dev/sdk/include/opz_genome.h). Modules built before
   * genomes lack it. */
  ws_genome?(): number;
  /** 1 when the engine has a genome block (after ws_setup). */
  ws_has_genome?(): number;
  ws_input(): number;
  ws_gain(g: number): void;
  ws_block(): number;
  ws_errors(): number;
  ws_warnings(): number;
  ws_log(): number;
  ws_log_clear(): void;
  ws_is_fx(): number;
  ws_track(): number;
  ws_voice_count(): number;
  ws_voices_active(): number;
  ws_voice_level(v: number): number;
  ws_voice_stage(v: number): number;
  ws_voice_note(v: number): number;
  ws_chain(on: number): void;
  ws_mixer(group: number, byte: number): void;
  ws_plug_flags(flags: number): void;
  ws_tempo(bpm: number): void;
  ws_fx_timing(track: number, index: number): void;
  /** FX1/FX2's effect by TE's plug id: 0, or −1 when the track doesn't offer it. */
  ws_fx_model(track: number, plug: number): number;
  /** FX1/FX2 run the zoon effect linked for them (opz wasm --fx1/--fx2) with its plug flags: 0, −1 none linked,
   * −2 not FX1/FX2 or the engine under test's track, −3 refused (modules built before it lack it). */
  ws_fx_engine?(track: number, flags: number): number;
  /** The buffer that effect asked for (bytes), −1 when the track runs a model. */
  ws_fx_engine_mem?(track: number): number;
  /** The 18 bytes an effect starts with (a pointer), 0 if unknown. */
  ws_fx_model_bytes(plug: number): number;
  /** Before ws_setup, in a build with a source synth: its track and bytes; 0, −1 without a source, −2 bad track. */
  ws_source(track: number, params: number): number;
  ws_source_track(): number;
  ws_track_note(track: number, note: number, velocity: number): void;
  ws_track_bend(track: number, cents: number): void;
  /** External audio for the next block, in the lead track's place (the same buffer as ws_input). */
  ws_loop_input(): number;
  ws_contract(): number;
  ws_contract_probes(): number;
  ws_contract_host(): number;
  /** Every voice freed and the chain's tails cleared (modules built before it lack it). */
  ws_panic?(): void;
  /** Before ws_setup: room for the instrument tracks' sample pack, `frames` of 16-bit mono at 44.1 kHz (a pointer, 0
   * none); its frames after the 6 s cap. Modules built before it lack them. */
  ws_sample_data?(frames: number): number;
  ws_sample_frames?(): number;
  /** The instrument tracks marked for tape (bit n = track n) and the ducker an effect on tape left (Q31). */
  ws_tape_mask?(mask: number): void;
  ws_tape_ducker?(): number;
  /** The sequencer's transport: play from the first step or stop; whether it plays. */
  ws_transport?(play: number): void;
  ws_playing?(): number;
  /** The tape's 16-step grid: a note per step (−1 none), played on the tape track while the sequencer runs. */
  ws_tape_step?(step: number, note: number): void;
  /** The step the sequencer plays (0–15), −1 stopped. */
  ws_seq_step?(): number;
}

export const BLOCK_FRAMES = 64;

/** UTF-8 to text without TextDecoder, which an AudioWorklet's global scope lacks (Chrome): ASCII and 2–4 byte
 * sequences, a malformed byte as U+FFFD. */
export function decodeUtf8(b: Uint8Array): string {
  if (typeof TextDecoder !== "undefined") return new TextDecoder().decode(b);
  let out = "";
  for (let i = 0; i < b.length; ) {
    const c = b[i]!;
    const n = c < 0x80 ? 0 : c >= 0xf0 ? 3 : c >= 0xe0 ? 2 : c >= 0xc0 ? 1 : -1;
    let cp = n === 0 ? c : n > 0 ? c & (0x3f >> n) : 0xfffd;
    let k = 1;
    for (; k <= n && i + k < b.length && (b[i + k]! & 0xc0) === 0x80; k++) cp = (cp << 6) | (b[i + k]! & 0x3f);
    if (n > 0 && k <= n) cp = 0xfffd;
    out += String.fromCodePoint(cp);
    i += n > 0 ? k : 1;
  }
  return out;
}
const ENOSYS = 52;
const EBADF = 8;

/** WASI imports: websim prints nothing and opens no file; only the clock (host timing stats) answers. */
export function wasiImports(
  module: WebAssembly.Module,
  memory: () => WebAssembly.Memory,
  print: (text: string) => void,
): WebAssembly.Imports {
  let ns = 0n;
  const zeros = (a?: number, b?: number) => {
    const view = new DataView(memory().buffer);
    view.setUint32(a!, 0, true);
    view.setUint32(b!, 0, true);
    return 0;
  };
  const impl: Record<string, (...a: number[]) => number> = {
    clock_time_get: (_id, _precision, ptr) => {
      ns += 1000n;
      new DataView(memory().buffer).setBigUint64(ptr!, ns, true);
      return 0;
    },
    fd_write: (_fd, iovs, n, written) => {
      const view = new DataView(memory().buffer);
      let total = 0;
      let text = "";
      for (let i = 0; i < n!; i++) {
        const ptr = view.getUint32(iovs! + i * 8, true);
        const len = view.getUint32(iovs! + i * 8 + 4, true);
        text += decodeUtf8(new Uint8Array(memory().buffer, ptr, len));
        total += len;
      }
      view.setUint32(written!, total, true);
      if (text.trim()) print(text);
      return 0;
    },
    fd_prestat_get: () => EBADF,
    environ_sizes_get: zeros,
    args_sizes_get: zeros,
    environ_get: () => 0,
    args_get: () => 0,
    random_get: (ptr, len) => {
      const b = new Uint8Array(memory().buffer, ptr, len);
      for (let i = 0; i < b.length; i++) b[i] = (Math.random() * 256) | 0;
      return 0;
    },
    proc_exit: (code) => {
      throw new Error(`the module exited (${code})`);
    },
  };
  const imports: Record<string, Record<string, WebAssembly.ImportValue>> = {};
  for (const imp of WebAssembly.Module.imports(module)) {
    if (imp.kind !== "function") continue;
    imports[imp.module] ??= {};
    imports[imp.module]![imp.name] = impl[imp.name] ?? (() => ENOSYS);
  }
  return imports;
}

/** A NUL-terminated string in the module's memory. */
export function readCString(ws: Ws, ptr: number): string {
  const mem = new Uint8Array(ws.memory.buffer);
  let end = ptr;
  while (end < mem.length && mem[end] !== 0) end++;
  return decodeUtf8(mem.subarray(ptr, end));
}

export interface SetupOptions {
  track: number;
  /** The engine track's 18 bytes. */
  params: readonly number[];
  /** Other tracks' 18 bytes (FX1, FX2, master, the lead's sends for an effect). */
  tracks?: Readonly<Record<number, readonly number[]>>;
  /** Tweak values in table order. */
  tweaks?: readonly number[];
  /** Every table's cells, table after table, row by row (tableCells in model/tables.ts). */
  tables?: readonly number[];
  /** The OS chain after the engine; absent: off (the engine's tracks summed, like opzsim without `chain on`). */
  chain?: {
    on: boolean;
    plugFlags?: number;
    tempo?: number;
    fxTiming?: readonly [number, number];
    /** FX1 and FX2's effects by TE's plug id (not on the engine's own track). */
    fxModels?: readonly [number, number];
    /** A zoon effect linked for FX1/FX2 runs there instead of the model: its plug flags (null: the model). */
    fxEngines?: readonly [number | null, number | null];
    mixer?: readonly number[];
    playing?: boolean;
  };
  /** The tape's 16-step grid (ws_tape_step): a note per step, −1 none. */
  tapeSteps?: readonly number[];
  /** An effect under test with a synth linked in (opz wasm --source): the synth's track (4–7) and its bytes. */
  source?: { track: number; params: readonly number[] };
  /** The sample pack the instrument tracks' getSample serves (16-bit mono at 44.1 kHz, cut at 6 s), as opzsim's
   * `sample file`; absent: none. */
  sample?: Int16Array;
  /** A genome engine's genome (32 bytes): an OP-Z's or a random specimen; absent: its reference genome. */
  genome?: Uint8Array;
  print?: (text: string) => void;
}

export class SetupError extends Error {
  log: string;
  constructor(message: string, log: string) {
    super(message);
    this.log = log;
  }
}

/**
 * Compile (unless the page did), instantiate, set the tweaks and tables, load the engine on its track with its bytes, then the
 * other tracks' bytes.
 */
export function instantiate(bytes: BufferSource | WebAssembly.Module, opts: SetupOptions): Ws {
  const module = bytes instanceof WebAssembly.Module ? bytes : new WebAssembly.Module(bytes);
  let memory: WebAssembly.Memory | null = null;
  const instance = new WebAssembly.Instance(
    module,
    wasiImports(module, () => memory!, opts.print ?? (() => {})),
  );
  const ws = instance.exports as unknown as Ws;
  memory = ws.memory;
  (instance.exports._initialize as (() => void) | undefined)?.();
  opts.tweaks?.forEach((v, i) => {
    ws.ws_tweak(i, v);
  });
  opts.tables?.forEach((v, i) => {
    ws.ws_table?.(i, v);
  });
  const bytes18 = (b: readonly number[]) => {
    const ptr = ws.malloc(18);
    new Uint8Array(ws.memory.buffer, ptr, 18).set(b);
    return ptr;
  };
  if (opts.sample?.length && ws.ws_sample_data) {
    const ptr = ws.ws_sample_data(opts.sample.length);
    new Int16Array(ws.memory.buffer, ptr, ws.ws_sample_frames!()).set(opts.sample.subarray(0, ws.ws_sample_frames!()));
  }
  if (opts.source) {
    const sp = bytes18(opts.source.params);
    const sc = ws.ws_source(opts.source.track, sp);
    ws.free(sp);
    if (sc !== 0) throw new SetupError(`no source synth on track ${opts.source.track} (ws_source ${sc})`, "");
  }
  if (opts.genome && ws.ws_genome) new Uint8Array(ws.memory.buffer, ws.ws_genome(), 32).set(opts.genome);
  const p = bytes18(opts.params);
  const code = ws.ws_setup(opts.track, p);
  ws.free(p);
  if (code !== 0) throw new SetupError(`the engine was refused (setup ${code})`, readCString(ws, ws.ws_log()));
  const chain = opts.chain;
  if (chain) {
    if (chain.plugFlags !== undefined) ws.ws_plug_flags(chain.plugFlags);
    if (chain.tempo !== undefined) ws.ws_tempo(Math.round(chain.tempo));
    chain.fxTiming?.forEach((index, i) => {
      ws.ws_fx_timing(8 + i, index);
    });
    chain.mixer?.forEach((byte, group) => {
      ws.ws_mixer(group, byte);
    });
    if (chain.playing === false) ws.ws_transport?.(0);
    ws.ws_chain(chain.on ? 1 : 0);
    for (const i of [0, 1]) {
      const track = 8 + i;
      if (track === opts.track) continue;
      const flags = chain.fxEngines?.[i];
      /* the linked effect, else (none linked: a module of another build) the model */
      if (flags !== null && flags !== undefined && ws.ws_fx_engine?.(track, flags) === 0) continue;
      const plug = chain.fxModels?.[i];
      if (plug !== undefined) ws.ws_fx_model(track, plug);
    }
  }
  opts.tapeSteps?.forEach((note, step) => {
    ws.ws_tape_step?.(step, note);
  });
  for (const [track, b] of Object.entries(opts.tracks ?? {})) {
    b.forEach((v, i) => {
      ws.ws_track_param(Number(track), i, v);
    });
  }
  return ws;
}

/*
 * Views into the module's memory: call the export first, then read memory.buffer. A call can grow the memory, which
 * detaches the ArrayBuffer read before it (`new Int32Array(ws.memory.buffer, ws.ws_block())` throws then).
 */

/** One block: 128 interleaved Q31 values (a view into the module's memory, valid until the next call). */
export function renderBlock(ws: Ws): Int32Array {
  const ptr = ws.ws_block();
  return new Int32Array(ws.memory.buffer, ptr, 2 * BLOCK_FRAMES);
}

/** The loop's input for the next block (ws_loop_input): 128 interleaved Q31 values to fill before `renderBlock`. */
export function loopInput(ws: Ws): Int32Array {
  const ptr = ws.ws_loop_input();
  return new Int32Array(ws.memory.buffer, ptr, 2 * BLOCK_FRAMES);
}

/** The 18 bytes an effect of FX1/FX2 starts with (ws_fx_model_bytes), or null. */
export function fxModelBytes(ws: Ws, plug: number): number[] | null {
  const ptr = ws.ws_fx_model_bytes(plug);
  return ptr ? [...new Uint8Array(ws.memory.buffer, ptr, 18)] : null;
}

/** An effect's input for the next block: 128 interleaved Q31 values to fill before `renderBlock`. */
export function inputBlock(ws: Ws): Int32Array {
  const ptr = ws.ws_input();
  return new Int32Array(ws.memory.buffer, ptr, 2 * BLOCK_FRAMES);
}

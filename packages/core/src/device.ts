/**
 * `Opz`: everything the app and the CLI do with an OP-Z in normal mode, one operation at a time, each in its own
 * file-service session. Every write is checked first (nothing is sent if a safety rule says no), then checked on the
 * device: the slot map is read back and put back as it was if it differs, a project is checked by the OP-Z's CRC
 * (the skip probe, a read-back when that fails).
 */

import { bytesEqual } from "./bytes.ts";
import { crc32 } from "./crc32.ts";
import { type EngineBundle, genomeFromSerial, isSamplePlugId, withGenome } from "./engine/index.ts";
import { buildEngineSamplesPatch, type EngineSample, engineSamplesProblems } from "./enginesamples.ts";
import {
  afterWrite,
  NOTHING_CHANGED,
  OpzConflictError,
  OpzError,
  OpzProtocolError,
  OpzRefusedError,
  OpzVerifyError,
} from "./errors.ts";
import { buildPatch, bundleProblems, deviceInstallProblems, enginePath, PATCH } from "./formats/patch.ts";
import { OLD_PROJECT_SIZE, PROJECT_SIZE, projectPath, projectProblems } from "./formats/project.ts";
import {
  assignments,
  diffSlotMaps,
  isZoonSamplePlug,
  PLUGS,
  type PlugsFile,
  parsePlugs,
  parseSlotMap,
  SLOT_CONFIGURATION,
  type SlotMap,
  sameSlots,
  serializeSlotMap,
  slotMapProblems,
  trackLabel,
} from "./formats/settings.ts";
import { type FileProgress, FileSession, type PushResult, type UploadFile } from "./session.ts";
import { type DeviceIdentity, decodeIdentity, type PlayState, readPlayState, SUPPORTED_FIRMWARE } from "./statesync.ts";
import { decodeFrame } from "./sysex.ts";
import {
  buildTePacksPatch,
  matchTeDownload,
  TE_PACK_ENGINE,
  type TePackFile,
  teDownload,
  tePackPath,
} from "./tedownloads.ts";
import { type TextCommand, textCommandFrame } from "./textcommands.ts";
import { type Clock, realClock, type Transport } from "./transport.ts";

export interface DeviceSettings {
  /** settings/slotConfiguration.json as the OP-Z sent it. */
  slotConfiguration: Uint8Array;
  /** settings/plugs.json as the OP-Z sent it. */
  plugs: Uint8Array;
  slotMap: SlotMap;
  plugsFile: PlugsFile;
}

export interface Progress {
  /** "read-settings", "read-project", "compare", "write", "verify", "rollback", "install", … */
  phase: string;
  file?: string;
  /** Bytes (or steps) so far. */
  done: number;
  /** Bytes (or steps) in all; 0 when not known. */
  total: number;
}

export type ProgressFn = (p: Progress) => void;

export interface InstallResult {
  /** Engine names installed (or upgraded) now. */
  installed: string[];
  /** Of those, the ones whose plug was not on the OP-Z before (a new install, not an update). */
  added: string[];
  /** Engine names already on the OP-Z at this version: nothing sent for them. */
  skipped: string[];
  /** An engine already registered was replaced with a different engine_version: the OP-Z must restart to run it. */
  restartNeeded: boolean;
  /** Genome engines installed with their reference genome: the OP-Z didn't say its serial number. */
  referenceGenome?: string[];
}

export interface OpzOptions {
  log?: (line: string) => void;
  /** Default: the transport's clock, else real time. */
  clock?: Clock;
  /** Seconds to wait for the OP-Z to answer a session (default 10). */
  openTimeout?: number;
  /** Called when the OP-Z says which OS it runs and its serial (`$11`, with the first read). */
  onIdentity?: (identity: DeviceIdentity) => void;
}

function slotLines(a: SlotMap, b: SlotMap): string[] {
  return diffSlotMaps(a, b).map(
    (c) => `${trackLabel(c.track)} slot ${c.slot}: ${c.before ?? "empty"} -> ${c.after ?? "empty"}`,
  );
}

/**
 * Seconds after a session closed during which the next one resumes its binding: the OP-Z drops a server 6 s after
 * its last `$52`, and ignores adverts until then (1.2.45, measured 2026-12-02: 6.1–6.5 s per reopen without this).
 */
const REBIND_WINDOW = 5;

/** The same transport, every message it receives also given to `observe`. */
function sniffing(transport: Transport, observe: (raw: Uint8Array) => void): Transport {
  return {
    get clock() {
      return transport.clock;
    },
    get pendingBytes() {
      return transport.pendingBytes;
    },
    send: (message) => transport.send(message),
    receive: async (timeoutMs) => {
      const message = await transport.receive(timeoutMs);
      if (message !== null) observe(message);
      return message;
    },
    close: () => transport.close?.(),
  };
}

function hex8(value: number): string {
  return value.toString(16).padStart(8, "0");
}

function deviceSettings(plugs: Uint8Array, slotConfiguration: Uint8Array): DeviceSettings {
  return { slotConfiguration, plugs, slotMap: parseSlotMap(slotConfiguration), plugsFile: parsePlugs(plugs) };
}

export class Opz {
  readonly transport: Transport;
  readonly clock: Clock;
  readonly log: (line: string) => void;
  private readonly openTimeout: number;
  private chain: Promise<unknown> = Promise.resolve();
  private closed = false;
  private nonce = 0;
  /** The client of the last file session and when it closed: the OP-Z stays bound to this host for 6 s. */
  private bound: { clientId: number; closedAt: number } | null = null;
  #identity: DeviceIdentity | null = null;
  private readonly onIdentity?: (identity: DeviceIdentity) => void;
  /** The settings files this connection read last, and their state CRC. */
  private cache: { crc: number; plugs: Uint8Array; slotConfiguration: Uint8Array } | null = null;

  constructor(transport: Transport, options: OpzOptions = {}) {
    this.transport = sniffing(transport, (raw) => this.observe(raw));
    this.clock = options.clock ?? transport.clock ?? realClock;
    this.log = options.log ?? (() => {});
    this.openTimeout = options.openTimeout ?? 10;
    this.onIdentity = options.onIdentity;
  }

  /** The OP-Z's serial and OS version, once it said them (its first StateSync burst comes with the first read). */
  get identity(): DeviceIdentity | null {
    return this.#identity;
  }

  private observe(raw: Uint8Array): void {
    if (raw.length < 7 || raw[5] !== 0x11) return;
    let identity: DeviceIdentity | null = null;
    try {
      identity = decodeIdentity(decodeFrame(raw).payload);
    } catch {
      return;
    }
    const known = this.#identity;
    if (identity === null || (known?.serial === identity.serial && known.firmware === identity.firmware)) return;
    this.#identity = identity;
    this.log(`OP-Z: OS ${identity.firmware}, serial ${identity.serial || "unknown"}`);
    if (identity.firmware !== SUPPORTED_FIRMWARE) {
      this.log(`warning: zoon is checked against OS ${SUPPORTED_FIRMWARE}; this OP-Z runs ${identity.firmware}`);
    }
    this.onIdentity?.(identity);
  }

  /** Run one operation after the previous one finished. */
  private exclusive<T>(body: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error("this OP-Z connection is closed"));
    const run = this.chain.then(body, body);
    this.chain = run.catch(() => {});
    return run;
  }

  private async session<T>(body: (s: FileSession) => Promise<T>): Promise<T> {
    const s = new FileSession(this.transport, { clock: this.clock, log: (line) => this.log(`  ${line}`) });
    const b = this.bound;
    this.bound = null;
    const resume = b !== null && this.clock.now() - b.closedAt < REBIND_WINDOW ? { clientId: b.clientId } : undefined;
    await s.open(this.openTimeout, resume);
    const clientId = s.clientId!;
    try {
      return await body(s);
    } finally {
      await s.close();
      this.bound = { clientId, closedAt: this.clock.now() };
    }
  }

  /** A step after a write: its failure must not claim that nothing changed. */
  private async confirm<T>(step: () => Promise<T>, lead: string): Promise<T> {
    try {
      return await step();
    } catch (e) {
      throw afterWrite(e, "unknown", lead);
    }
  }

  /**
   * Both settings files. Not pulled again while the session's state CRC (crc32 of plugs.json then
   * slotConfiguration.json, which the OP-Z keeps and reports) is that of the files this connection read last, as TE's
   * app does; `fresh` always pulls (a read-back after a write).
   */
  private async settings(
    s: FileSession,
    onProgress?: ProgressFn,
    phase = "read-settings",
    fresh = false,
  ): Promise<DeviceSettings> {
    const c = this.cache;
    if (!fresh && c !== null && s.stateCrc === c.crc) {
      this.log(`  settings unchanged (state CRC ${hex8(c.crc)}): not read again`);
      for (const [file, data] of [
        [PLUGS, c.plugs],
        [SLOT_CONFIGURATION, c.slotConfiguration],
      ] as const) {
        onProgress?.({ phase, file, done: data.length, total: data.length });
      }
      return deviceSettings(c.plugs.slice(), c.slotConfiguration.slice());
    }
    const progress = (p: FileProgress) => onProgress?.({ phase, ...p });
    const plugs = await s.pull(PLUGS, { onProgress: progress });
    const slotConfiguration = await s.pull(SLOT_CONFIGURATION, { onProgress: progress });
    const crc = crc32(slotConfiguration, crc32(plugs));
    if (s.stateCrc !== null && s.stateCrc !== crc) {
      this.log(`  state CRC ${hex8(s.stateCrc)} is not the settings' (${hex8(crc)})`);
    }
    this.cache = { crc, plugs: plugs.slice(), slotConfiguration: slotConfiguration.slice() };
    return deviceSettings(plugs, slotConfiguration);
  }

  private async project(
    s: FileSession,
    n: number,
    onProgress?: ProgressFn,
    phase = "read-project",
  ): Promise<Uint8Array> {
    const path = projectPath(n);
    const data = await s.pull(path, { expectedSize: PROJECT_SIZE, onProgress: (p) => onProgress?.({ phase, ...p }) });
    if (data.length !== PROJECT_SIZE && data.length !== OLD_PROJECT_SIZE) {
      throw new OpzProtocolError(`Your OP-Z sent project ${n} with an unexpected size (${data.length} bytes).`, {
        deviceChange: "none",
      });
    }
    return data;
  }

  private async send(
    s: FileSession,
    files: readonly UploadFile[],
    remove: readonly number[] = [],
    onProgress?: ProgressFn,
    phase = "write",
  ): Promise<PushResult> {
    const result = await s.push(files, { remove, onProgress: (p) => onProgress?.({ phase, ...p }) });
    this.log(
      `sync: sent ${result.requested.join(", ") || "nothing"}; unchanged ${result.skipped.join(", ") || "none"}`,
    );
    return result;
  }

  /** Both settings files, raw and parsed. */
  readSettings(onProgress?: ProgressFn): Promise<DeviceSettings> {
    return this.exclusive(() => this.session((s) => this.settings(s, onProgress)));
  }

  /** Project n (1–10) as last saved on the OP-Z. */
  async readProject(n: number, onProgress?: ProgressFn): Promise<Uint8Array> {
    projectPath(n);
    return this.exclusive(() => this.session((s) => this.project(s, n, onProgress)));
  }

  /** Several projects in one session, in the order given; `onEach` after each one is read. */
  async readProjects(
    numbers: readonly number[],
    onProgress?: ProgressFn,
    onEach?: (n: number) => void,
  ): Promise<Map<number, Uint8Array>> {
    for (const n of numbers) projectPath(n);
    return this.exclusive(() =>
      this.session(async (s) => {
        const out = new Map<number, Uint8Array>();
        for (const n of numbers) {
          out.set(n, await this.project(s, n, onProgress));
          onEach?.(n);
        }
        return out;
      }),
    );
  }

  /** The project and pattern open on the OP-Z, or null if it would not say. */
  readActive(): Promise<PlayState | null> {
    return this.exclusive(() => readPlayState(this.transport, { clock: this.clock, log: (l) => this.log(`  ${l}`) }));
  }

  /** One sync job: these files (one folder deep at most) and plug removals. Low level: no checks, no read-back. */
  push(
    files: readonly UploadFile[],
    options: { remove?: readonly number[]; onProgress?: ProgressFn } = {},
  ): Promise<PushResult> {
    return this.exclusive(() => this.session((s) => this.send(s, files, options.remove, options.onProgress)));
  }

  /**
   * Write a whole slot map. `expected` is slotConfiguration.json as it was read when the edit started: if the OP-Z's
   * map differs now, nothing is written (OpzConflictError). Refused (OpzRefusedError) if slotMapProblems finds any;
   * `releaseSamples`: the user samples a plan replaced in their last slot, after warning the user.
   * Read back after the write; if it differs, the previous map is written back and OpzVerifyError thrown.
   */
  writeSlotMap(
    next: SlotMap,
    expected: Uint8Array,
    options: { onProgress?: ProgressFn; releaseSamples?: readonly number[] } = {},
  ): Promise<void> {
    return this.exclusive(() =>
      this.session(async (s) => {
        const progress = options.onProgress;
        const current = await this.settings(s, progress);
        const base = parseSlotMap(expected);
        if (!sameSlots(current.slotMap, base)) {
          throw new OpzConflictError(
            "The slots on your OP-Z changed since this app read them (on the device or in another app). " +
              `${NOTHING_CHANGED} Read your OP-Z again, then retry.`,
            { details: slotLines(base, current.slotMap) },
          );
        }
        const problems = slotMapProblems(next, current.plugsFile, current.slotMap, {
          release: new Set(options.releaseSamples ?? []),
        });
        if (problems.length) {
          throw new OpzRefusedError(`This slot layout can't be written: ${problems.join(" ")} ${NOTHING_CHANGED}`, {
            details: problems,
          });
        }
        if (sameSlots(next, current.slotMap)) {
          this.log("slot map: nothing to change");
          return;
        }
        for (const line of slotLines(current.slotMap, next)) this.log(`plan: ${line}`);
        await this.send(s, [{ path: SLOT_CONFIGURATION, data: serializeSlotMap(next) }], [], progress);
        const back = await this.confirm(
          () => this.settings(s, progress, "verify", true),
          "The new slot layout was sent to your OP-Z, but it could not be read back to check it.",
        );
        if (sameSlots(back.slotMap, next)) {
          this.log("slot map written and verified");
          return;
        }
        const details = slotLines(next, back.slotMap).map((l) => `read back differs: ${l}`);
        this.log("slot map read back differently: putting the previous one back");
        const lead = "Your OP-Z did not take the new slot layout as written, and putting the previous one back failed.";
        await this.confirm(
          () => this.send(s, [{ path: SLOT_CONFIGURATION, data: current.slotConfiguration }], [], progress, "rollback"),
          lead,
        );
        const after = await this.confirm(() => this.settings(s, progress, "verify", true), lead);
        if (sameSlots(after.slotMap, current.slotMap)) {
          throw new OpzVerifyError(
            "Your OP-Z did not take the new slot layout, so the previous one was put back. Your OP-Z is as it was.",
            { deviceChange: "rolled-back", details },
          );
        }
        throw new OpzVerifyError(
          "Your OP-Z did not take the new slot layout, and putting the previous one back could not be confirmed. " +
            "Check the slots on your OP-Z and restore your backup.",
          { deviceChange: "unknown", details: [...details, ...slotLines(current.slotMap, after.slotMap)] },
        );
      }),
    );
  }

  /**
   * Write project n (1–10), for a restore: the caller holds the copy, so the OP-Z's is not read first and there is no
   * rollback. Refused if projectProblems finds any (older versions only with `allowOlderVersion`, for files the OP-Z
   * wrote itself). The OP-Z skips a file whose copy already has its CRC: a first push it skips means nothing to change,
   * and the same push again (the skip probe) checks the write. When the probe is not skipped (it has written the file
   * again), the project is read back and compared byte for byte: on a difference OpzVerifyError is thrown.
   */
  async writeProject(
    n: number,
    data: Uint8Array,
    options: { onProgress?: ProgressFn; allowOlderVersion?: boolean } = {},
  ): Promise<void> {
    const path = projectPath(n);
    return this.exclusive(async () => {
      const progress = options.onProgress;
      const problems = projectProblems(data, { allowOlderVersions: options.allowOlderVersion });
      if (problems.length) {
        throw new OpzRefusedError(
          `This file can't be written as project ${n}: it is not one the OP-Z could have written ` +
            `(${problems.slice(0, 3).join("; ")}${problems.length > 3 ? "; …" : ""}). ${NOTHING_CHANGED}`,
          { details: problems },
        );
      }
      return this.session(async (s) => {
        progress?.({ phase: "compare", file: path, done: 0, total: data.length });
        const sent = await this.send(s, [{ path, data }], [], progress);
        if (sent.skipped.includes(path)) {
          progress?.({ phase: "verify", file: path, done: data.length, total: data.length });
          this.log(`project ${n}: nothing to change (the OP-Z has its CRC)`);
          return;
        }
        const lead = `Project ${n} was sent to your OP-Z, but it could not be checked.`;
        const probe = await this.confirm(() => this.send(s, [{ path, data }], [], progress, "verify"), lead);
        if (probe.skipped.includes(path)) {
          progress?.({ phase: "verify", file: path, done: data.length, total: data.length });
          this.log(`project ${n} written and verified (skip probe: the OP-Z has its CRC)`);
          return;
        }
        this.log(`project ${n}: the skip probe was not skipped and wrote it again, reading it back`);
        const back = await this.confirm(() => this.project(s, n, progress, "verify"), lead);
        if (bytesEqual(back, data)) {
          this.log(`project ${n} written and verified (read back)`);
          return;
        }
        throw new OpzVerifyError(
          `Your OP-Z did not take project ${n} as written: it is not the backup's copy. Restore it again, and if ` +
            "this happens again, restart your OP-Z first.",
          { deviceChange: "unknown" },
        );
      });
    });
  }

  /**
   * Install zoon engines: `engines/<name>.engine` for each plus one `settings/patch.json`, in one sync job, then
   * verified in plugs.json. Slots are not changed (patch tracks are empty); place the plugs with writeSlotMap.
   */
  install(
    bundles: readonly EngineBundle[],
    options: { onProgress?: ProgressFn; allowCaution?: boolean } = {},
  ): Promise<InstallResult> {
    return this.exclusive(async () => {
      const refusals: string[] = bundles.flatMap(bundleProblems);
      const names = new Set<string>();
      const ids = new Set<number>();
      const memory = new Map<number, string>();
      for (const b of bundles) {
        const m = b.manifest;
        if (names.has(m.name)) refusals.push(`${m.name} is listed twice`);
        if (ids.has(m.plug.id)) refusals.push(`plug id ${m.plug.id} is listed twice`);
        const other = memory.get(m.memoryslot);
        if (other !== undefined && other !== m.name)
          refusals.push(`${other} and ${m.name} share memory slot ${m.memoryslot}`);
        if (m.caution && !options.allowCaution) refusals.push(`${m.name} is not offered for a real OP-Z: ${m.caution}`);
        names.add(m.name);
        ids.add(m.plug.id);
        memory.set(m.memoryslot, m.name);
      }
      if (refusals.length) {
        throw new OpzRefusedError(`Can't install: ${refusals.join("; ")}. ${NOTHING_CHANGED}`, { details: refusals });
      }
      return this.session(async (s) => {
        const current = await this.settings(s, options.onProgress);
        const plugs = current.plugsFile;
        const todo: EngineBundle[] = [];
        const added: string[] = [];
        const skipped: string[] = [];
        let restartNeeded = false;
        for (const b of bundles) {
          const m = b.manifest;
          const path = enginePath(m.name);
          const deviceProblems = deviceInstallProblems(b, plugs);
          refusals.push(...deviceProblems);
          const registered = plugs.engines.find((e) => e.path === path);
          const plug = plugs.plugs.find((p) => p.id === m.plug.id);
          if (deviceProblems.length) continue;
          if (plug && plug.version >= m.plug.version) {
            if (registered?.version === m.engine_version && registered.memoryslot === m.memoryslot) {
              skipped.push(m.name);
              continue;
            }
            refusals.push(
              `${m.name}: version ${plug.version} of plug ${m.plug.id} is on the OP-Z; a changed engine needs a higher plug version`,
            );
          }
          if (registered && registered.version !== m.engine_version) restartNeeded = true;
          if (!plug) added.push(m.name);
          todo.push(b);
        }
        if (refusals.length) {
          throw new OpzRefusedError(`Can't install: ${refusals.join("; ")}. ${NOTHING_CHANGED}`, { details: refusals });
        }
        if (!todo.length) {
          this.log(`install: already installed (${skipped.join(", ")})`);
          return { installed: [], added: [], skipped, restartNeeded: false };
        }
        const referenceGenome: string[] = [];
        const serial = this.#identity?.serial ?? "";
        const genome = todo.some((b) => b.manifest.genome) && serial ? await genomeFromSerial(serial) : null;
        const engines = todo.map((b) => {
          if (!b.manifest.genome) return b.engine;
          if (genome) return withGenome(b.engine, genome);
          referenceGenome.push(b.manifest.name);
          return b.engine;
        });
        for (const name of referenceGenome) {
          this.log(`warning: ${name} gets its reference genome: your OP-Z didn't say its serial number`);
        }
        this.nonce += 1;
        const patch = buildPatch(todo, { nonce: Math.floor(this.clock.now() * 1000) * 100 + (this.nonce % 100) });
        const files: UploadFile[] = [
          ...todo.map((b, i) => ({ path: enginePath(b.manifest.name), data: engines[i]! })),
          { path: PATCH, data: patch },
        ];
        for (const b of todo) this.log(`plan: install ${enginePath(b.manifest.name)} as plug ${b.manifest.plug.id}`);
        await this.send(s, files, [], options.onProgress, "install");
        const after = await this.confirm(
          () => this.settings(s, options.onProgress, "verify", true),
          "The engines were sent to your OP-Z, but it could not be checked that it registered them.",
        );
        const problems: string[] = [];
        for (const b of todo) {
          const m = b.manifest;
          const path = enginePath(m.name);
          const plug = after.plugsFile.plugs.find((p) => p.id === m.plug.id);
          const engine = after.plugsFile.engines.find((e) => e.path === path);
          if (!plug || plug.engine !== path || plug.version < m.plug.version)
            problems.push(`plug ${m.plug.id} missing`);
          if (!engine || engine.memoryslot !== m.memoryslot) problems.push(`engine ${path} not registered`);
        }
        if (problems.length) {
          throw new OpzVerifyError(
            "Your OP-Z did not register the new engines. Their files may be on the OP-Z, but nothing uses them and your " +
              "slots were not changed. Try again; if it keeps failing, restart the OP-Z.",
            { deviceChange: "partial", details: problems },
          );
        }
        if (!sameSlots(after.slotMap, current.slotMap)) {
          this.log("warning: the slot map changed during the install");
        }
        this.log(`installed and verified: ${todo.map((b) => b.manifest.name).join(", ")}`);
        return {
          installed: todo.map((b) => b.manifest.name),
          added,
          skipped,
          restartNeeded,
          ...(referenceGenome.length ? { referenceGenome } : {}),
        };
      });
    });
  }

  /**
   * Put back teenage engineering's downloadable packs (`TE_DOWNLOADS`) from the owner's own download of TE's files.
   * Refused unless each file is TE's byte for byte. A pack whose plug is on the OP-Z already is skipped. One sync job:
   * the `.aif` files (one folder deep, before the plugs that name them), then `settings/patch.json` registering their
   * plugs as TE's app does (no engine, no slot). Verified in plugs.json, and the files by the skip probe.
   */
  installTePacks(
    packs: readonly TePackFile[],
    options: { onProgress?: ProgressFn } = {},
  ): Promise<{ installed: string[]; skipped: string[] }> {
    return this.exclusive(async () => {
      const refusals: string[] = [];
      const ids = new Set<number>();
      for (const p of packs) {
        const d = p.download;
        if (teDownload(d.plugId) !== d) refusals.push(`${d.name} is not one of TE's packs zoon knows`);
        else if ((await matchTeDownload(p.data)) !== d) refusals.push(`the file given for ${d.name} is not TE's`);
        if (ids.has(d.plugId)) refusals.push(`${d.name} is listed twice`);
        ids.add(d.plugId);
      }
      if (refusals.length) {
        throw new OpzRefusedError(`Can't add the packs: ${refusals.join("; ")}. ${NOTHING_CHANGED}`, {
          details: refusals,
        });
      }
      return this.session(async (s) => {
        const progress = options.onProgress;
        const current = await this.settings(s, progress);
        const todo: TePackFile[] = [];
        const skipped: string[] = [];
        for (const p of packs) {
          const d = p.download;
          const plug = current.plugsFile.plugs.find((x) => x.id === d.plugId);
          if (plug === undefined) todo.push(p);
          else if (plug.samples === tePackPath(d)) skipped.push(d.name);
          else refusals.push(`plug ${d.plugId} on your OP-Z plays ${plug.samples || plug.engine}, not ${d.name}`);
        }
        if (refusals.length) {
          throw new OpzRefusedError(`Can't add the packs: ${refusals.join("; ")}. ${NOTHING_CHANGED}`, {
            details: refusals,
          });
        }
        if (!todo.length) {
          this.log(`packs: already on the OP-Z (${skipped.join(", ")})`);
          return { installed: [], skipped };
        }
        const files = todo.map((p) => ({ path: tePackPath(p.download), data: p.data }));
        this.nonce += 1;
        const patch = buildTePacksPatch(
          todo.map((p) => p.download),
          { nonce: Math.floor(this.clock.now() * 1000) * 100 + (this.nonce % 100) },
        );
        for (const p of todo) this.log(`plan: add ${tePackPath(p.download)} as plug ${p.download.plugId}`);
        await this.send(s, [...files, { path: PATCH, data: patch }], [], progress, "packs");
        const lead = "The packs were sent to your OP-Z, but it could not be checked that it took them.";
        const after = await this.confirm(() => this.settings(s, progress, "verify", true), lead);
        const problems: string[] = [];
        for (const { download: d } of todo) {
          const plug = after.plugsFile.plugs.find((x) => x.id === d.plugId);
          if (!plug || plug.samples !== tePackPath(d) || plug.engine !== TE_PACK_ENGINE)
            problems.push(`plug ${d.plugId} (${d.name}) missing`);
        }
        const probe = await this.confirm(() => this.send(s, files, [], progress, "verify"), lead);
        for (const path of probe.requested) problems.push(`${path} was not on the OP-Z as sent`);
        if (problems.length) {
          throw new OpzVerifyError(
            "Your OP-Z did not take the packs as sent. Try again; if it keeps failing, restart the OP-Z.",
            { deviceChange: "partial", details: problems },
          );
        }
        this.log(`packs added and verified: ${todo.map((p) => p.download.name).join(", ")}`);
        return { installed: todo.map((p) => p.download.name), skipped };
      });
    });
  }

  /**
   * Give a zoon engine samples the user picked: each one a plug of its own (an id in SAMPLE_PLUG_IDS) on the engine's
   * file, naming its pack (`samplepacks/<file>.aif`). The engine must be installed. A sample whose plug is on the OP-Z
   * already, on this engine and pack, is skipped. Refused when a plug id or a path is taken by anything else: remove
   * the old sample first (removeEngineSamples). One sync job: the packs, then `settings/patch.json`. Verified in
   * plugs.json, and the packs by the skip probe. Slots are not changed: place the plugs with writeSlotMap.
   */
  installEngineSamples(
    bundle: EngineBundle,
    samples: readonly EngineSample[],
    options: { onProgress?: ProgressFn } = {},
  ): Promise<{ installed: number[]; skipped: number[] }> {
    return this.exclusive(async () => {
      const refusals = engineSamplesProblems(bundle, samples);
      if (refusals.length) {
        throw new OpzRefusedError(`Can't add the samples: ${refusals.join("; ")}. ${NOTHING_CHANGED}`, {
          details: refusals,
        });
      }
      const m = bundle.manifest;
      const path = enginePath(m.name);
      return this.session(async (s) => {
        const progress = options.onProgress;
        const current = await this.settings(s, progress);
        const plugs = current.plugsFile;
        refusals.push(...deviceInstallProblems(bundle, plugs));
        const own = plugs.plugs.find((p) => p.id === m.plug.id);
        if (!plugs.engines.some((e) => e.path === path) || own?.engine !== path) {
          refusals.push(`${m.name} is not installed on your OP-Z: install it first`);
        }
        const todo: EngineSample[] = [];
        const skipped: number[] = [];
        for (const sample of samples) {
          const plug = plugs.plugs.find((p) => p.id === sample.plugId);
          const user = plugs.plugs.find((p) => p.samples === sample.path && p.id !== sample.plugId);
          if (user) refusals.push(`${sample.path} is plug ${user.id}'s on your OP-Z`);
          if (plug === undefined) todo.push(sample);
          else if (plug.engine === path && plug.samples === sample.path) skipped.push(sample.plugId);
          else {
            refusals.push(
              `plug ${sample.plugId} on your OP-Z plays ${plug.samples || plug.engine}: remove it before adding another sample`,
            );
          }
        }
        if (refusals.length) {
          throw new OpzRefusedError(`Can't add the samples: ${refusals.join("; ")}. ${NOTHING_CHANGED}`, {
            details: refusals,
          });
        }
        if (!todo.length) {
          this.log(`samples: already on the OP-Z (${skipped.join(", ")})`);
          return { installed: [], skipped };
        }
        const files = todo.map((x) => ({ path: x.path, data: x.data }));
        this.nonce += 1;
        const patch = buildEngineSamplesPatch(bundle, todo, {
          nonce: Math.floor(this.clock.now() * 1000) * 100 + (this.nonce % 100),
        });
        for (const x of todo) this.log(`plan: add ${x.path} as plug ${x.plugId} on ${path}`);
        await this.send(s, [...files, { path: PATCH, data: patch }], [], progress, "samples");
        const lead = "The samples were sent to your OP-Z, but it could not be checked that it took them.";
        const after = await this.confirm(() => this.settings(s, progress, "verify", true), lead);
        const problems: string[] = [];
        for (const x of todo) {
          const plug = after.plugsFile.plugs.find((p) => p.id === x.plugId);
          if (!plug || plug.engine !== path || plug.samples !== x.path) problems.push(`plug ${x.plugId} missing`);
        }
        const probe = await this.confirm(() => this.send(s, files, [], progress, "verify"), lead);
        for (const p of probe.requested) problems.push(`${p} was not on the OP-Z as sent`);
        if (problems.length) {
          throw new OpzVerifyError(
            "Your OP-Z did not take the samples as sent. Try again; if it keeps failing, restart the OP-Z.",
            { deviceChange: "partial", details: problems },
          );
        }
        this.log(`samples added and verified: ${todo.map((x) => x.plugId).join(", ")}`);
        return { installed: todo.map((x) => x.plugId), skipped };
      });
    });
  }

  /**
   * Remove samples installEngineSamples added: their plugs and, with them, their packs (the OP-Z deletes a removed
   * plug's sample file). Refused for any other plug and for a plug in a slot (take it out of its slots first).
   * Verified in plugs.json.
   */
  removeEngineSamples(plugIds: readonly number[], options: { onProgress?: ProgressFn } = {}): Promise<number[]> {
    return this.exclusive(async () => {
      const refusals: string[] = [];
      const ids = [...new Set(plugIds)];
      for (const id of ids) if (!isSamplePlugId(id)) refusals.push(`plug ${id} is not a sample plug`);
      if (refusals.length) {
        throw new OpzRefusedError(`Can't remove: ${refusals.join("; ")}. ${NOTHING_CHANGED}`, { details: refusals });
      }
      return this.session(async (s) => {
        const progress = options.onProgress;
        const current = await this.settings(s, progress);
        const todo: number[] = [];
        for (const id of ids) {
          const plug = current.plugsFile.plugs.find((p) => p.id === id);
          if (plug === undefined) continue;
          if (!isZoonSamplePlug(plug)) refusals.push(`plug ${id} on your OP-Z is not a sample zoon added`);
          else if (assignments(current.slotMap, id).length) {
            const cells = assignments(current.slotMap, id).map((c) => `${trackLabel(c.track)} ${c.slot}`);
            refusals.push(`plug ${id} is in a slot (${cells.join(", ")}): take it out first`);
          } else todo.push(id);
        }
        if (refusals.length) {
          throw new OpzRefusedError(`Can't remove: ${refusals.join("; ")}. ${NOTHING_CHANGED}`, { details: refusals });
        }
        if (!todo.length) {
          this.log("samples: none on the OP-Z");
          return [];
        }
        this.log(`plan: remove sample plugs ${todo.join(", ")}`);
        await this.send(s, [], todo, progress, "remove");
        const after = await this.confirm(
          () => this.settings(s, progress, "verify", true),
          "The removal was sent to your OP-Z, but it could not be checked that it took it.",
        );
        const left = todo.filter((id) => after.plugsFile.plugs.some((p) => p.id === id));
        if (left.length) {
          throw new OpzVerifyError("Your OP-Z kept some of the samples. Try again; if it keeps failing, restart it.", {
            deviceChange: todo.length > left.length ? "partial" : "unknown",
            details: left.map((id) => `plug ${id} still there`),
          });
        }
        this.log(`samples removed and verified: ${todo.join(", ")}`);
        return todo;
      });
    });
  }

  /** Send a whitelisted text command (refused otherwise). No answer is expected. */
  async textCommand(command: TextCommand): Promise<void> {
    const message = textCommandFrame(command);
    return this.exclusive(async () => {
      this.transport.send(message);
      this.log(`text command: ${command}`);
    });
  }

  /** Wait for the running operation, then close the transport. */
  async close(): Promise<void> {
    if (this.closed) return;
    await this.chain;
    this.closed = true;
    this.transport.close?.();
  }
}

export function isOpzError(e: unknown): e is OpzError {
  return e instanceof OpzError;
}

/** The device build: bfin-elf-gcc into the engine's slot window, then the `.engine` LDR stream, verified. */

import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  blocksFromElf,
  ENGINE_CFLAGS,
  type EngineReport,
  genomeProblem,
  packBlocks,
  parseElf32,
  type SlotWindow,
  slotWindow,
  verifyEngine,
} from "@zoon/core";
import type { EngineDir } from "./engine-dir.ts";
import { hangTraps } from "./static-checks.ts";
import type { Toolchain } from "./toolchain.ts";
import { writeTweakHeader } from "./tweaks.ts";
import { paths, runOrThrow } from "./util.ts";

export const BFIN_CFLAGS = [
  "-std=c11",
  "-O2",
  "-Wall",
  "-Wextra",
  "-mcpu=bf592-none", // the classic Blackfin ISA without silicon-anomaly workarounds (the BF70x runs it)
  "-ffreestanding",
  "-fno-builtin",
  "-fno-common",
  "-fno-asynchronous-unwind-tables",
  "-ffunction-sections",
  "-fdata-sections",
];
export const BFIN_LDFLAGS = ["-nostdlib", "-nostartfiles", "-Wl,--gc-sections", "-Wl,--no-undefined"];

export interface SectionSizes {
  exports: number;
  text: number;
  rodata: number;
  data: number;
  bss: number;
}

export interface DeviceBuild {
  slot: number;
  window: SlotWindow;
  elf: string;
  engine: string;
  map: string;
  lst: string;
  sizes: SectionSizes;
  report: EngineReport;
  bytes: Uint8Array;
}

/** A `--define` for a diagnostic build: a C macro name, optionally `=` a plain value. */
export const DEFINE_RE = /^[A-Za-z_][A-Za-z0-9_]*(=[A-Za-z0-9_-]+)?$/;

/** Where measurement builds go (opz cycles, opz crashcheck): apart from `build/<name>.engine`, which the dev app
 * installs, so a variant (another slot, `--define`, the C references) never reaches an OP-Z by mistake. */
export const benchBuildDir = (e: EngineDir) => join(e.build, "bench", "engine");

/** Compile, link into the slot window, pack, verify and look for the hang trap. `slot` overrides plug.json
 * (templates); `defines` are passed to the compiler as -D (diagnostic builds); `outDir` (default `build/`, what the dev
 * app installs) gets the files. */
export function deviceBuild(
  e: EngineDir,
  tc: Toolchain,
  slotOverride?: number,
  defines: readonly string[] = [],
  outDir: string = e.build,
): DeviceBuild {
  for (const d of defines) if (!DEFINE_RE.test(d)) throw new Error(`--define ${d}: NAME or NAME=VALUE`);
  const slot = slotOverride ?? e.manifest.memoryslot;
  if (!Number.isInteger(slot)) throw new Error(`${e.dir}/plug.json: memoryslot is missing`);
  const window = slotWindow(slot);
  mkdirSync(outDir, { recursive: true });
  const ld = join(outDir, "engine.ld");
  writeFileSync(
    ld,
    readFileSync(paths().linkerScript, "utf8")
      .replaceAll("@BASE@", `0x${window.base.toString(16)}`)
      .replaceAll("@SIZE@", `0x${window.size.toString(16)}`),
  );
  if (!e.sources.length) throw new Error(`${e.dir} has no .c source`);
  const cflags = e.manifest.cflags ?? [];
  for (const f of cflags) {
    if (!ENGINE_CFLAGS.includes(f))
      throw new Error(`${e.dir}/plug.json: cflags: ${f} is not one of ${ENGINE_CFLAGS.join(", ")}`);
  }
  const gen = writeTweakHeader(e);
  const out = (ext: string) => join(outDir, `${e.name}.${ext}`);
  runOrThrow(
    tc.gcc,
    [
      ...BFIN_CFLAGS,
      ...cflags,
      "-I",
      paths().include,
      "-I",
      e.dir,
      "-I",
      gen,
      ...defines.map((d) => `-D${d}`),
      ...e.sources,
      ...BFIN_LDFLAGS,
      "-T",
      ld,
      `-Wl,-Map,${out("map")}`,
      "-o",
      out("elf"),
      "-lgcc",
    ],
    `bfin-elf-gcc (${e.name})`,
  );
  const listing = runOrThrow(tc.objdump, ["-d", "-t", out("elf")], "bfin-elf-objdump");
  writeFileSync(out("lst"), listing);

  const elf = parseElf32(new Uint8Array(readFileSync(out("elf"))));
  const bytes = packBlocks(blocksFromElf(elf));
  const verified = verifyEngine(bytes, { slot, kind: e.kind });
  /* the hang trap fails the build: no .engine to install (dev/docs/engines.md rule 11) */
  const problems = hangTraps(listing, window).map((f) => `hang trap in ${f.function} ${f.detail}`);
  /* a genome engine carries exactly one genome block for the install to fill (opz_genome.h), other engines none */
  const genome = genomeProblem(bytes, e.manifest.genome === true);
  if (genome) problems.push(`genome: ${genome}`);
  const report = problems.length ? { ...verified, ok: false, errors: [...verified.errors, ...problems] } : verified;
  const size = (name: string) =>
    elf.sections.filter((s) => s.name === name || s.name.startsWith(`${name}.`)).reduce((n, s) => n + s.size, 0);
  const sizes = {
    exports: size(".opz_exports"),
    text: size(".text"),
    rodata: size(".rodata"),
    data: size(".data"),
    bss: size(".bss"),
  };
  if (report.ok) writeFileSync(out("engine"), bytes);
  else rmSync(out("engine"), { force: true });
  return {
    slot,
    window,
    elf: out("elf"),
    engine: out("engine"),
    map: out("map"),
    lst: out("lst"),
    sizes,
    report,
    bytes,
  };
}

/** Is build/<name>.engine older than the sources or the SDK headers? */
export function isStale(enginePath: string, newestSource: number): boolean {
  return statSync(enginePath).mtimeMs < newestSource;
}

export function formatReport(r: EngineReport): string {
  const lines: string[] = [];
  if (r.window) {
    lines.push(
      `slot     ${r.slot} (${r.window.classKb} KB${r.slotInferred ? ", inferred" : ""}), window 0x${r.window.base.toString(16)}–0x${(r.window.base + r.window.size).toString(16)}`,
    );
    lines.push(
      `usage    ${r.used} of ${r.window.size} bytes (${((100 * r.used) / r.window.size).toFixed(1)} %), ${r.window.size - r.used} free; payload ${r.payloadBytes}, bss ${r.fillBytes}`,
    );
  }
  lines.push(`blocks   ${r.blocks.length}, ${r.size} bytes`);
  if (r.exports.length) {
    lines.push(`exports  ${r.kind ?? "?"}: ${r.exports.map((x) => `${x.name}@0x${x.target.toString(16)}`).join(", ")}`);
  }
  for (const m of r.errors) lines.push(`ERROR    ${m}`);
  for (const m of r.warnings) lines.push(`warning  ${m}`);
  lines.push(`result   ${r.ok ? "PASS" : "FAIL"} (${r.errors.length} errors, ${r.warnings.length} warnings)`);
  return lines.join("\n");
}

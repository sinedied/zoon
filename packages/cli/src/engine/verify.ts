/**
 * `opz community verify`: the gate a community engine passes before it is published, what zoon-community's CI runs
 * on every contribution, with zoon's pushed main (the zoon step: whether this checkout is that main). Its identity (range, name, slot and plug id against both tables and every engine), its code
 * (what it may include, no native asm: the host simulator runs it on the machine that tests it), its release
 * (opz catalog's checks, an author, a changelog), then the device build, the simulator and goldens, the crash check,
 * the cycles, and its committed dist/ against a fresh build. Prints a summary for the pull request.
 */

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { engineNameProblem, slotClassOf, slotWindow } from "@zoon/core";
import { checkRelease } from "../commands/catalog.ts";
import { engineFolders, readAllAllocations, readAllocations } from "./allocations.ts";
import { type EngineDir, readJson } from "./engine-dir.ts";
import { engineRange, rangeProblems } from "./ranges.ts";
import { forVerification } from "./sdk.ts";
import { writeTweakHeader } from "./tweaks.ts";
import { exists, paths, ROOT, rel, UsageError } from "./util.ts";
import { buildWasm, distWasmPath, pinnedWasiSdk, playerLinks, wasmPath, wasmToolchain } from "./wasm.ts";

export type VerifyStatus = "ok" | "fail" | "warn" | "skip";

export interface VerifyStep {
  step: string;
  status: VerifyStatus;
  detail: string;
}

export interface VerifySummary {
  /** zoon's commit verify ran with. */
  zoon?: string;
  sdkVersion?: number;
  slot: number;
  classKb: number;
  plugId: number;
  version: number;
  author?: string;
  /** Bytes of the slot window the device build uses, and the window's size. */
  usage?: { used: number; window: number };
  /** dist/<name>.engine's size. */
  binary?: number;
  /** Cycles per sample: the costliest case's mean and its worst block. */
  cpu?: { mean: number; worst: number; verdict: string; perVoice: boolean };
  /** The status table's CPU text. */
  cpuText?: string;
  crashcheck?: { errors: number; warnings: number };
}

export interface VerifyReport {
  name: string;
  dir: string;
  ok: boolean;
  steps: VerifyStep[];
  summary: VerifySummary;
}

export interface VerifyOptions {
  /** Skip the steps that need the Blackfin toolchain (identity, code and release only). */
  device?: boolean;
  /** Fewer blocks per crashcheck and cycles case. */
  quick?: boolean;
  toolchain?: string;
  root?: string;
  /** Fetch zoon's origin main before comparing (default: outside CI, which checks that main out itself). */
  fetch?: boolean;
}

/** The SDK headers and the freestanding C headers an engine may include, besides its own files. */
const SYSTEM_HEADERS = new Set(["stdint.h", "stddef.h", "stdbool.h", "limits.h"]);
const SDK_HEADER = /^opz_[a-z]+\.h$/;
const INCLUDE = /^\s*#\s*include\s*([<"])([^>"]+)[>"]/gm;
/** What may sit in an engine folder (build/ aside). */
const ALLOWED_FILE =
  /^(plug\.json|presets\.json|README\.md|CHANGELOG\.md|icon\.svg|[\w-]+\.[ch]|tests\/[\w-]+\.scn|tests\/golden\/[\w-]+\.sha256)$/;

function walk(dir: string, base = dir): string[] {
  return readdirSync(dir).flatMap((f) => {
    const path = join(dir, f);
    if (statSync(path).isDirectory()) return f === "build" && dir === base ? [] : walk(path, base);
    return [relative(base, path).split(sep).join("/")];
  });
}

/** Every other engine's slot and plug id: both tables' rows and every engine folder's plug.json. */
function otherEngines(name: string, root: string): { name: string; slot: number; plugId: number | null }[] {
  const rows = readAllAllocations(root).map((a) => ({ name: a.engine, slot: a.slot, plugId: a.plugId }));
  const folders = engineFolders(root).map((dir) => {
    const m = readJson(join(dir, "plug.json")) as { name?: string; memoryslot?: number; plug?: { id?: number } };
    return { name: m.name ?? basename(dir), slot: m.memoryslot ?? -1, plugId: m.plug?.id ?? null };
  });
  return [...rows, ...folders].filter((o) => o.name !== name);
}

/** Its slot, plug id and name: in the community's range, recorded for it, used by nothing else. */
export function identityProblems(e: EngineDir, root = ROOT): string[] {
  const problems: string[] = [];
  const m = e.manifest;
  if (engineRange(e.dir, root) !== "community") {
    return ["not a community engine: it lives outside community/engines/ (opz community move turns one into it)"];
  }
  if (basename(e.dir) !== m.name) problems.push(`its folder is ${basename(e.dir)}, its plug.json name ${m.name}`);
  const name = engineNameProblem(m.name);
  if (name) problems.push(name);
  problems.push(...rangeProblems(m, "community"));
  if (readAllocations(root, "zoon").some((a) => a.engine === m.name)) {
    problems.push(`${m.name} is the name of one of zoon's engines (dev/sdk/memory-slots.md)`);
  }
  const own = readAllocations(root, "community").filter((a) => a.engine === m.name && !a.status.startsWith("retired"));
  if (own.length !== 1)
    problems.push(`${own.length ? "more than one row" : "no row"} for ${m.name} in community/memory-slots.md`);
  else {
    if (own[0]!.slot !== m.memoryslot)
      problems.push(`community/memory-slots.md has it in slot ${own[0]!.slot}, plug.json ${m.memoryslot}`);
    if (own[0]!.plugId !== m.plug.id)
      problems.push(`community/memory-slots.md has plug id ${own[0]!.plugId}, plug.json ${m.plug.id}`);
  }
  const others = otherEngines(m.name, root);
  const slotOwners = [...new Set(others.filter((o) => o.slot === m.memoryslot).map((o) => o.name))];
  const idOwners = [...new Set(others.filter((o) => o.plugId === m.plug.id).map((o) => o.name))];
  if (slotOwners.length)
    problems.push(`memory slot ${m.memoryslot} is ${slotOwners.join(", ")}'s: opz community move --slot`);
  if (idOwners.length) problems.push(`plug id ${m.plug.id} is ${idOwners.join(", ")}'s`);
  return problems;
}

/**
 * What its code may reach: the SDK's headers, the freestanding C headers and its own files only, no inline asm the
 * host would run (its Blackfin asm sits in `#if defined(__bfin__)`, which the host build never compiles), and no
 * file an engine has no use for. The host build's link check refuses any symbol it would import (dev/sim/Makefile).
 */
export function codeProblems(e: EngineDir): string[] {
  const problems: string[] = [];
  const files = walk(e.dir);
  for (const f of files) {
    const dist = f === `dist/${e.name}.engine` || f === `dist/${e.name}.wasm`;
    if (!dist && !ALLOWED_FILE.test(f)) problems.push(`${f}: no file of that kind in an engine folder`);
  }
  const sources = files.filter((f) => /\.[ch]$/.test(f) && !f.includes("/"));
  for (const f of sources) {
    const text = readFileSync(join(e.dir, f), "utf8");
    for (const [, open, header] of text.matchAll(INCLUDE)) {
      const ok = SDK_HEADER.test(header!) || SYSTEM_HEADERS.has(header!) || (open === '"' && sources.includes(header!));
      if (!ok)
        problems.push(
          `${f}: #include ${open}${header}${open === "<" ? ">" : '"'} (only opz_*.h, ${[...SYSTEM_HEADERS].join(", ")} and the engine's own files)`,
        );
    }
  }
  const gen = writeTweakHeader(e);
  for (const f of sources.filter((s) => s.endsWith(".c"))) {
    const cc = process.env.CC || "cc";
    const r = spawnSync(
      cc,
      ["-E", "-P", "-std=c11", "-ffreestanding", "-I", e.sdk.include, "-I", e.dir, "-I", gen, join(e.dir, f)],
      { encoding: "utf8", maxBuffer: 1 << 26 },
    );
    if (r.status !== 0) {
      problems.push(`${f}: the host's preprocessor failed: ${(r.stderr || String(r.error)).trim().split("\n")[0]}`);
      continue;
    }
    // an empty template is a compiler barrier (asm volatile("" ::: "memory")): no instruction runs
    const barrier = /\b(?:__asm__|__asm|asm)\b(?:\s*(?:volatile|__volatile__))?\s*\(\s*""\s*:/g;
    if (/\b(?:__asm__|__asm|asm)\b/.test(r.stdout.replace(barrier, ""))) {
      problems.push(`${f}: inline asm outside #if defined(__bfin__) (the host simulator would run it)`);
    }
  }
  return problems;
}

interface Run {
  code: number;
  json: Record<string, unknown> | null;
  text: string;
}

/** All verification subprocesses resolve the same engine's pin, not the development SDK. */
function opz(args: string[], root: string): Run {
  const r = spawnSync(process.execPath, [join(root, "packages/cli/src/cli.ts"), ...args, "--release-sdk", "--json"], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    cwd: root,
  });
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(r.stdout) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { code: r.status ?? 1, json, text: `${r.stdout}\n${r.stderr}`.trim() };
}

const TOOLCHAIN_MISSING = 3;

/** What can change verify's outcome in zoon: its CLI, core, SDK, simulator and toolchains. */
const VERIFY_PATHS = ["packages/cli", "packages/core", "dev/sdk", "dev/sim", "dev/toolchain"];

/**
 * zoon itself against the main CI verifies with (origin/main): commits there or here, or uncommitted edits, that touch
 * what verify runs. A warning: a pass on a zoon that isn't CI's says nothing of CI's.
 */
export function zoonStep(root = ROOT, fetch = !process.env.CI): { step: VerifyStep; commit?: string } {
  const git = (...args: string[]) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8", timeout: 30_000 });
  const head = git("rev-parse", "--short", "HEAD");
  if (head.status !== 0) return { step: { step: "zoon", status: "skip", detail: "not a git checkout" } };
  const commit = head.stdout.trim();
  const fetched = !fetch || git("fetch", "--quiet", "origin", "main").status === 0;
  if (git("rev-parse", "--verify", "--quiet", "origin/main").status !== 0)
    return { step: { step: "zoon", status: "skip", detail: `${commit}, no origin/main to compare with` }, commit };
  const count = (range: string) => Number(git("rev-list", "--count", range, "--", ...VERIFY_PATHS).stdout.trim()) || 0;
  const ahead = count("origin/main..HEAD");
  const behind = count("HEAD..origin/main");
  const dirty = git("status", "--porcelain", "--", ...VERIFY_PATHS)
    .stdout.split("\n")
    .filter(Boolean).length;
  const what = "to its CLI, SDK or simulator";
  const problems = [
    ...(ahead ? [`${ahead} commit(s) ${what} origin/main lacks: CI verifies with the pushed main, push zoon`] : []),
    ...(behind ? [`${behind} commit(s) ${what} behind origin/main, which CI verifies with: git pull`] : []),
    ...(dirty ? [`${dirty} uncommitted change(s) ${what}, which CI doesn't have`] : []),
  ];
  const note = fetched ? [] : ["not fetched: compared with the last fetched origin/main"];
  const detail = [...(problems.length ? problems : [`${commit}, as origin/main`]), ...note].join("\n");
  return { step: { step: "zoon", status: problems.length ? "warn" : "ok", detail }, commit };
}

/** Verifies one community engine. */
export function verifyEngine(engine: EngineDir, opts: VerifyOptions = {}): VerifyReport {
  const root = opts.root ?? ROOT;
  const device = opts.device ?? true;
  const steps: VerifyStep[] = [];
  const add = (step: string, problems: string[], warnings: string[] = [], ok = "") =>
    steps.push({
      step,
      status: problems.length ? "fail" : warnings.length ? "warn" : "ok",
      detail: [...problems, ...warnings.map((w) => `warning: ${w}`)].join("\n") || ok,
    });
  const m = engine.manifest;
  const zoon = zoonStep(root, opts.fetch);
  steps.push(zoon.step);
  const summary: VerifySummary = {
    ...(zoon.commit ? { zoon: zoon.commit } : {}),
    slot: m.memoryslot,
    classKb: slotClassOf(m.memoryslot),
    plugId: m.plug.id,
    version: m.plug.version,
    ...(m.author ? { author: m.author } : {}),
  };
  const ident = identityProblems(engine, root);
  add("identity", ident, [], `slot ${m.memoryslot} (${summary.classKb} KB), plug id ${m.plug.id}, ${m.name}`);
  const failed = { name: engine.name, dir: engine.dir, ok: false, steps, summary };
  if (ident[0]?.startsWith("not a community engine")) return failed;
  let e: EngineDir;
  try {
    e = forVerification(engine, root);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    add("sdk", [err.message]);
    return failed;
  }
  summary.sdkVersion = m.sdk_version;
  add("sdk", [], [], `release SDK ${m.sdk_version}`);
  add("code", codeProblems(e), [], "SDK headers and its own files, no host asm");

  const tc = opts.toolchain ? ["--toolchain", opts.toolchain] : [];
  const dir = rel(e.dir);
  if (device) {
    const b = opz(["build", dir, ...tc], root);
    if (b.code === TOOLCHAIN_MISSING) {
      steps.push({ step: "build", status: "fail", detail: "no Blackfin toolchain: dev/toolchain/setup.sh" });
    } else if (b.code !== 0 || !b.json) {
      steps.push({ step: "build", status: "fail", detail: b.text.split("\n").slice(-12).join("\n") });
    } else {
      const sizes = b.json.sizes as Record<string, number>;
      const used = Object.values(sizes).reduce((n, x) => n + x, 0);
      summary.usage = { used, window: slotWindow(m.memoryslot).size };
      steps.push({
        step: "build",
        status: "ok",
        detail: `${used} of ${summary.usage.window} bytes of slot ${m.memoryslot}`,
      });
    }
  }

  const release = checkRelease(e);
  const releaseProblems = release.problems.filter((p) => device || !/build\/|opz build/.test(p));
  const changelog = exists(join(e.dir, "CHANGELOG.md"))
    ? []
    : ["no CHANGELOG.md (a line per plug.version, from its first OP-Z test)"];
  add("release", [...releaseProblems, ...changelog], release.warnings, "doc, icon, README, presets, status row");
  const row = readStatusCpu(e.name, root);
  if (row) summary.cpuText = row;

  const c = opz(["check", dir, "--no-device"], root);
  const checkSteps = ((c.json?.engines as { steps: VerifyStep[] }[] | undefined)?.[0]?.steps ?? []).filter(
    (s) => s.status === "fail",
  );
  add(
    "check",
    c.json ? checkSteps.map((s) => `${s.step}: ${s.detail}`) : [c.text.slice(-2000)],
    [],
    "manifest, simulator, goldens",
  );

  if (device && steps.find((s) => s.step === "build")?.status === "ok") {
    const built = readFileSync(join(e.build, `${e.name}.engine`));
    const distFile = join(e.dir, "dist", `${e.name}.engine`);
    if (!exists(distFile)) add("dist", [`no dist/${e.name}.engine: opz catalog ${dir}`]);
    else {
      const dist = readFileSync(distFile);
      summary.binary = dist.length;
      add(
        "dist",
        dist.equals(built)
          ? []
          : [
              `dist/${e.name}.engine differs from a fresh build with SDK ${m.sdk_version}. Check the release source and sdk_version before publishing an update.`,
            ],
        [],
        `dist/${e.name}.engine is a fresh build's, byte for byte`,
      );
    }
    steps.push(wasmStep(e, root));

    const cc = opz(["crashcheck", dir, ...(opts.quick ? [] : ["--full"]), ...tc], root);
    const errors = Number(cc.json?.errors ?? Number.NaN);
    const warnings = Number(cc.json?.warnings ?? 0);
    if (Number.isFinite(errors)) summary.crashcheck = { errors, warnings };
    add(
      "crashcheck",
      cc.code === 0 && errors === 0
        ? []
        : [cc.json ? `${errors} errors (opz crashcheck ${dir} --full --release-sdk)` : cc.text.slice(-2000)],
      warnings ? [`${warnings} warnings`] : [],
      `0 errors, ${warnings} warnings`,
    );

    const cy = opz(["cycles", dir, ...(opts.quick ? ["--quick"] : []), ...tc], root);
    if (cy.json) {
      summary.cpu = {
        mean: Number(cy.json.worstMean),
        worst: Number(cy.json.worstMax),
        verdict: String(cy.json.verdict),
        perVoice: e.kind !== "fx",
      };
    }
    const figures = summary.cpu
      ? `worst case ${summary.cpu.mean} per sample, worst block ${summary.cpu.worst} (${summary.cpu.verdict})`
      : "";
    steps.push({
      step: "cycles",
      status: cy.code !== 0 ? "fail" : summary.cpu?.verdict === "tight" ? "warn" : "ok",
      detail:
        cy.code !== 0
          ? cy.json
            ? `${figures}: over its budget or crashed (opz cycles ${dir} --release-sdk)`
            : cy.text.slice(-2000)
          : summary.cpu?.verdict === "tight"
            ? `${figures}: little headroom`
            : figures,
    });

    const loops = spawnSync(
      process.execPath,
      [join(root, ".agents/skills/opz-engine/scripts/loops.ts"), join(e.build, `${e.name}.elf`)],
      {
        encoding: "utf8",
        env: { ...process.env, ...(opts.toolchain ? { OPZ_BFIN_TOOLCHAIN: opts.toolchain } : {}) },
      },
    );
    const listed = (loops.stdout || "").trim();
    steps.push({
      step: "loops",
      status: loops.status === 0 && !/store beside another access/.test(listed) ? "ok" : "warn",
      detail:
        loops.status !== 0
          ? loops.stderr || "loop inspection failed"
          : listed
            ? `review each (stores beside another access, loops with a multiply):\n${listed}`
            : "nothing to review",
    });
  } else if (!device) {
    for (const step of ["dist", "crashcheck", "cycles", "loops"])
      steps.push({ step, status: "skip", detail: "--no-device" });
  }
  return { name: e.name, dir: e.dir, ok: steps.every((s) => s.status !== "fail"), steps, summary };
}

/**
 * dist/<name>.wasm against a fresh build: only a warning (the page's player, in the browser's sandbox). Its bytes depend
 * on the WebAssembly toolchain: CI's pinned wasi-sdk (dev/toolchain/wasi-sdk.sh) is the reference, so a match with
 * another toolchain is a warning too. The committed file is left as it was.
 */
function wasmStep(e: EngineDir, root: string): VerifyStep {
  const file = distWasmPath(e);
  if (!exists(file))
    return { step: "wasm", status: "fail", detail: `no dist/${e.name}.wasm: opz catalog ${rel(e.dir)}` };
  const pin = pinnedWasiSdk(root);
  const reference = pin ? `wasi-sdk ${pin}` : "CI's wasi-sdk";
  const tc = wasmToolchain(root);
  const pinned = !!pin && tc?.wasiSdk === pin;
  const before = readFileSync(file);
  let detail = `dist/${e.name}.wasm is a fresh build's with ${tc?.name ?? "this toolchain"}, byte for byte`;
  let status: VerifyStatus = "ok";
  try {
    const links = playerLinks(e);
    const b = buildWasm(e, wasmPath(e, links), links);
    if (!b.ok)
      return { step: "wasm", status: "warn", detail: `no fresh build to compare: ${b.log.split("\n").at(-1)}` };
    const same = readFileSync(b.wasm).equals(before);
    if (!pinned) {
      status = "warn";
      detail =
        `dist/${e.name}.wasm ${same ? "matches" : "differs from"} a fresh build with ${tc?.name ?? "an unknown toolchain"}, not CI's ` +
        `${reference}: install it (dev/toolchain/wasi-sdk.sh), then opz catalog ${rel(e.dir)}`;
    } else if (!same) {
      status = "warn";
      detail = `dist/${e.name}.wasm differs with ${reference} and the current player host. Check host and linked source changes.`;
    }
  } catch (err) {
    status = "warn";
    detail = `no fresh build to compare: ${(err as Error).message}`;
  }
  return { step: "wasm", status, detail };
}

/** The CPU text of the engine's row in community/engines/README.md. */
function readStatusCpu(name: string, root: string): string | undefined {
  const file = paths(root).communityStatusTable;
  if (!exists(file)) return undefined;
  const line = readFileSync(file, "utf8")
    .split("\n")
    .find((l) => l.startsWith("|") && l.split("|")[1]?.trim().replace(/`/g, "") === name);
  return line?.split("|")[4]?.trim() || undefined;
}

/** The summary a contribution's pull request carries. */
export function markdown(r: VerifyReport): string {
  const s = r.summary;
  const rows: [string, string][] = [
    ["Engine", `\`${r.name}\`${s.author ? ` by @${s.author}` : ""}`],
    ...(s.zoon ? [["Verified with zoon", `\`${s.zoon}\``] as [string, string]] : []),
    ...(s.sdkVersion !== undefined ? [["Release SDK", String(s.sdkVersion)] as [string, string]] : []),
    ["Version", String(s.version)],
    ["Memory slot", `${s.slot} (${s.classKb} KB)`],
    ["Plug id", String(s.plugId)],
  ];
  if (s.usage)
    rows.push([
      "Slot use",
      `${s.usage.used} of ${s.usage.window} bytes (${((100 * s.usage.used) / s.usage.window).toFixed(1)} %)`,
    ]);
  if (s.binary !== undefined) rows.push(["Binary", `${s.binary} bytes`]);
  if (s.cpu)
    rows.push([
      "CPU (opz cycles)",
      `${s.cpu.mean} per sample in its costliest case, worst block ${s.cpu.worst} (${s.cpu.verdict})`,
    ]);
  if (s.cpuText) rows.push(["CPU (status table)", s.cpuText]);
  if (s.crashcheck) rows.push(["Crash check", `${s.crashcheck.errors} errors, ${s.crashcheck.warnings} warnings`]);
  const mark: Record<VerifyStatus, string> = { ok: "✅", fail: "❌", warn: "⚠️", skip: "➖" };
  const issues = r.steps.filter((x) => x.status === "fail" || x.status === "warn");
  return [
    "| | |",
    "|---|---|",
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
    "",
    `\`opz community verify\`: ${r.steps.map((x) => `${mark[x.status]} ${x.step}`).join(" · ")}`,
    ...issues.flatMap((x) => [
      "",
      `<details><summary>${mark[x.status]} ${x.step}</summary>`,
      "",
      "```text",
      x.detail,
      "```",
      "",
      "</details>",
    ]),
  ].join("\n");
}

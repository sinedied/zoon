/**
 * The engines tab's state and steps: the check (update mode, the console over Web Serial), the staging (normal mode,
 * the file service over Web MIDI) and the cleanup (update mode again). The plan is kept in this browser between the
 * steps, since the OP-Z restarts between them.
 */

import { listPorts, openPort as openMidiPort, requestMidi } from "@zoon/app/services/midi.ts";
import { Store } from "@zoon/app/state/store.ts";
import { Opz, type Progress } from "@zoon/core";
import { type EngineCheck, engineCheck } from "@zoon/core/firmware/check.ts";
import { cleanupProblem, type EngineClean, engineClean } from "@zoon/core/firmware/clean.ts";
import type { SerialLink } from "@zoon/core/firmware/device.ts";
import { type CleanupPlan, loadPlan, storePlan } from "@zoon/core/firmware/engines.ts";
import { engineCheckZip, engineCleanZip } from "@zoon/core/firmware/engines-zip.ts";
import { type StageResult, stageCleanup } from "@zoon/core/firmware/stage.ts";
import { BUILD, type LinkState } from "./run.ts";
import { opzOsRunning } from "./services/os-port.ts";
import { openLink, requestOpzPort } from "./services/serial.ts";
import { keepAwake } from "./services/wake.ts";

export type Step = "check" | "stage" | "clean";

export interface KeptPlan {
  plan: CleanupPlan;
  serial: string | null;
  createdAt: string;
  /** When the staging step put its files on the OP-Z. */
  stagedAt: string | null;
}

export interface EnginesState {
  serialSupported: boolean;
  midiSupported: boolean;
  /** The step running, or null. */
  busy: Step | null;
  link: LinkState;
  /** The running step's progress, 0 to 1. */
  progress: number;
  file: string | null;
  check: EngineCheck | null;
  checkZip: { name: string; blob: Blob } | null;
  plan: KeptPlan | null;
  stage: StageResult | null;
  clean: EngineClean | null;
  cleanZip: { name: string; blob: Blob } | null;
  error: { step: Step; message: string } | null;
  /** `?experimental` in the address: the cleanup runs before its console commands are proven on a unit. */
  experimental: boolean;
}

const PLAN_KEY = "zoon-recovery-engine-plan";
const OS_RUNNING = "The OP-Z is running its OS: switch it off, then on while holding screen.";
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const engines = new Store<EnginesState>({
  serialSupported: globalThis.isSecureContext && Boolean(navigator.serial),
  midiSupported: globalThis.isSecureContext && typeof navigator.requestMIDIAccess === "function",
  busy: null,
  link: "away",
  progress: 0,
  file: null,
  check: null,
  checkZip: null,
  plan: null,
  stage: null,
  clean: null,
  cleanZip: null,
  error: null,
  experimental: new URLSearchParams(location.search).has("experimental"),
});

/** The plan kept from an earlier visit, if any. */
export async function restorePlan(): Promise<void> {
  const raw = localStorage.getItem(PLAN_KEY);
  if (!raw) return;
  try {
    const kept = JSON.parse(raw) as { plan: string; stagedAt: string | null };
    const loaded = await loadPlan(kept.plan);
    engines.set({ plan: { ...loaded, stagedAt: kept.stagedAt } });
  } catch {
    localStorage.removeItem(PLAN_KEY);
  }
}

function keepPlan(plan: KeptPlan | null): void {
  if (!plan) {
    localStorage.removeItem(PLAN_KEY);
    return;
  }
  const stored = storePlan(plan.plan, { createdAt: new Date(plan.createdAt), serial: plan.serial });
  localStorage.setItem(PLAN_KEY, JSON.stringify({ plan: JSON.stringify(stored), stagedAt: plan.stagedAt }));
}

/** The console's port, picked in the browser's chooser; null when it was closed. Refused while the OS runs. */
async function openConsole(): Promise<SerialLink | null> {
  const port = await requestOpzPort();
  if (!port) return null;
  engines.set({ link: "connecting" });
  if (await opzOsRunning()) throw new Error(OS_RUNNING);
  return openLink(port);
}

function failed(step: Step, e: unknown): void {
  engines.set({ busy: null, link: "error", error: { step, message: message(e) } });
}

const meta = (tool: string) => ({
  createdAt: new Date(),
  tool,
  build: BUILD,
  browser: navigator.userAgent,
});

export async function check(): Promise<void> {
  engines.set({ busy: "check", error: null, progress: 0, file: null });
  let link: SerialLink | null;
  try {
    link = await openConsole();
  } catch (e) {
    failed("check", e);
    return;
  }
  if (!link) {
    engines.set({ busy: null, link: "away" });
    return;
  }
  engines.set({ link: "connected", check: null, checkZip: null, stage: null, clean: null, cleanZip: null });
  const awake = keepAwake();
  let c: EngineCheck;
  try {
    c = await engineCheck({
      link,
      zoonEngines: new Set(__ZOON_ENGINES__),
      onProgress: (p) => engines.set({ progress: p.value, file: p.file ?? null }),
    });
  } finally {
    awake();
    await link.close();
  }
  const { name, zip } = engineCheckZip(c, meta("zoon recovery: engine check"));
  const r = c.report;
  const plan: KeptPlan | null =
    r && !r.refusals.length && (r.plan.edits.length || r.plan.deletes.length)
      ? { plan: r.plan, serial: c.serial, createdAt: new Date().toISOString(), stagedAt: null }
      : null;
  keepPlan(plan);
  engines.set({
    busy: null,
    link: c.error ? "error" : "away",
    check: c,
    checkZip: { name, blob: new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" }) },
    plan,
    error: c.error ? { step: "check", message: c.error } : null,
  });
}

export async function stage(): Promise<void> {
  const kept = engines.value.plan;
  if (!kept) return;
  engines.set({ busy: "stage", error: null, progress: 0, file: null });
  let close: (() => void) | null = null;
  try {
    const access = await requestMidi();
    const pair = listPorts(access).find((p) => p.isOpz);
    if (!pair) throw new Error("No OP-Z MIDI port: switch the OP-Z on normally and plug it into this computer.");
    engines.set({ link: "connecting" });
    const link = await openMidiPort(access, pair);
    close = () => link.close();
    const opz = new Opz(link.transport);
    engines.set({ link: "connected" });
    const result = await stageCleanup(opz, kept.plan, kept.serial, (p: Progress) =>
      engines.set({ progress: p.total ? p.done / p.total : 0, file: p.file ?? null }),
    );
    await opz.close().catch(() => {});
    const plan = { ...kept, stagedAt: new Date().toISOString() };
    keepPlan(plan);
    engines.set({ busy: null, link: "away", stage: result, plan });
  } catch (e) {
    failed("stage", e);
  } finally {
    close?.();
  }
}

export async function clean(): Promise<void> {
  const kept = engines.value.plan;
  if (!kept) return;
  const refused = cleanupProblem(kept.plan, engines.value.experimental);
  if (refused) {
    engines.set({ error: { step: "clean", message: refused } });
    return;
  }
  engines.set({ busy: "clean", error: null, progress: 0, file: null });
  let link: SerialLink | null;
  try {
    link = await openConsole();
  } catch (e) {
    failed("clean", e);
    return;
  }
  if (!link) {
    engines.set({ busy: null, link: "away" });
    return;
  }
  engines.set({ link: "connected", clean: null, cleanZip: null });
  const awake = keepAwake();
  let c: EngineClean;
  try {
    c = await engineClean({
      link,
      plan: kept.plan,
      serial: kept.serial,
      experimental: engines.value.experimental,
      onProgress: (p) => engines.set({ progress: p.value, file: p.step }),
    });
  } finally {
    awake();
    await link.close();
  }
  const { name, zip } = engineCleanZip(c, meta("zoon recovery: engine cleanup"));
  if (!c.error) keepPlan(null);
  engines.set({
    busy: null,
    link: c.error ? "error" : "away",
    clean: c,
    cleanZip: { name, blob: new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" }) },
    plan: c.error ? kept : null,
    error: c.error ? { step: "clean", message: c.error.message } : null,
  });
}

export function download(file: { name: string; blob: Blob }): void {
  const url = URL.createObjectURL(file.blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${file.name}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Forgets the plan kept in this browser. */
export function forgetPlan(): void {
  keepPlan(null);
  engines.set({ plan: null, stage: null, error: null });
}

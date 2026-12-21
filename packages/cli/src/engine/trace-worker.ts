/**
 * One simulator of the trace audit (`opz crashcheck --trace`), in a worker thread: it runs bfin-elf-run with its
 * trace on and feeds the trace (stderr, tens of millions of lines) into its own audit, so each simulator's stream is
 * parsed on its own core. Posts back the run's exit code, its output (the driver's lines) and the audit's report.
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { parentPort, workerData } from "node:worker_threads";
import { traceAudit } from "./trace-audit.ts";

export interface TraceJob {
  run: string;
  args: string[];
  listing: string;
  window: { base: number; size: number };
}

const job = workerData as TraceJob;
const audit = traceAudit(job.listing, job.window);
const child = spawn(job.run, job.args, { stdio: ["ignore", "pipe", "pipe"] });
const out: string[] = [];
const err: string[] = [];
let rest = "";
child.stdout.setEncoding("utf8").on("data", (d: string) => out.push(d));
child.stderr.setEncoding("latin1").on("data", (d: string) => {
  const s = rest + d;
  let i = 0;
  for (let j = s.indexOf("\n"); j >= 0; j = s.indexOf("\n", i)) {
    const line = s.slice(i, j);
    if (line.startsWith("insn:") || line.startsWith("reg:")) audit.line(line);
    else if (err.length < 200) err.push(line);
    i = j + 1;
  }
  rest = s.slice(i);
});
const [code] = await once(child, "close");
parentPort!.postMessage({
  code: (code as number | null) ?? 1,
  stdout: out.join(""),
  stderr: err.join("\n"),
  report: audit.finish(),
});

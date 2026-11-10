import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { audioInputs, midiOutputs, openMidiOutput, pickAudio, pickPort, startCapture } from "../ab/devices.ts";
import { type MidiLink, MidiSender } from "../ab/midi.ts";
import { projectReference } from "../ab/project.ts";
import { compareRun } from "../ab/report.ts";
import {
  type AbSequence,
  cues,
  DEFAULT_REFERENCE,
  type ReferenceState,
  SEQUENCES,
  segmentLine,
  sequence,
  toScenario,
} from "../ab/sequences.ts";
import { snapshot } from "../ab/snapshot.ts";
import type { Command } from "../command.ts";
import { loadEngine, rel } from "../engine/engine-dir.ts";
import { buildEngineForSim, runScenario } from "../engine/sim.ts";
import { EXIT, exists, guard, parse, ROOT, UsageError } from "../engine/util.ts";

const usage = `usage: opz ab devices
       opz ab list
       opz ab snapshot [--midi NAME] [--out DIR]
       opz ab run <sequence> [--project FILE] [--pattern N] [--mixer D,S,P,M] [--dry-run] [--midi NAME] [--audio NAME]
                  [--engine DIR] [--out DIR]
       opz ab compare <run-dir> [--engine DIR]

Hardware A/B (dev/docs/open-questions.md): play a scripted sequence on an OP-Z over USB-MIDI, record its USB
audio, render the same sequence in opzsim with the OS chain, and compare (levels, bands, pitch, balance, decay)
in a markdown report with plots.

  devices          list MIDI outputs and audio inputs (the OP-Z's are picked by name)
  list             the sequences, what they measure and which tracks' MIDI they need
  snapshot         read-only: the OP-Z's quick backup over the file service (active project, settings, the ten
                   projects) as an op-zoo backup zip the app restores from, plus each project file (--project)
  run              --dry-run (or no OP-Z): print every MIDI message and render the simulator's side only. Live:
                   record the OP-Z while sending the sequence (each segment printed as it starts; Ctrl-C stops
                   it and keeps the recording), then render and compare. stress: a hang repro for a synth on
                   the lead track, levels per segment and no checks (--engine the synth under test)
  compare          re-render the simulator's side of a run and rewrite its report

  --project FILE   the spare project's file from a fresh backup: tempo, mixer, FX and master bytes for the
                   simulator (else op-zoo's defaults: punch 0, FX2 fdn reverb)
  --pattern N      the project's pattern (default 1)
  --mixer D,S,P,M  the mixer as set on the OP-Z for the run (drum, synth, punch, master bytes), over the project's
  --midi NAME      the MIDI output whose name contains NAME (default OP-Z)
  --audio NAME     the audio input whose name contains NAME (default OP-Z)
  --engine DIR     the engine the simulator plays (default dev/test-engines/host_probe: a sine, or noise at P1 224; the
                   device's synth cancels out in the ratio measurements)
  --out DIR        the run folder (default dev/ab-runs/<time>-<sequence>/, git-ignored)

SAFETY: only note on/off, CC 1-16 (the parameter encoders), CC 123 and pitch bend can be encoded and sent
(dev/cli/src/ab/midi.ts); no SysEx, program change, clock or file service. Audio is input only. Run it on a spare
project with a fresh backup, MIDI-in enabled for the sequence's tracks.

exit: 0 done, 1 failed (device missing, capture or render failed), 2 usage`;

const RUNS = join(ROOT, "dev/ab-runs");

function stamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

/** Waits `ms`, or less when `signal` aborts. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((r) => {
    if (signal?.aborted) return r();
    const done = () => {
      clearTimeout(id);
      signal?.removeEventListener("abort", done);
      r();
    };
    const id = setTimeout(done, Math.max(0, ms));
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** A segment's start as a midi.log line. */
const markLine = (seq: AbSequence, t: number, segment: number) =>
  `${t.toFixed(3).padStart(8)} s  ${segmentLine(seq, segment)}`;

/** Sends the sequence in real time from `t0` (performance.now() ms), calling `mark` at each segment's start; all
 * notes off on every channel it used at the end, even after an error. Returns the time it stopped at when `signal`
 * aborted it, else null. */
async function play(
  seq: AbSequence,
  tx: MidiSender,
  t0: number,
  mark: (line: string) => void,
  signal?: AbortSignal,
): Promise<number | null> {
  try {
    for (const c of cues(seq)) {
      await sleep(t0 + c.t * 1000 - performance.now(), signal);
      if (signal?.aborted) return (performance.now() - t0) / 1000;
      if ("msg" in c) tx.send(c.msg, c.t);
      else mark(markLine(seq, c.t, c.segment));
    }
    return null;
  } finally {
    for (const ch of new Set(seq.events.map((e) => e.msg.channel)))
      if (ch <= 8) tx.send({ type: "allNotesOff", channel: ch });
  }
}

export interface RunInfo {
  sequence: string;
  title: string;
  started: string;
  live: boolean;
  midi?: string;
  audio?: string;
  project?: string;
  pattern: number;
  plugs?: Record<string, number>;
  warnings: string[];
  reference: ReferenceState;
  engine: string;
  leadIn: number;
  /** seconds into the sequence where a live run stopped early (Ctrl-C, or the recording ended) */
  stopped?: number;
}

function renderSim(dir: string, info: RunInfo): string {
  const e = loadEngine(info.engine);
  const dylib = buildEngineForSim(e);
  const scenario = join(dir, "scenario.scn");
  const r = runScenario(e, dylib, scenario, { out: join(dir, "sim.wav"), werror: false, timeoutMs: 600_000 });
  if (r.exit !== 0) throw new Error(`opzsim failed (exit ${r.exit}):\n${r.log.split("\n").slice(-8).join("\n")}`);
  return r.wav;
}

/** Renders the simulator's side; a run without checks (timeline) reports the recording alone when that fails. */
function renderForReport(dir: string, info: RunInfo, seq: AbSequence): void {
  try {
    renderSim(dir, info);
  } catch (e) {
    if (seq.analysis !== "timeline") throw e;
    const why = `no simulator render: ${(e as Error).message.split("\n")[0]}`;
    info.warnings.push(why);
    console.log(`warning: ${why}`);
  }
}

const json = (info: RunInfo) => `${JSON.stringify(info, null, 2)}\n`;

export default {
  summary: "A/B an OP-Z against the simulator: scripted MIDI, USB audio capture, a report",
  usage,
  run: (args) =>
    guard(usage, async () => {
      const { values, positionals } = parse(
        args,
        {
          project: { type: "string" },
          pattern: { type: "string" },
          mixer: { type: "string" },
          "dry-run": { type: "boolean" },
          midi: { type: "string" },
          audio: { type: "string" },
          engine: { type: "string" },
          out: { type: "string" },
        },
        2,
      );
      const [sub, arg] = positionals;
      if (sub === "devices") {
        const outs = await midiOutputs();
        console.log("MIDI outputs:");
        for (const n of outs) console.log(`  ${n}${/op-z/i.test(n) ? "   ← OP-Z" : ""}`);
        if (!outs.length) console.log("  none");
        console.log("audio inputs:");
        for (const d of audioInputs())
          console.log(`  [${d.index}] ${d.name}${/op-z/i.test(d.name) ? "   ← OP-Z" : ""}`);
        return EXIT.ok;
      }
      if (sub === "list") {
        for (const make of SEQUENCES) {
          const s = make();
          const tracks = s.tracks.map((t) => `ch ${t + 1}`).join(", ");
          console.log(
            `${s.id.padEnd(9)} ${s.seconds.toFixed(0).padStart(3)} s  ${s.title}  [${s.settles}; MIDI ${tracks}]`,
          );
        }
        return EXIT.ok;
      }
      if (sub === "snapshot") {
        const dir = resolve(values.out ?? join(RUNS, `${stamp()}-snapshot`));
        mkdirSync(dir, { recursive: true });
        console.log("reading the OP-Z (read-only quick backup)…");
        const s = await snapshot(values.midi, (l) => process.stderr.write(`${l}\n`));
        writeFileSync(join(dir, "opz-snapshot.zip"), s.zip);
        for (const [n, data] of s.projects) writeFileSync(join(dir, `project${String(n).padStart(2, "0")}.opz`), data);
        console.log(`snapshot of "${s.outPort}": ${rel(join(dir, "opz-snapshot.zip"))} and project01-10.opz`);
        return EXIT.ok;
      }
      if (sub === "compare") {
        if (!arg) throw new UsageError("missing <run-dir>");
        const dir = resolve(arg);
        const info = JSON.parse(readFileSync(join(dir, "run.json"), "utf8")) as RunInfo;
        if (values.engine) info.engine = resolve(values.engine);
        renderForReport(dir, info, sequence(info.sequence));
        const report = compareRun(dir, info);
        console.log(`report: ${rel(report)}`);
        return EXIT.ok;
      }
      if (sub !== "run") throw new UsageError(sub ? `unknown subcommand '${sub}'` : "missing subcommand");
      if (!arg) throw new UsageError("missing <sequence> (opz ab list)");
      const seq = sequence(arg);
      const pattern = values.pattern ? Number(values.pattern) : 1;
      if (!Number.isInteger(pattern) || pattern < 1 || pattern > 16) throw new UsageError("--pattern is 1–16");
      const info: RunInfo = {
        sequence: seq.id,
        title: seq.title,
        started: new Date().toISOString(),
        live: !values["dry-run"],
        pattern,
        warnings: [],
        reference: DEFAULT_REFERENCE,
        engine: resolve(values.engine ?? join(ROOT, "dev/test-engines/host_probe")),
        leadIn: 0,
      };
      if (values.project) {
        if (!exists(values.project)) throw new UsageError(`no project ${values.project}`);
        const p = projectReference(new Uint8Array(readFileSync(values.project)), pattern);
        Object.assign(info, { project: resolve(values.project), plugs: p.plugs, reference: p.reference });
        info.warnings.push(...p.warnings);
      } else info.warnings.push("no --project: the simulator uses op-zoo's defaults (punch 0, FX2 fdn reverb)");
      if (values.mixer) {
        const m = values.mixer.split(",").map(Number);
        if (m.length !== 4 || !m.every((b) => Number.isInteger(b) && b >= 0 && b <= 255))
          throw new UsageError("--mixer is four bytes: drum,synth,punch,master");
        info.reference = { ...info.reference, mixer: { drum: m[0]!, synth: m[1]!, punch: m[2]!, master: m[3]! } };
      }
      if (!exists(join(info.engine, "plug.json"))) throw new UsageError(`no engine in ${info.engine}`);

      const dir = resolve(values.out ?? join(RUNS, `${stamp()}-${seq.id}`));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "scenario.scn"), toScenario(seq, info.reference));
      for (const w of info.warnings) console.log(`warning: ${w}`);

      let link: MidiLink | null = null;
      if (info.live) {
        const outs = await midiOutputs();
        const port = outs[pickPort(outs, values.midi)]!;
        const input = pickAudio(audioInputs(), values.audio);
        const opened = await openMidiOutput(values.midi);
        link = opened.link;
        Object.assign(info, { midi: port, audio: input.name });
        writeFileSync(join(dir, "run.json"), json(info)); /* kept if the run is killed */
        console.log(`recording "${input.name}" and sending to "${port}" for ${seq.seconds.toFixed(1)} s…`);
        console.log("Ctrl-C stops the run (all notes off), keeps the recording and writes the report");
        const cap = startCapture(input, seq.seconds + 1.5, join(dir, "device.wav"));
        /* midi.log is written as the run goes, so a frozen OP-Z or a killed run leaves it complete to that point */
        const midiLog = openSync(join(dir, "midi.log"), "w");
        const write = (l: string) => writeSync(midiLog, `${l}\n`);
        const tx = new MidiSender(link, write);
        const stop = new AbortController();
        const onSigint = () => {
          console.log("stopping (Ctrl-C again quits at once)…");
          stop.abort();
        };
        process.once("SIGINT", onSigint);
        /* the capture may end early (OP-Z unplugged or off): stop playing, keep what was recorded */
        const capEnd = cap.done.then(
          () => null,
          (e: unknown) => {
            stop.abort();
            return e;
          },
        );
        try {
          await cap.started;
          await sleep(500, stop.signal);
          info.leadIn = 0.5;
          const stopped = await play(
            seq,
            tx,
            performance.now(),
            (line) => {
              write(line);
              console.log(line);
            },
            stop.signal,
          );
          if (stopped !== null) {
            info.stopped = stopped;
            cap.stop();
          }
          const capError = await capEnd;
          const warn = (w: string) => {
            info.warnings.push(w);
            console.log(`warning: ${w}`);
          };
          if (capError) {
            if (!exists(join(dir, "device.wav"))) throw capError;
            warn(`the recording ended early: ${(capError as Error).message.split("\n")[0]}`);
          }
          if (stopped !== null)
            warn(
              `stopped at ${stopped.toFixed(1)} s of ${seq.seconds.toFixed(1)} s: the later segments were not played`,
            );
        } catch (e) {
          cap.stop();
          throw e;
        } finally {
          process.off("SIGINT", onSigint);
          tx.close();
          closeSync(midiLog);
          writeFileSync(join(dir, "run.json"), json(info));
        }
      } else {
        const log: string[] = [];
        const tx = new MidiSender(null, (l) => log.push(l));
        for (const c of cues(seq)) {
          if ("msg" in c) tx.send(c.msg, c.t);
          else log.push(markLine(seq, c.t, c.segment));
        }
        writeFileSync(join(dir, "midi.log"), `${log.join("\n")}\n`);
        console.log(log.join("\n"));
      }
      writeFileSync(join(dir, "run.json"), json(info));
      if (info.live) {
        renderForReport(dir, info, seq);
        console.log(`report: ${rel(compareRun(dir, info))}`);
      } else {
        renderSim(dir, info);
        console.log(
          `dry run: ${seq.events.length} messages in ${seq.segments.length} segments (nothing sent); simulator render in ${rel(dir)}/sim.wav`,
        );
      }
      return EXIT.ok;
    }),
} satisfies Command;

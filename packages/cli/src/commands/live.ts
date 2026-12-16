import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  DEMO_SCENES,
  type EngineManifest,
  FakeOpz,
  LiveDemo,
  type LiveModel,
  LiveSession,
  liveDemoState,
  Opz,
  type ParamChange,
  type Preset,
  pickDemoEngines,
  splitStateSync,
  TRACKS,
  type Transport,
  toHex,
} from "@zoon/core";
import {
  allKnobs,
  describePlug,
  type KnobView,
  knobView,
  type NamingContext,
  type TrackView,
  trackPages,
} from "@zoon/core/play/naming.ts";
import type { Command } from "../command.ts";
import { openMidiLink } from "../device/link.ts";
import { listEngines, listInactiveEngines, listTestEngines, readJson } from "../engine/engine-dir.ts";
import { EXIT, guard, parse, UsageError } from "../engine/util.ts";

const usage = `usage: opz live [--track T] [--follow] [--json] [--record FILE] [--seconds N] [--midi NAME] [--demo]

What the OP-Z shows, live, as TE's OP-Z app mirrors it (StateSync): the open project and pattern, the active track,
the dials' page and the buttons held, and every track's 18 parameter bytes named after the plug on it: zoon's
engines by their plug.json (P1/P2 names, a doc's renamed knobs and zones), TE's by their guide. It reads
settings/plugs.json first to know which plug is which. A held step's locked values are marked *.

  --track T       only track T: 1–16 or its name (kick, lead, fx1, tape, master…)
  --follow        keep running and print each change as it happens (default: one snapshot, then stop)
  --json          JSON: the snapshot as one object, or one object per change with --follow
  --record FILE   append every StateSync frame, both ways, to FILE as JSON lines {t, dir, id, hex}
  --seconds N     with --follow: stop after N seconds (default: ctrl-c)
  --midi NAME     the MIDI ports: names containing NAME (default OP-Z)
  --demo          the fake OP-Z's scripted demo instead of a device (zoon engines on some tracks)

Status lines go to stderr. One StateSync client at a time: close TE's app and the live screen first. A run started
within ~6 s of the last one waits for the OP-Z to end that session (it sends its state only to a new client).

SAFETY: read only. StateSync gets the hello ($00), the bank-part acks ($0B), requests for the bank again ($08), one
request for the sampler's waveform picture ($15) and its parts' acks ($17);
the file service reads settings/plugs.json and settings/slotConfiguration.json. Nothing that writes is ever sent.

exit: 0 done, 1 failed, 2 usage`;

interface EngineEntry {
  manifest: EngineManifest;
  presets?: Preset[];
}

/** The repo's engines (engines/, test and inactive ones), for their names. */
function repoEngines(): EngineEntry[] {
  return [...listEngines(), ...listTestEngines(), ...listInactiveEngines()].flatMap((dir) => {
    try {
      const manifest = readJson(join(dir, "plug.json")) as EngineManifest;
      const presetsPath = join(dir, manifest.presets ?? "presets.json");
      const presets = existsSync(presetsPath) ? (readJson(presetsPath) as Preset[]) : undefined;
      return [{ manifest, presets }];
    } catch {
      return [];
    }
  });
}

function trackArg(value: string): number {
  const n = Number(value);
  if (Number.isInteger(n) && n >= 1 && n <= 16) return n - 1;
  const t = TRACKS.find((x) => x.key === value.toLowerCase() || x.label === value.toLowerCase());
  if (!t) throw new UsageError(`--track takes 1–16 or a track name (${TRACKS.map((x) => x.key).join(", ")})`);
  return t.index;
}

function trackView(model: LiveModel, track: number, ctx: NamingContext): TrackView | null {
  const sound = model.sound(track);
  const record = model.track(track);
  if (!sound || !record) return null;
  const fxName = (t: number) => describePlug(model.track(t)?.plugId ?? 0, ctx).name;
  return {
    track,
    plug: describePlug(record.plugId, ctx),
    bytes: sound.bytes,
    locked: sound.locked,
    record,
    fx: [fxName(8), fxName(9)],
  };
}

function knobText(k: KnobView): string {
  const name = k.sublabel ? `${k.label} (${k.sublabel})` : k.label;
  const zone = k.zone ? ` [${k.zone}]` : "";
  const shown = k.index !== null && k.display !== String(k.value) ? `${k.display} (${k.value})` : k.display;
  return `${name} ${k.inert ? "unused" : shown}${zone}${k.locked ? "*" : ""}`;
}

const HELD = ["shift", "tempo", "mixer", "screen", "stop", "record", "track", "project"] as const;

function held(model: LiveModel): string[] {
  const ui = model.ui;
  if (!ui) return [];
  const out: string[] = HELD.filter((b) => ui[b]);
  if (ui.heldStep !== null) out.push(`step ${ui.heldStep + 1}`);
  return out;
}

function header(model: LiveModel): string[] {
  const m = model;
  const device = m.identity ? `OP-Z ${m.identity.firmware} (${m.identity.serial || "no serial"})` : "OP-Z";
  const where = m.chain ? `project ${m.chain.project}, pattern ${m.chain.pattern}` : "no project yet";
  const tempo = m.global ? `${m.global.block.tempo} BPM` : "";
  const play = m.play?.playing ? "playing" : "stopped";
  const track = m.activeTrack !== null ? TRACKS[m.activeTrack]!.label : "?";
  const page = m.ui ? `page ${m.ui.page + 1}` : "";
  const h = held(m);
  return [
    [device, where, tempo, play].filter(Boolean).join(" · "),
    [`active: ${track}`, page, h.length ? `held: ${h.join(", ")}` : ""].filter(Boolean).join(" · "),
  ];
}

function snapshotText(model: LiveModel, tracks: number[], ctx: NamingContext): string[] {
  const lines = header(model);
  for (const t of tracks) {
    const view = trackView(model, t, ctx);
    if (!view) continue;
    const p = view.plug;
    const mark = t === model.activeTrack ? ">" : " ";
    const source = p.source === "zoon" || p.source === "te" ? `${p.source}: ` : "";
    lines.push(
      "",
      `${mark}${String(t + 1).padStart(2)} ${TRACKS[t]!.label.padEnd(7)} ${p.name}${p.type ? ` (${source}${p.type})` : ""}`,
    );
    const pages = trackPages(view);
    if (!pages.length) {
      lines.push(`   bytes ${view.bytes.join(" ")}`);
      continue;
    }
    for (const page of pages) lines.push(`   ${page.title.padEnd(5)} ${page.knobs.map(knobText).join(" · ")}`);
  }
  return lines;
}

function snapshotJson(model: LiveModel, tracks: number[], ctx: NamingContext): unknown {
  return {
    identity: model.identity,
    project: model.chain?.project ?? null,
    pattern: model.chain?.pattern ?? null,
    tempo: model.global?.block.tempo ?? null,
    playing: model.play?.playing ?? null,
    activeTrack: model.activeTrack,
    page: model.ui?.page ?? null,
    held: held(model),
    tracks: tracks.flatMap((t) => {
      const view = trackView(model, t, ctx);
      if (!view) return [];
      const { id, name, source, type, engine } = view.plug;
      return [
        {
          track: t + 1,
          name: TRACKS[t]!.key,
          plug: { id, name, source, type, engine },
          bytes: view.bytes,
          knobs: allKnobs(view),
          pages: trackPages(view).map((p) => ({ key: p.key, title: p.title, knobs: p.knobs })),
        },
      ];
    }),
  };
}

function changeLine(model: LiveModel, c: ParamChange, ctx: NamingContext): string {
  const view = trackView(model, c.track, ctx);
  const k = view ? knobView(view, c.index) : null;
  const shown = k && k.display !== String(c.to) ? ` = ${k.display}` : "";
  const zone = k?.zone ? ` [${k.zone}]` : "";
  const where = `${TRACKS[c.track]!.label} ${view?.plug.name ?? ""}`;
  return `${where}: ${k?.label ?? `byte ${c.index}`} ${c.from} → ${c.to}${shown}${zone}${k?.locked ? "*" : ""}`;
}

function clock(): string {
  return new Date().toISOString().slice(11, 23);
}

const command: Command = {
  summary: "the OP-Z's live state (StateSync, read only): every track's parameters, named",
  usage,
  run: (args) =>
    guard(usage, async () => {
      const { values } = parse(
        args,
        {
          track: { type: "string" },
          follow: { type: "boolean", default: false },
          json: { type: "boolean", default: false },
          record: { type: "string" },
          seconds: { type: "string" },
          midi: { type: "string" },
          demo: { type: "boolean", default: false },
        },
        0,
      );
      const only = values.track === undefined ? null : trackArg(values.track);
      let seconds = Number.POSITIVE_INFINITY;
      if (values.seconds !== undefined) {
        seconds = Number(values.seconds);
        if (!(seconds > 0)) throw new UsageError("--seconds takes a number of seconds above 0");
        if (!values.follow) throw new UsageError("--seconds goes with --follow");
      }
      if (values.demo && values.midi !== undefined) throw new UsageError("--demo talks to no device: drop --midi");
      const status = (line: string) => console.error(line);
      const engines = repoEngines();

      let base: Transport;
      let closeLink: () => void;
      let stopDemo = () => {};
      if (values.demo) {
        const fake = new FakeOpz(liveDemoState(pickDemoEngines(engines)), { latencyMs: 1 });
        const demo = new LiveDemo(fake, DEMO_SCENES);
        const start = performance.now();
        const timer = setInterval(() => demo.update((performance.now() - start) / 1000), 50);
        stopDemo = () => clearInterval(timer);
        base = fake.transport();
        closeLink = () => {};
        status("demo OP-Z (fake, scripted)");
      } else {
        const link = await openMidiLink(values.midi);
        base = link.transport;
        closeLink = () => link.close();
        status(`${link.inPort} / ${link.outPort}`);
      }

      const started = performance.now();
      const record = values.record;
      const split = splitStateSync(base);
      const tracks = only === null ? Array.from({ length: 16 }, (_, i) => i) : [only];
      const ctx: NamingContext = { engines: engines.map((e) => e.manifest) };
      let ready = false;
      const session = new LiveSession(split.live, {
        log: status,
        onFrame: record
          ? (dir, raw, _at) =>
              appendFileSync(
                record,
                `${JSON.stringify({ t: +((performance.now() - started) / 1000).toFixed(3), dir, id: raw[5]!.toString(16).padStart(2, "0"), hex: toHex(raw) })}\n`,
              )
          : undefined,
        onUpdate: (u) => {
          if (!ready || !values.follow) return;
          const params = u.params.filter((c) => only === null || c.track === only);
          const states = u.topics.filter((t) => ["play", "ui", "chain", "global", "bank"].includes(t));
          if (!params.length && !states.length) return;
          if (values.json) {
            const m = session.model;
            console.log(
              JSON.stringify({
                t: clock(),
                topics: u.topics,
                params: params.map((c) => {
                  const view = trackView(m, c.track, ctx);
                  return { ...c, track: c.track + 1, knob: view ? knobView(view, c.index) : null };
                }),
                activeTrack: m.activeTrack,
                page: m.ui?.page ?? null,
                held: held(m),
              }),
            );
            return;
          }
          for (const c of params) console.log(`${clock()} ${changeLine(session.model, c, ctx)}`);
          if (states.length) console.log(`${clock()} ${header(session.model)[1]}`);
        },
      });
      let stop = false;
      const onInt = () => {
        stop = true;
        session.close();
      };
      process.once("SIGINT", onInt);
      const running = session.run();
      try {
        const deadline = performance.now() + 30_000;
        while (session.status !== "live" && !stop) {
          if (performance.now() > deadline) {
            throw new Error(
              "the OP-Z did not send its state within 30 s: is it on, in normal mode, and TE's app closed?",
            );
          }
          await new Promise((r) => setTimeout(r, 100));
        }
        if (stop) return EXIT.ok;
        const opz = new Opz(split.files, { log: () => {} });
        try {
          ctx.plugs = (await opz.readSettings()).plugsFile.plugs;
        } catch (e) {
          status(`plugs.json not read (${(e as Error).message}): TE plugs named by id only`);
        } finally {
          await opz.close().catch(() => {});
        }
        if (values.json && !values.follow)
          console.log(JSON.stringify(snapshotJson(session.model, tracks, ctx), null, 2));
        else if (!values.json) for (const line of snapshotText(session.model, tracks, ctx)) console.log(line);
        if (values.follow) {
          ready = true;
          if (!values.json) console.log("");
          const end = performance.now() + seconds * 1000;
          while (!stop && performance.now() < end) await new Promise((r) => setTimeout(r, 100));
        }
        return EXIT.ok;
      } finally {
        process.off("SIGINT", onInt);
        session.close();
        await running.catch(() => {});
        stopDemo();
        closeLink();
      }
    }),
};

export default command;

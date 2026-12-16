/**
 * TE's other panels, in the grid's language: the step components (shift held with a step selected), and the
 * navigator's and main panel's others as they come. Each renders as the board's `held` tile (the sequencer and the
 * parameters' place), zoon's column stays beside it.
 */

import { samplerLength, TRACKS } from "@zoon/core";
import { type ComponentGroup, STEP_COMPONENTS, stepComponents } from "@zoon/core/play/components.ts";
import { P } from "@zoon/core/play/params.ts";
import { PUNCH_IN_EFFECTS, punchIn, punchInKey, punchInShows } from "@zoon/core/play/punchin.ts";
import { css, html, nothing, svg } from "lit";
import type { LiveStore } from "../../state/live.ts";
import type { Overview } from "./overview.ts";
import { type Dial, GROUPS, swingText } from "./screen-state.ts";
import { componentGlyph, teDial, teLfoPreview } from "./te-draw.ts";
import { sectionLabel } from "./te-grid.ts";

const COMPONENT_GROUPS: readonly { key: ComponentGroup; title: string }[] = [
  { key: "trig", title: "trig" },
  { key: "variation", title: "variation" },
  { key: "special", title: "special" },
];

/** TE's step components panel: the three groups, each component lit when set with its setting, the latest named. */
export function componentsTile(store: LiveStore, o: Overview, step: number) {
  const st = store.model.step(o.track, step);
  if (!st) return nothing;
  const list = stepComponents(st);
  const order = store.componentOrder(o.track, step, st.components);
  const last = order.length ? STEP_COMPONENTS.find((c) => c.bit === order.at(-1)) : undefined;
  return html`<section class="tile held-screen comps" aria-label=${`step ${step + 1} components`}>
    <div class="comp-head">
      <span class="sec">step ${step + 1}</span><span class="hint">components</span>
    </div>
    ${COMPONENT_GROUPS.map(
      (g) => html`<div class="comp-row">
        <span class="lbl">${g.title}</span>
        <div class="comp-cells">
          ${list
            .filter((c) => c.group === g.key)
            .map(
              (c) => html`<div class=${`comp ${c.on ? "on" : ""} ${last?.bit === c.bit ? "last" : ""}`} title=${c.text}>
                ${componentGlyph(c.name)}
                <span class="lbl">${c.name}</span>
                <span class="val">${c.on ? c.value : "—"}</span>
              </div>`,
            )}
        </div>
      </div>`,
    )}
    <div class="comp-info">
      ${
        last
          ? html`<span class="cname">${last.name}</span><span class="ctext">${last.text}</span>`
          : html`<span class="ctext">Hold shift and press a step key to add a component.</span>`
      }
    </div>
    <div class="comp-dots" aria-hidden="true">
      ${list.map((c) => html`<span class=${c.on ? "on" : ""}></span>`)}
    </div>
  </section>`;
}

/** An octave of the OP-Z's keys from F: 7 white keys, 5 black over their seams (grid columns of half a white key). */
const WHITE = [0, 2, 4, 6, 7, 9, 11];
const BLACK: readonly [number, number][] = [
  [1, 2],
  [3, 4],
  [5, 6],
  [8, 10],
  [10, 12],
];

function effectOctave(label: string, target: number, lit: number | null) {
  const key = (k: number, cls: string, col: number) => {
    const effect = punchInKey(target, k);
    return html`<span class=${`${cls} ${lit === effect ? "on" : ""}`} style=${`grid-column: ${col} / span 2`}
      >${PUNCH_IN_EFFECTS[effect]}</span
    >`;
  };
  return html`<div class="oct">
    <span class="lbl">${label}</span>
    <div class="okeys">
      ${WHITE.map((k, i) => key(k, "wk", 2 * i + 1))} ${BLACK.map(([k, col]) => key(k, "bk", col))}
    </div>
  </div>`;
}

/**
 * TE's performance panel: on an instrument track (shift held long) its punch-in effects and its group's, on the
 * perform track the drum and synth groups'. The effect being played (channel-13 notes) lit, its name large.
 */
export function performanceTile(store: LiveStore, o: Overview) {
  const track = o.track;
  const perform = track === 12;
  const lo = perform
    ? { label: "drum group effects", target: 8 }
    : { label: `${TRACKS[track]!.label} effects`, target: track };
  const hi =
    perform || track >= 4 ? { label: "synth group effects", target: 9 } : { label: "drum group effects", target: 8 };
  let playing: { target: number; effect: number } | null = null;
  for (const note of store.punchNotes) {
    const p = punchIn(note);
    if (punchInShows(track, p.target)) playing = p;
  }
  const litFor = (target: number) => (playing && playing.target === target ? playing.effect : null);
  return html`<section class="tile held-screen perf" aria-label=${perform ? "performance" : "punch-in effects"}>
    <div class="comp-head"><span class="sec">${perform ? "performance" : "punch-in effects"}</span></div>
    <div class="perf-now">
      ${
        playing
          ? html`<span class="cname">${PUNCH_IN_EFFECTS[playing.effect]}</span>
              <span class="hint">${playing.target === 8 ? "drum group" : playing.target === 9 ? "synth group" : TRACKS[playing.target]!.label}</span>`
          : html`<span class="ctext">Hold a key to punch in an effect.</span>`
      }
    </div>
    <div class="perf-keys">${effectOctave(lo.label, lo.target, litFor(lo.target))} ${effectOctave(hi.label, hi.target, litFor(hi.target))}</div>
  </section>`;
}

/** TE's parameter box (its `ParameterPrefab`): a dial, the name, the value. */
function paramBox(name: string, value: string, byte: number | null, dial: Dial | null, cls = "") {
  return html`<div class=${`pbox ${cls}`}>
    ${byte === null ? html`<span class="pdial"></span>` : html`<span class="pdial">${teDial(byte, { dial, lit: dial !== null })}</span>`}
    <span class="lbl">${name}</span><span class="val">${value}</span>
  </div>`;
}

const pct = (v: number) => String(Math.round((v * 100) / 255));
/** The metronome's sounds, its sound byte's top three bits (TE's tempo panel). */
const CLICKS = ["clk", "swe", "eng", "ger", "jap", "ita"];

/** The metronome's sound: its last two values are the rumble module's own click when one is fitted. */
function clickName(store: LiveStore, type: number): string {
  const i = type >> 5;
  if (i < CLICKS.length) return CLICKS[i]!;
  return store.module()?.name.toLowerCase().includes("rumble") ? "rumb" : "ita";
}

/**
 * TE's tempo panel: tempo, swing, the metronome's sound and level, and its metronome, the weight up the pendulum as
 * slow as the tempo, swinging once a beat while the OP-Z plays.
 */
export function tempoPanel(store: LiveStore, t: number) {
  const g = store.model.global?.block;
  if (!g) return nothing;
  const playing = store.model.play?.playing ?? false;
  const weight = 350 - ((Math.max(40, Math.min(200, g.tempo)) - 40) / 160) * 700;
  const swing = playing ? 22 * Math.sin(Math.PI * ((t * g.tempo) / 60)) : 0;
  return html`<section class="tile held-screen panel2" aria-label="tempo">
    <div class="pboxes">
      ${paramBox("tempo", String(g.tempo), Math.min(255, g.tempo), "green")}
      ${paramBox("swing", swingText(g.swing), g.swing, "blue")}
      ${paramBox("sound", clickName(store, g.metronomeType), g.metronomeType, "yellow")}
      ${paramBox("level", g.metronomeLevel ? pct(g.metronomeLevel) : "off", g.metronomeLevel, "red")}
    </div>
    <div class="metro">
      ${svg`<svg class="metronome" viewBox="-450 -760 900 1520" aria-hidden="true">
        <path class="case" d="M-180 -700L180 -700L420 700L-420 700Z" />
        <line class="scale" x1="0" y1="-560" x2="0" y2="420" />
        <g transform=${`rotate(${swing.toFixed(2)} 0 520)`}>
          <line class="rod" x1="0" y1="520" x2="0" y2="-620" />
          <rect class="weight" x="-70" y=${(-weight - 55).toFixed(1)} width="140" height="110" />
        </g>
        <circle class="pivot" cx="0" cy="520" r="22" />
      </svg>`}
      <span class="bpm">${g.tempo}</span>
    </div>
  </section>`;
}

/** The mixer's faders: the eight instrument tracks, then the input's, the module track's level. */
const FADERS = [...TRACKS.slice(0, 8).map((t) => ({ index: t.index, label: t.label })), { index: 13, label: "input" }];

/** TE's mixer panel: the four buses' boxes, the instrument tracks' and the input's faders with their mute keys. */
export function mixerPanel(store: LiveStore, fresh: (track: number | null, index: number | null) => boolean) {
  const g = store.model.global?.block;
  const mutes = store.model.mutes();
  const dials: Dial[] = ["green", "blue", "yellow", "red"];
  return html`<section class="tile held-screen panel2" aria-label="mixer">
    <div class="pboxes">
      ${GROUPS.map((name, i) => paramBox(name, g ? pct(g.groups[i]!) : "—", g ? g.groups[i]! : null, dials[i]!))}
    </div>
    <div class="faders2">
      ${FADERS.map((tr) => {
        const level = store.model.sound(tr.index)?.bytes[P.level] ?? 0;
        const muted = (mutes?.[tr.index] ?? 0) !== 0;
        const group = tr.index < 4 ? "drum" : tr.index < 8 ? "synth" : "input";
        return html`<div class=${`fader2 ${group} ${muted ? "muted" : ""} ${fresh(tr.index, P.level) ? "fresh" : ""}`}>
          <span class="lbl">${tr.label}</span>
          <span class="groove" style=${`--at: ${((level / 255) * 100).toFixed(1)}%`}><span class="cap"></span></span>
          <span class="val">${pct(level)}</span>
          <span class="mute">${muted ? "muted" : "on"}</span>
        </div>`;
      })}
    </div>
  </section>`;
}

const COPY_MODES = ["—", "pattern", "settings", "track"];

/** TE's project panel: project, pattern, auto save, copy mode, the song (the chain, up to 32), the keys that edit it. */
export function projectPanel(store: LiveStore) {
  const c = store.model.chain;
  const ps = store.model.patternState;
  if (!c) return nothing;
  const playing = store.model.play?.playing ?? false;
  // the chain's next entry: the one before it plays, its last when it wraps
  const at = !playing ? -1 : c.pending > 0 ? c.pending - 1 : c.chain.length - 1;
  const auto = ps ? (ps.autosave ? "enabled" : "disabled") : "—";
  return html`<section class="tile held-screen panel2" aria-label="project">
    <div class="pboxes">
      ${paramBox("project", String(c.project), null, null)} ${paramBox("pattern", String(c.pattern), null, null)}
      ${paramBox("auto save", auto, null, null, ps && !ps.autosave ? "warn" : "")}
      ${paramBox("copy mode", ps ? (COPY_MODES[ps.liftMode] ?? "—") : "—", null, null)}
    </div>
    <div class=${`song ${ps?.chainMode ? "sel" : ""}`}>
      <span class="sec">song</span>
      <div class="slots">
        ${Array.from(
          { length: 32 },
          (_, i) => html`<span class=${`slot ${i === at ? "now" : ""} ${c.chain[i] === undefined ? "empty" : ""}`}
            >${c.chain[i] ?? ""}</span
          >`,
        )}
      </div>
    </div>
    <div class="help">
      <span><b>p + 1–16</b> song sequence</span>
      <span><b>p + 1–16</b> copy, paste (destination)</span>
      <span><b>hold p</b> clear pattern</span>
      <span><b>hold p + rec</b> bounce pattern</span>
    </div>
  </section>`;
}

/** A 16-light level meter, lit up to `level` (0–16). */
function ledMeter(level: number, cls = "") {
  return html`<div class=${`ledmeter ${cls}`} aria-label=${`level ${level} of 16`}>
    ${Array.from({ length: 16 }, (_, i) => html`<span class=${15 - i < level ? "on" : ""}></span>`)}
  </div>`;
}

/** The OP-Z's keys in mic mode, as TE's panel's legend names them, with zoon's words for what they do. */
const MIC_KEYS: readonly [string, string][] = [
  ["vol +", "raise the mic"],
  ["vol −", "lower it"],
  ["fx", "into fx 1, fx 2"],
  ["on", "mic on, off"],
];

/**
 * TE's microphone panel: the OP-Z's keys in mic mode (volume up and down, the FX, on), the FX tracks the mic goes into
 * lit with their plug names, the mic's level.
 */
export function micPanel(store: LiveStore) {
  const sy = store.model.synth;
  if (!sy) return nothing;
  const fx = [store.plug(8).name, store.plug(9).name];
  return html`<section class="tile held-screen mic" aria-label="microphone">
    <div class="comp-head"><span class="sec">microphone</span></div>
    <div class="mic-fx">
      ${fx.map(
        (name, i) => html`<div class=${`micfx ${(sy.micEffect >> i) & 1 ? "on" : ""}`}>
          <span class="sq"></span><span class="lbl">fx ${i + 1}</span><span class="pname">${name}</span>
        </div>`,
      )}
    </div>
    <div class="mic-keys">
      <span class="dev" aria-hidden="true"></span>
      ${MIC_KEYS.map(
        ([key, text], i) => html`<span class="mkey" style=${`grid-row: ${i + 1}`} aria-hidden="true"></span>
          <span class="mleg" style=${`grid-row: ${i + 1}`}><b>${key}</b>${text}</span>`,
      )}
    </div>
    ${ledMeter(sy.micLevel, "red")}
  </section>`;
}

/**
 * The module track's card where TE's overview has its mix block: the module fitted (its name from the OP-Z's module
 * info) and the LFO's wave. On the motion track the wave only (its video pack is TE's app's own).
 */
export function ioTile(store: LiveStore, o: Overview, t: number, tempo: number) {
  const lfo = o.sections.lfo;
  const mod = store.module();
  return html`<section class="tile io" aria-label=${o.track === 13 ? "module" : "motion"}>
    <div class="io-card">
      ${
        o.track === 13
          ? html`${sectionLabel("module")}
              <span class="pname">${mod?.connected ? mod.name || "fitted" : "none"}</span>
              <span class="hint">${mod?.connected ? "connected" : "no module on the OP-Z"}</span>`
          : html`${sectionLabel("motion")}<span class="hint">the video pack lives in TE's app</span>`
      }
    </div>
    <div class="preview">${teLfoPreview(o.view.bytes, t, tempo, lfo?.lit ?? false)}</div>
  </section>`;
}

/** TE's lights panel: the 16 light units in the colours the OP-Z's lights engine gives them (zoon's port). */
export function lightsTile(store: LiveStore, _o: Overview) {
  const leds = store.lights();
  return html`<section class="tile lights" aria-label="lights">
    ${sectionLabel("lights", html`<span class="hint">16 units</span>`)}
    <div class="spots">
      ${Array.from({ length: 16 }, (_, i) => {
        const [r, g, b] = leds ? [leds[3 * i]!, leds[3 * i + 1]!, leds[3 * i + 2]!] : [0, 0, 0];
        // a dim unit keeps its ring and number: only a bright one takes a dark number
        const level = Math.max(r, g, b);
        const cls = level === 0 ? "" : level > 110 ? "on bright" : "on";
        return html`<span class=${`spot ${cls}`} style=${`--rgb: rgb(${r} ${g} ${b}); --glow: ${(level / 254).toFixed(2)}`}
          ><span class="num">${i + 1}</span></span
        >`;
      })}
    </div>
  </section>`;
}

/** A slice's key name, from F of the base octave: f1 to e3. */
const FROM_F = ["f", "f♯", "g", "g♯", "a", "a♯", "b", "c", "c♯", "d", "d♯", "e"];
const sliceName = (i: number) => `${FROM_F[i % 12]}${Math.floor((i + 17) / 12)}`;
const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");
const PLAY_MODES = ["gate", "trigger", "loop"];
const SOURCES: readonly [number, string][] = [
  [1, "head"],
  [2, "mic"],
  [4, "mod"],
  [8, "usb"],
];

/** The picture's peaks at 120 points of `from`–`to` (fractions of the pack), each over a window `overlap` points wide. */
function wavePeaks(viz: Uint8Array, from: number, to: number, overlap: number, scale: number): number[] {
  const w = (to - from) / 120;
  return Array.from({ length: 120 }, (_, i) => {
    const c = from + (i + 0.5) * w;
    const lo = Math.max(0, Math.floor((c - w * overlap) * viz.length));
    const hi = Math.min(viz.length, Math.max(lo + 1, Math.ceil((c + w * overlap) * viz.length)));
    let peak = 0;
    for (let j = lo; j < hi; j++) peak = Math.max(peak, viz[j]!);
    return Math.min(1, (peak / 255) * scale);
  });
}

/** A waveform as TE draws it: steps, mirrored on the middle line, `marks` at fractions of its width. */
function waveSvg(peaks: number[], marks: { at: number; cls: string }[], cls: string, window?: [number, number]) {
  const top = peaks.map((v, i) => `${i * 10},${50 - v * 48} ${(i + 1) * 10},${50 - v * 48}`).join(" ");
  const bottom = peaks
    .map((v, i) => `${(i + 1) * 10},${50 + v * 48} ${i * 10},${50 + v * 48}`)
    .reverse()
    .join(" ");
  return svg`<svg class=${`wave ${cls}`} viewBox="0 0 1200 100" preserveAspectRatio="none" aria-hidden="true">
    ${window ? svg`<rect class="win" x=${window[0] * 1200} y="0" width=${Math.max(2, (window[1] - window[0]) * 1200)} height="100" />` : nothing}
    <line class="mid" x1="0" y1="50" x2="1200" y2="50" />
    <polygon class="shape" points=${`${top} ${bottom}`} />
    ${marks.map((m) => svg`<line class=${`mark ${m.cls}`} x1=${m.at * 1200} y1="0" x2=${m.at * 1200} y2="100" />`)}
  </svg>`;
}

/**
 * TE's sampling panel: the slice, the pitch and gain, the whole pack's picture and the sample's (from start to end, its
 * gain on it), its direction and play mode, the input, its level, the test tone. The dials' page lights its four.
 */
export function samplerPanel(store: LiveStore) {
  const m = store.model;
  const ui = m.samplerUi;
  const smp = m.sampler;
  const track = m.activeTrack ?? 0;
  const drum = track < 4;
  const L = samplerLength(track);
  const page = ui?.page ?? 0;
  const lit = (p: number, dial: Dial, synthOnly = false) => (page === p && (!synthOnly || !drum) ? dial : "");
  const q = (smp?.pitch ?? 0) + 4850;
  const semi = Math.floor(q / 100) - 48;
  const cents = (q % 100) - 50;
  const gain = smp?.gain ?? 0;
  const start = (smp?.start ?? 0) / L;
  const end = Math.max(start, (smp?.end ?? 0) / L);
  const loop = drum
    ? []
    : [
        { at: (smp?.loopIn ?? 0) / L, cls: `loop ${lit(1, "green", true)}` },
        { at: (smp?.loopOut ?? 0) / L, cls: `loop ${lit(1, "blue", true)}` },
      ];
  const viz = m.viz;
  const recording = (ui?.record ?? 0) > 0;
  const input = m.synth?.input ?? 0;
  const vu = m.audio?.inputLevel ?? 0;
  const inGain = Math.min(9, (m.audio?.inputGain ?? 3) - 3);
  const span = end - start || 1;
  return html`<section class="tile held-screen sampler" aria-label="sampling">
    <div class="comp-head"><span class="sec">sampling</span><span class="hint">${drum ? "drum pack, 12 s" : "synth sample, 6 s"}</span></div>
    <div class="smp-main">
      <div class="smp-top">
        <div class="smp-box">
          <span class="lbl">${drum ? "slice" : "sample"}</span>
          <span class="val">${drum && ui?.slice !== null && ui?.slice !== undefined ? sliceName(ui.slice) : "—"}</span>
        </div>
        <div class=${`smp-box ${lit(0, "yellow")}`}>
          <span class="lbl">pitch</span><span class="val">${signed(semi)}</span><span class="sub">${signed(cents)} ct</span>
        </div>
        <div class=${`smp-box ${lit(0, "red")}`}>
          <span class="lbl">gain</span><span class="val">${signed(gain)}</span>
        </div>
        <div class="smp-full">
          ${
            viz
              ? waveSvg(
                  wavePeaks(viz, 0, 1, 0.5, 1),
                  [{ at: start, cls: `edge ${lit(0, "green")}` }, { at: end, cls: `edge ${lit(0, "blue")}` }, ...loop],
                  "full",
                  [start, end],
                )
              : html`<span class="hint">no picture yet</span>`
          }
        </div>
      </div>
      <div class="smp-modes">
        <span class=${`chip ${lit(1, "yellow")}`}>${smp?.reverse ? "reverse ◀" : "normal ▶"}</span>
        ${drum ? html`<span class=${`chip ${lit(1, "red")}`}>${PLAY_MODES[smp?.playMode ?? 0]}</span>` : nothing}
      </div>
      <div class="smp-zoom">
        ${
          recording
            ? html`<div class="rec">
                <span class="cname">recording</span>
                <span class="recbar" style=${`--at: ${Math.min(1, (ui!.record - 1) / 16)}`}><span></span></span>
              </div>`
            : viz && smp && end > start
              ? waveSvg(
                  wavePeaks(viz, start, end, 1, 2 ** ((2 * gain) / 24)),
                  [
                    { at: 0, cls: `edge ${lit(0, "green")}` },
                    { at: 1, cls: `edge ${lit(0, "blue")}` },
                    ...loop.map((l) => ({ ...l, at: (l.at - start) / span })),
                  ],
                  "zoom",
                )
              : html`<span class="hint">${drum ? "pick a slice" : "no sample"}</span>`
        }
      </div>
    </div>
    <aside class="smp-side">
      <span class="lbl">input</span>
      <span class="val">${signed(inGain)}</span>
      <div class="sources">
        ${
          input === 0
            ? html`<span class="src">off</span>`
            : SOURCES.map(([bit, name]) => html`<span class=${`src ${input & bit ? "on" : ""}`}>${name}</span>`)
        }
      </div>
      ${ledMeter(vu + (vu > 0 ? 1 : 0), "blue")}
      ${ui?.testTone ? html`<span class="tone">test tone</span>` : nothing}
    </aside>
  </section>`;
}

/** The module track's input page (shift held long): the inputs the OP-Z hears, whether it plays them, their level. */
export function inputPanel(store: LiveStore) {
  const sy = store.model.synth;
  const input = sy?.input ?? 0;
  const vu = store.model.audio?.inputLevel ?? 0;
  return html`<section class="tile held-screen inputs" aria-label="input">
    <div class="comp-head"><span class="sec">input</span><span class="hint">${sy?.monitoring ? "monitoring" : "not monitored"}</span></div>
    <div class="in-srcs">
      ${SOURCES.map(([bit, name]) => html`<div class=${`in-src ${input & bit ? "on" : ""}`}><span class="sq"></span><span class="lbl">${name}</span></div>`)}
    </div>
    ${ledMeter(vu + (vu > 0 ? 1 : 0), "blue")}
  </section>`;
}

export const panelStyles = css`
  .inputs {
    display: grid;
    grid-template-columns: minmax(0, 1fr) calc(240 * var(--ux));
    grid-template-rows: auto minmax(0, 1fr);
    align-items: stretch;
    justify-content: stretch;
    gap: 0;
    padding: 0;
  }
  .in-srcs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    place-items: center;
  }
  .in-src {
    display: grid;
    justify-items: center;
    gap: calc(40 * var(--u));
  }
  .in-src .sq {
    width: calc(220 * var(--u));
    aspect-ratio: 1;
    border: max(2px, calc(8 * var(--u))) solid var(--off);
  }
  .in-src.on .sq {
    background: var(--yellow-fill);
    border-color: var(--yellow-fill);
  }
  .in-src .lbl {
    font-size: calc(60 * var(--u));
  }
  .in-src.on .lbl {
    color: var(--ink);
  }
  .sampler {
    display: grid;
    grid-template-columns: minmax(0, 1fr) calc(300 * var(--ux));
    grid-template-rows: auto minmax(0, 1fr);
    align-items: stretch;
    justify-content: stretch;
    gap: 0;
    padding: 0;
  }
  .smp-main {
    display: grid;
    grid-template-rows: calc(330 * var(--uy)) auto minmax(0, 1fr);
    min-height: 0;
    min-width: 0;
  }
  .smp-top {
    display: grid;
    grid-template-columns: repeat(3, calc(330 * var(--ux))) minmax(0, 1fr);
    border-bottom: 1px solid var(--hair);
    min-height: 0;
  }
  .smp-box {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    align-items: center;
    padding: calc(30 * var(--u)) calc(40 * var(--u));
    border-right: 1px solid var(--hair);
    min-width: 0;
  }
  .smp-box .val {
    font-size: calc(110 * var(--u));
  }
  .smp-box.yellow {
    box-shadow: inset 0 0 0 max(2px, calc(9 * var(--u))) var(--yellow-fill);
  }
  .smp-box.red {
    box-shadow: inset 0 0 0 max(2px, calc(9 * var(--u))) var(--red-fill);
  }
  .smp-box .sub {
    font-size: calc(40 * var(--u));
    color: var(--ink-3);
  }
  .smp-full,
  .smp-zoom {
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    place-items: center;
    padding: calc(40 * var(--u)) calc(60 * var(--u));
    min-height: 0;
    min-width: 0;
  }
  .smp-full .wave,
  .smp-zoom .wave {
    width: 100%;
    height: 100%;
  }
  .wave .mid {
    stroke: var(--hair);
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }
  .wave .shape {
    fill: var(--ink-2);
  }
  .wave.full .shape {
    fill: var(--ink-3);
  }
  .wave .win {
    fill: var(--surface-2);
  }
  .wave .mark {
    stroke: var(--ink-3);
    stroke-width: 2;
    vector-effect: non-scaling-stroke;
  }
  .wave .mark.loop {
    stroke-dasharray: 4 4;
  }
  .wave .mark.green {
    stroke: var(--green-fill);
    stroke-width: 4;
  }
  .wave .mark.blue {
    stroke: var(--blue-fill);
    stroke-width: 4;
  }
  .smp-modes {
    display: flex;
    justify-content: space-between;
    padding: calc(24 * var(--u)) calc(60 * var(--u));
  }
  .chip {
    padding: calc(12 * var(--u)) calc(30 * var(--u));
    border: max(1px, calc(5 * var(--u))) solid var(--hair);
    font-size: calc(44 * var(--u));
    font-weight: 700;
    text-transform: uppercase;
    color: var(--ink-2);
  }
  .chip.yellow {
    border-color: var(--yellow-fill);
    color: var(--ink);
  }
  .chip.red {
    border-color: var(--red-fill);
    color: var(--ink);
  }
  .rec {
    display: grid;
    justify-items: center;
    gap: calc(50 * var(--u));
    width: 70%;
  }
  .recbar {
    width: 100%;
    height: calc(40 * var(--u));
    background: var(--surface-2);
  }
  .recbar span {
    display: block;
    height: 100%;
    width: calc(var(--at) * 100%);
    background: var(--red-fill);
  }
  .smp-side {
    display: grid;
    grid-template-rows: auto auto auto minmax(0, 1fr) auto;
    justify-items: center;
    gap: calc(20 * var(--u));
    padding: calc(40 * var(--u)) 0;
    border-left: 1px solid var(--hair);
    min-height: 0;
  }
  .smp-side > .val {
    font-size: calc(90 * var(--u));
  }
  .smp-side .ledmeter {
    border-left: 0;
    padding: 0;
  }
  .sources {
    display: grid;
    gap: calc(10 * var(--u));
    justify-items: center;
  }
  .src {
    font-size: calc(40 * var(--u));
    font-weight: 700;
    text-transform: uppercase;
    color: var(--off);
  }
  .src.on {
    color: var(--ink);
  }
  .tone {
    font-size: calc(36 * var(--u));
    font-weight: 700;
    text-transform: uppercase;
    color: var(--yellow-fill);
  }
  .io {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
  }
  .io-card {
    display: flex;
    flex-direction: column;
    gap: calc(20 * var(--u));
    padding: calc(30 * var(--u)) calc(36 * var(--u));
    border-bottom: 1px solid var(--hair);
  }
  .io-card .side {
    padding: 0;
    border: 0;
  }
  .lights {
    display: grid;
    grid-template-columns: calc(500 * var(--ux)) minmax(0, 1fr);
  }
  .spots {
    display: grid;
    grid-template-columns: repeat(8, minmax(0, 1fr));
    grid-template-rows: repeat(2, minmax(0, 1fr));
    place-items: center;
    padding: calc(60 * var(--u));
    gap: calc(40 * var(--u));
  }
  .spot {
    position: relative;
    display: grid;
    place-items: center;
    width: min(100%, calc(260 * var(--u)));
    aspect-ratio: 1;
    border-radius: 50%;
    border: max(2px, calc(8 * var(--u))) solid var(--off);
    background: var(--surface);
  }
  .spot.on {
    background: var(--rgb);
    box-shadow: 0 0 calc(80 * var(--u) * var(--glow)) calc(10 * var(--u) * var(--glow))
      color-mix(in srgb, var(--rgb) 45%, transparent);
  }
  .spot.bright {
    border-color: var(--rgb);
  }
  .spot .num {
    font-size: calc(44 * var(--u));
    font-weight: 700;
    color: var(--ink-3);
  }
  .spot.bright .num {
    color: rgb(0 0 0 / 0.55);
  }
  .mic {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr) calc(240 * var(--ux));
    grid-template-rows: auto minmax(0, 1fr);
    align-items: stretch;
    justify-content: stretch;
    gap: 0;
    padding: 0;
  }
  .mic > .comp-head {
    grid-column: 1 / -1;
  }
  .mic-fx {
    display: grid;
    grid-template-rows: repeat(2, minmax(0, 1fr));
    border-right: 1px solid var(--hair);
  }
  .micfx {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    grid-template-rows: auto auto;
    align-content: center;
    gap: calc(16 * var(--u)) calc(40 * var(--u));
    padding: 0 calc(60 * var(--u));
    border-bottom: 1px solid var(--hair);
  }
  .micfx .sq {
    grid-row: 1 / span 2;
    width: calc(200 * var(--u));
    height: calc(200 * var(--u));
    border: max(2px, calc(8 * var(--u))) solid var(--off);
  }
  .micfx.on .sq {
    background: var(--blue-fill);
    border-color: var(--blue-fill);
  }
  .micfx .pname {
    font-size: calc(80 * var(--u));
    color: var(--ink-3);
  }
  .micfx.on .pname,
  .micfx.on .lbl {
    color: var(--blue);
  }
  .mic-keys {
    display: grid;
    grid-template-columns: calc(300 * var(--u)) minmax(0, 1fr);
    grid-template-rows: repeat(4, minmax(0, 1fr));
    align-items: center;
    column-gap: calc(70 * var(--u));
    padding: calc(80 * var(--u));
    min-height: 0;
  }
  .dev {
    grid-column: 1;
    grid-row: 1 / -1;
    align-self: stretch;
    border: max(2px, calc(8 * var(--u))) solid var(--hair);
    border-radius: calc(60 * var(--u));
    background: var(--surface);
  }
  .mkey {
    grid-column: 1;
    justify-self: center;
    width: calc(130 * var(--u));
    aspect-ratio: 1;
    border-radius: 50%;
    border: max(2px, calc(7 * var(--u))) solid var(--ink-3);
    background: var(--surface-2);
  }
  .mleg {
    grid-column: 2;
    min-width: 0;
    font-size: calc(44 * var(--u));
    color: var(--ink-2);
  }
  .mleg b {
    display: block;
    font-size: calc(70 * var(--u));
    font-stretch: 75%;
    text-transform: uppercase;
    color: var(--ink);
  }
  .ledmeter {
    display: grid;
    grid-template-rows: repeat(16, minmax(0, 1fr));
    gap: calc(14 * var(--u));
    justify-items: center;
    padding: calc(60 * var(--u)) 0;
    border-left: 1px solid var(--hair);
    min-height: 0;
  }
  .ledmeter span {
    width: calc(70 * var(--u));
    height: 100%;
    max-height: calc(60 * var(--u));
    background: var(--surface-2);
  }
  .ledmeter.red span.on {
    background: var(--red-fill);
  }
  .ledmeter.blue span.on {
    background: var(--blue-fill);
  }
  .panel2 {
    display: grid;
    grid-template-rows: calc(200 * var(--uy)) minmax(0, 1fr) auto;
    align-items: stretch;
    justify-content: stretch;
    gap: 0;
    padding: 0;
  }
  .pboxes {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    border-bottom: 1px solid var(--hair);
  }
  .pbox {
    display: grid;
    grid-template-columns: calc(110 * var(--u)) minmax(0, 1fr) auto;
    align-items: center;
    gap: calc(24 * var(--u));
    padding: 0 calc(40 * var(--u));
    border-right: 1px solid var(--hair);
    min-width: 0;
  }
  .pbox:last-child {
    border-right: 0;
  }
  .pdial {
    display: grid;
    place-items: center;
    width: calc(100 * var(--u));
    height: calc(100 * var(--u));
  }
  .pdial svg {
    width: 100%;
    height: 100%;
  }
  .pbox .lbl {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pbox.warn .val {
    color: var(--red-fill);
  }
  .metro {
    position: relative;
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    justify-items: center;
    padding: calc(40 * var(--u)) 0;
    min-height: 0;
  }
  .metronome {
    height: 100%;
    min-height: 0;
    width: auto;
    overflow: visible;
  }
  .metronome .case {
    fill: var(--surface);
    stroke: var(--hair);
    stroke-width: 6;
  }
  .metronome .scale {
    stroke: var(--hair);
    stroke-width: 6;
    stroke-dasharray: 4 36;
  }
  .metronome .rod {
    stroke: var(--ink-2);
    stroke-width: 18;
  }
  .metronome .weight {
    fill: var(--ink);
  }
  .metronome .pivot {
    fill: var(--ink-2);
  }
  .metro .bpm {
    font-size: calc(200 * var(--u));
    font-stretch: 75%;
    font-weight: 700;
    line-height: 1;
    font-variant-numeric: tabular-nums;
  }
  .faders2 {
    display: grid;
    grid-template-columns: repeat(9, minmax(0, 1fr));
    min-height: 0;
  }
  .fader2 {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto auto;
    justify-items: center;
    gap: calc(20 * var(--u));
    padding: calc(30 * var(--u)) 0;
    border-right: 1px solid var(--hair);
    min-height: 0;
  }
  .fader2:last-child {
    border-right: 0;
  }
  .fader2 .groove {
    position: relative;
    width: max(3px, calc(12 * var(--u)));
    margin: calc(30 * var(--u)) 0;
    background: var(--hair);
  }
  .fader2 .cap {
    position: absolute;
    left: 50%;
    bottom: var(--at);
    width: calc(200 * var(--u));
    height: calc(50 * var(--u));
    transform: translate(-50%, 50%);
    background: var(--c, var(--ink-2));
  }
  .fader2.drum {
    --c: var(--green-fill);
  }
  .fader2.synth {
    --c: var(--blue-fill);
  }
  .fader2.input {
    --c: var(--yellow-fill);
  }
  .fader2.muted {
    --c: var(--off);
  }
  .fader2.fresh .cap {
    box-shadow: 0 0 0 max(2px, calc(8 * var(--u))) var(--ink);
  }
  .fader2 .mute {
    padding: calc(10 * var(--u)) calc(24 * var(--u));
    border: 1px solid var(--hair);
    font-size: calc(36 * var(--u));
    font-weight: 700;
    text-transform: uppercase;
    color: var(--ink-2);
  }
  .fader2.muted .mute {
    color: var(--red-fill);
  }
  .song {
    position: relative;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    gap: calc(30 * var(--u));
    padding: calc(40 * var(--u)) calc(60 * var(--u));
    min-height: 0;
  }
  .slots {
    display: grid;
    grid-template-columns: repeat(16, minmax(0, 1fr));
    grid-template-rows: repeat(2, minmax(0, 1fr));
    gap: calc(14 * var(--u));
    min-height: 0;
  }
  .slot {
    display: grid;
    place-items: center;
    border: 1px solid var(--hair);
    font-size: calc(64 * var(--u));
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .slot.empty {
    border-style: dashed;
  }
  .slot.now {
    box-shadow: inset 0 0 0 max(2px, calc(10 * var(--u))) var(--yellow-fill);
  }
  .help {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    border-top: 1px solid var(--hair);
  }
  .help span {
    padding: calc(30 * var(--u)) calc(40 * var(--u));
    border-right: 1px solid var(--hair);
    font-size: calc(42 * var(--u));
    color: var(--ink-2);
  }
  .help span:last-child {
    border-right: 0;
  }
  .help b {
    display: block;
    margin-bottom: calc(10 * var(--u));
    color: var(--ink);
    font-stretch: 75%;
    text-transform: uppercase;
  }
  .perf {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) minmax(0, 1.4fr);
    align-items: stretch;
    justify-content: stretch;
    gap: 0;
    padding: 0;
  }
  .perf-now {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: calc(20 * var(--u));
  }
  .perf-keys {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    border-top: 1px solid var(--hair);
    min-height: 0;
  }
  .oct {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    gap: calc(20 * var(--u));
    padding: calc(30 * var(--u)) calc(36 * var(--u));
    min-height: 0;
  }
  .oct + .oct {
    border-left: 1px solid var(--hair);
  }
  .okeys {
    display: grid;
    grid-template-columns: repeat(14, minmax(0, 1fr));
    grid-template-rows: repeat(2, minmax(0, 1fr));
    min-height: 0;
  }
  .okeys .wk,
  .okeys .bk {
    display: flex;
    align-items: end;
    justify-content: center;
    padding: 0 calc(4 * var(--u)) calc(20 * var(--u));
    min-width: 0;
    overflow: hidden;
    font-size: calc(36 * var(--u));
    font-stretch: 62.5%;
    font-weight: 600;
    line-height: 1.05;
    text-align: center;
    text-transform: uppercase;
    color: var(--ink-2);
  }
  .okeys .wk {
    grid-row: 1 / span 2;
    border: 1px solid var(--hair);
    border-left: 0;
  }
  .okeys .wk:first-child {
    border-left: 1px solid var(--hair);
  }
  .okeys .bk {
    grid-row: 1;
    z-index: 1;
    margin: 0 calc(12 * var(--u));
    align-items: center;
    padding-bottom: 0;
    background: var(--surface-2);
    color: var(--ink);
  }
  .okeys .on {
    background: var(--ink);
    color: var(--bg);
  }
  .comps {
    display: grid;
    grid-template-columns: minmax(0, 2200fr) minmax(0, 1100fr);
    grid-template-rows: auto repeat(3, minmax(0, 1fr)) auto;
    align-items: stretch;
    justify-content: stretch;
    gap: 0;
    padding: 0;
  }
  .comp-head {
    grid-column: 1 / -1;
    display: flex;
    align-items: baseline;
    gap: calc(30 * var(--u));
    padding: calc(30 * var(--u)) calc(36 * var(--u));
    border-bottom: 1px solid var(--hair);
  }
  .comp-row {
    grid-column: 1;
    display: grid;
    grid-template-columns: calc(400 * var(--ux)) minmax(0, 1fr);
    align-items: center;
    border-bottom: 1px solid var(--hair);
    min-height: 0;
  }
  .comp-row > .lbl {
    padding-left: calc(36 * var(--u));
  }
  .comp-cells {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    height: 100%;
    min-height: 0;
  }
  .comp {
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto auto;
    justify-items: center;
    align-items: center;
    gap: calc(10 * var(--u));
    padding: calc(20 * var(--u)) calc(10 * var(--u));
    border-left: 1px solid var(--hair);
    min-height: 0;
    color: var(--off);
  }
  .comp .cglyph {
    height: 100%;
    max-height: calc(120 * var(--u));
    width: auto;
    min-height: 0;
    overflow: visible;
  }
  .cglyph path {
    fill: none;
    stroke: currentColor;
    stroke-width: 7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .cglyph circle {
    fill: currentColor;
  }
  .cglyph text {
    fill: currentColor;
    font-size: 26px;
    font-weight: 700;
  }
  .comp .lbl {
    color: var(--ink-3);
    font-stretch: 62.5%;
    white-space: nowrap;
  }
  .comp .val {
    font-size: calc(54 * var(--u));
    color: var(--ink-3);
  }
  .comp.on {
    color: var(--ink);
  }
  .comp.on .lbl,
  .comp.on .val {
    color: var(--ink);
  }
  .comp.last {
    box-shadow: inset 0 0 0 max(2px, calc(9 * var(--u))) var(--ink);
  }
  .comp-info {
    grid-column: 2;
    grid-row: 2 / span 3;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: calc(24 * var(--u));
    padding: calc(40 * var(--u)) calc(60 * var(--u));
    border-left: 1px solid var(--hair);
    border-bottom: 1px solid var(--hair);
  }
  .cname {
    font-size: calc(140 * var(--u));
    font-stretch: 75%;
    font-weight: 700;
    text-transform: uppercase;
    line-height: 1;
  }
  .ctext {
    font-size: calc(48 * var(--u));
    color: var(--ink-2);
    line-height: 1.3;
  }
  .comp-dots {
    grid-column: 1 / -1;
    display: flex;
    justify-content: center;
    gap: calc(40 * var(--u));
    padding: calc(30 * var(--u));
  }
  .comp-dots span {
    width: calc(40 * var(--u));
    height: calc(40 * var(--u));
    border-radius: 50%;
    border: max(1.5px, calc(6 * var(--u))) solid var(--off);
  }
  .comp-dots span.on {
    background: var(--ink);
    border-color: var(--ink);
  }
  @container ov (aspect-ratio < 1.25) {
    .pboxes,
    .help {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .panel2 {
      grid-template-rows: calc(400 * var(--uy)) minmax(0, 1fr) auto;
    }
    .pbox:nth-child(2) {
      border-right: 0;
    }
    .pbox:nth-child(-n + 2) {
      border-bottom: 1px solid var(--hair);
    }
    .slots {
      grid-template-columns: repeat(8, minmax(0, 1fr));
      grid-template-rows: repeat(4, minmax(0, 1fr));
    }
    .comps {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto repeat(3, minmax(0, 1fr)) auto auto;
    }
    .comp-info {
      grid-column: 1;
      grid-row: 5;
      border-left: 0;
    }
    .comp-dots {
      grid-row: 6;
    }
    .comp-row {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
      align-items: stretch;
    }
    .comp-row > .lbl {
      padding-top: calc(24 * var(--u));
    }
    .sampler {
      grid-template-columns: minmax(0, 1fr) calc(240 * var(--ux));
    }
    .smp-main {
      grid-template-rows: calc(640 * var(--uy)) auto minmax(0, 1fr);
    }
    .smp-top {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      grid-template-rows: repeat(2, minmax(0, 1fr));
    }
    .smp-full {
      grid-column: 1 / -1;
      border-top: 1px solid var(--hair);
    }
    .smp-box:nth-child(3) {
      border-right: 0;
    }
    .lights {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
    }
    .lights > .side {
      border-right: 0;
    }
    .spots {
      grid-template-columns: repeat(4, minmax(0, 1fr));
      grid-template-rows: repeat(4, minmax(0, 1fr));
    }
    .spot {
      width: min(100%, calc(300 * var(--u)));
    }
    .mic {
      grid-template-columns: minmax(0, 1fr) calc(240 * var(--ux));
      grid-template-rows: auto calc(500 * var(--uy)) minmax(0, 1fr);
    }
    .mic-fx {
      grid-column: 1 / -1;
      grid-template-rows: none;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      border-right: 0;
      border-bottom: 1px solid var(--hair);
    }
    .micfx {
      border-bottom: 0;
      border-right: 1px solid var(--hair);
      padding: 0 calc(50 * var(--u));
    }
    .micfx .sq {
      width: calc(140 * var(--u));
      height: calc(140 * var(--u));
    }
  }
`;

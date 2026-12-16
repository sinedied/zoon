/**
 * TE's overview grid, part by part, on zoon's black panel: hairline cells with uppercase legends, the dial glyph
 * lit in its encoder's colour on the page the dials are on and grey elsewhere, the value under it. Everything is
 * sized in TE's canvas units (`--u`, its 3,700-wide canvas: a 300 × 300 cell, a 100-unit dial), so a view only sets
 * `--u` and places the tiles. zoon's additions: an engine's own names with the OP-Z's under them, the zone a knob is
 * in, the held step's locks, the LFO's destination named as the engine names P1 and P2, the sends, marks and keys.
 */

import { docKeyNames, TRACKS } from "@zoon/core";
import { BLACK_KEYS, WHITE_KEYS } from "@zoon/core/play/keys.ts";
import type { KnobView } from "@zoon/core/play/naming.ts";
import { P } from "@zoon/core/play/params.ts";
import { css, html, nothing } from "lit";
import type { LiveStore } from "../../state/live.ts";
import { osName, plugIcon, zonesOf } from "./knobs.ts";
import { dialOf, lastTurned, type Meter, type Overview, type Section } from "./overview.ts";
import { type Dial, GROUPS, swingText, trackLabel } from "./screen-state.ts";
import { teArp, teDial, teEnvelope, teLfoPreview, teShape } from "./te-draw.ts";

export type Fresh = (track: number | null, index: number | null) => boolean;

/** A value as the cell prints it: unused knobs a dash, the LFO's P1/P2 destination named as the engine names them. */
export function cellValue(o: Overview, k: KnobView): string {
  if (k.inert) return "—";
  if (k.index === P.lfoTarget && o.track !== 6) {
    if (k.display === "p1") return o.plug.labels[0];
    if (k.display === "p2") return o.plug.labels[1];
  }
  return k.display;
}

function title(o: Overview, k: KnobView): string {
  const parts = [`${k.label}: ${cellValue(o, k)}`];
  if (k.index !== null) parts.push(`byte ${k.index} = ${k.value}`);
  if (k.zone) parts.push(`zone ${k.zone}`);
  if (k.locked) parts.push("locked on the held step");
  if (k.text) parts.push(k.text);
  return parts.join("\n");
}

function cellClass(base: string, k: KnobView, dial: Dial | null, lit: boolean, fresh: boolean): string {
  return [
    base,
    lit && dial ? `lit ${dial}` : "",
    fresh ? "fresh" : "",
    k.locked ? "locked" : "",
    k.inert ? "inert" : "",
  ].join(" ");
}

/** The legend and, under an engine's own name, the OP-Z's. */
function legend(o: Overview, k: KnobView) {
  const os = osName(o.view, k);
  return html`<span class="lbl"
    >${k.label}${k.sublabel ? html` <span class="sub">${k.sublabel}</span>` : nothing}${
      os ? html` <span class="os">${os}</span>` : nothing
    }</span
  >`;
}

/** The value and, on a knob split in zones, the zone it is in. */
function valueLine(o: Overview, k: KnobView) {
  return html`<span class="vline"
    ><span class="val">${cellValue(o, k)}</span>${k.zone ? html`<span class="zone">${k.zone}</span>` : nothing}</span
  >`;
}

/**
 * One parameter cell: legend top left, the glyph (a dial, the LFO's destination dot, its shape, a word for the
 * arpeggiator's pattern and style), the value under it, the zone it is in.
 */
export function cell(o: Overview, sec: Section, i: number, fresh: Fresh) {
  const k = sec.knobs[i]!;
  const dial = dialOf(sec, i);
  const isFresh = fresh(o.track, k.index);
  let glyph: unknown;
  if (k.index === P.lfoTarget && o.track !== 6) {
    glyph = html`<span class="dot"></span>`;
  } else if (k.index === P.lfoShape && o.track !== 6) {
    glyph = teShape(k.value, sec.lit, dial ?? "red");
  } else if (o.track === 6 && (k.index === P.lfoSpeed || k.index === P.lfoTarget)) {
    glyph = html`<span class="word">${k.display}</span>`;
  } else {
    glyph = teDial(k.value, { dial, lit: sec.lit, fresh: isFresh, inert: k.inert });
  }
  const word = o.track === 6 && (k.index === P.lfoSpeed || k.index === P.lfoTarget);
  return html`<div class=${cellClass("cell", k, dial, sec.lit, isFresh)} title=${title(o, k)}>
    ${legend(o, k)}
    <span class="glyph">${glyph}</span>
    ${word ? (k.zone ? html`<span class="vline"><span class="zone">${k.zone}</span></span>` : nothing) : valueLine(o, k)}
  </div>`;
}

/** A row of a section's four cells. */
export function cells(o: Overview, sec: Section | undefined, fresh: Fresh) {
  if (!sec) return nothing;
  return html`<div class=${`cells ${sec.lit ? "sel" : ""}`}>${sec.knobs.map((_, i) => cell(o, sec, i, fresh))}</div>`;
}

/** The section's name in the label column, the sound's with the plug under it. */
export function sectionLabel(text: string, extra: unknown = nothing) {
  return html`<div class="side"><span class="sec">${text}</span>${extra}</div>`;
}

export function plugBlock(store: LiveStore, o: Overview) {
  const p = o.plug;
  const src = p.source === "zoon" ? "zoon" : p.source === "sample" ? "your samples" : "";
  return html`<span class="plug">${plugIcon(store, p)}<span class="pname">${p.name}</span></span>
    ${src ? html`<span class="src">${src}</span>` : nothing}`;
}

/** The envelope's curve and its four values under it. */
export function envelopeTile(o: Overview, fresh: Fresh, opts: { label?: boolean } = {}) {
  const sec = o.sections.envelope;
  if (!sec) return nothing;
  const drum = o.kind === "drum";
  return html`<section class="tile env" aria-label="envelope">
    ${opts.label === false ? nothing : sectionLabel("envelope")}
    <div class=${`envbox ${sec.lit ? "sel" : ""}`}>
      <div class="curve">${teEnvelope(o.view.bytes, drum, sec.lit)}</div>
      <div class="envvals">
        ${sec.knobs.map((k, i) => {
          const dial = dialOf(sec, i);
          const isFresh = fresh(o.track, k.index);
          return html`<div class=${cellClass("ev", k, dial, sec.lit, isFresh)} title=${title(o, k)}>
            <span class="lbl">${k.label}</span>${valueLine(o, k)}
          </div>`;
        })}
      </div>
    </div>
  </section>`;
}

/** The LFO (or arpeggiator) row, with TE's running preview of the wave. */
export function lfoTile(o: Overview, fresh: Fresh, t: number, tempo: number, opts: { preview?: boolean } = {}) {
  const sec = o.sections.lfo ?? o.sections.arp;
  if (!sec) return nothing;
  return html`<section class="tile lfo" aria-label=${sec.title}>
    ${sectionLabel(sec.title)}
    <div class=${`lfobox ${sec.lit ? "sel" : ""}`}>
      ${sec.knobs.map((_, i) => cell(o, sec, i, fresh))}
      ${
        opts.preview === false
          ? nothing
          : html`<div class="preview">
              ${sec.key === "arp" ? teArp(o.view.bytes, sec.lit) : teLfoPreview(o.view.bytes, t, tempo, sec.lit)}
            </div>`
      }
    </div>
  </section>`;
}

/** A dial gliding along a line (TE's pan and level): `fill` draws the groove up to it. */
function slider(o: Overview, sec: Section, i: number, fresh: Fresh, opts: { ends?: [string, string]; fill?: boolean }) {
  const k = sec.knobs[i]!;
  const dial = dialOf(sec, i);
  const isFresh = fresh(o.track, k.index);
  const pos = `${((k.value / 255) * 100).toFixed(1)}%`;
  return html`<div class=${cellClass("slide", k, dial, sec.lit, isFresh)} title=${title(o, k)}>
    <div class="rail" style=${`--at: ${pos}`}>
      ${opts.ends ? html`<span class="end l">${opts.ends[0]}</span><span class="end r">${opts.ends[1]}</span>` : nothing}
      <span class="groove">${opts.fill ? html`<span class="fill"></span>` : nothing}</span>
      <span class="knobdot"><svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="40" /><line x1="50" y1="28" x2="50" y2="72" /><line x1="28" y1="50" x2="72" y2="50" /></svg></span>
    </div>
    ${valueLine(o, k)}
  </div>`;
}

/** The mix: FX sends, pan, level (TE's amp block). */
export function mixTile(o: Overview, fresh: Fresh) {
  const sec = o.sections.mix;
  if (!sec) return nothing;
  const [pan, level] = [sec.knobs[2]!, sec.knobs[3]!];
  const side = (k: KnobView) => {
    const os = osName(o.view, k);
    return html`<div class="mixlbl">${k.label}${os ? html`<span class="os">${os} on the OP-Z</span>` : nothing}</div>`;
  };
  return html`<section class=${`tile mix ${sec.lit ? "sel" : ""}`} aria-label="mix">
    <div class="mixlbl">fx send</div>
    ${cell(o, sec, 0, fresh)} ${cell(o, sec, 1, fresh)} ${side(pan)}
    ${slider(o, sec, 2, fresh, { ends: pan.bipolar ? ["L", "R"] : undefined })} ${side(level)}
    ${slider(o, sec, 3, fresh, { fill: true })}
  </section>`;
}

/** The track's settings (TE's track column), or the held step's. */
export function trackTile(o: Overview, fresh: Fresh, knobs?: readonly KnobView[]) {
  const sec = o.sections.track;
  if (o.held) {
    const h = o.held;
    return html`<section class="tile trk held" aria-label=${`step ${h.step + 1}`}>
      <div class="row"><span class="lbl">step</span><span class="val big">${h.step + 1}</span></div>
      <div class="row"><span class="lbl">note length</span><span class="val">${h.length ?? "—"}</span></div>
      <div class="row"><span class="lbl">timing</span><span class="val">${h.timing ?? "—"}</span></div>
      <div class="row">
        <span class="lbl">locks</span><span class="val">${h.locks}</span>
        <span class="zone">${h.notes.length} ${h.notes.length === 1 ? "note" : "notes"}</span>
      </div>
    </section>`;
  }
  if (!sec) return nothing;
  const list = knobs ?? sec.knobs;
  return html`<section class=${`tile trk ${sec.lit ? "sel" : ""}`} aria-label="track" style=${`--rows: ${list.length}`}>
    ${list.map((k) => {
      const i = sec.knobs.indexOf(k);
      const dial = dialOf(sec, i);
      const isFresh = fresh(o.track, k.index);
      return html`<div class=${cellClass("row", k, dial, sec.lit, isFresh)} title=${title(o, k)}>
        <span class="lbl"><span class="mark"></span>${k.label}</span>
        ${valueLine(o, k)}
      </div>`;
    })}
  </section>`;
}

/** Vertical meters (TE's FX sends, the mixer). */
export function meters(list: readonly Meter[], fresh: Fresh, opts: { lit?: boolean } = {}) {
  return list.map(
    (m) => html`<div class=${`meter ${opts.lit ? "on" : ""} ${fresh(m.track, m.index) ? "fresh" : ""}`}>
      <span class="lbl">${m.label}</span>
      <span class="shaft" style=${`--at: ${((m.value / 255) * 100).toFixed(1)}%`}>
        <span class="fill"></span><span class="cap"></span>
      </span>
      <span class="val">${m.display}</span>
    </div>`,
  );
}

/** FX1/FX2: the tracks' sends into it, then the tape's (TE's FX panel). */
export function sendsTile(o: Overview, fresh: Fresh) {
  if (!o.sends) return nothing;
  return html`<section class="tile sends" aria-label="sends">
    ${sectionLabel("sends", html`<span class="hint">into ${trackLabel(o.track)}</span>`)}
    <div class="meters">${meters(o.sends, fresh)}</div>
  </section>`;
}

/** One FX knob shown on its own (TE's timing and dry level cells). */
export function soloCell(o: Overview, k: KnobView | null, fresh: Fresh, cls = "") {
  if (!k) return nothing;
  const sec = o.sections.track!;
  const i = sec.knobs.indexOf(k);
  const dial = dialOf(sec, i);
  const isFresh = fresh(o.track, k.index);
  return html`<div class=${cellClass(`cell solo ${cls}`, k, dial, sec.lit, isFresh)} title=${title(o, k)}>
    ${legend(o, k)}
    <span class="glyph">${
      k.index === null
        ? html`<span class="word">${cellValue(o, k)}</span>`
        : teDial(k.value, { dial, lit: sec.lit, fresh: isFresh })
    }</span>
    ${k.index === null ? nothing : valueLine(o, k)}
  </div>`;
}

/** The marked tracks as lights, `perRow` a row. */
export function markRow(o: Overview, perRow?: number) {
  if (!o.marked) return nothing;
  const n = perRow ?? (o.marked.length > 8 ? 5 : o.marked.length);
  return html`<div class="markrow" style=${`--n: ${n}`}>
    ${o.marked.map(
      (m) => html`<span class=${`mk ${m.on ? "on" : ""}`}>
        <span class="led"></span><span class="lbl">${m.label}</span>
      </span>`,
    )}
  </div>`;
}

/** The tape's marked tracks, or the ones master's notes transpose. */
export function marksTile(o: Overview) {
  if (!o.marked) return nothing;
  const name = o.kind === "tape" ? "into tape" : "transposes";
  const hint = o.kind === "tape" ? "the tracks the tape takes" : "the tracks master's notes move";
  return html`<section class="tile marks" aria-label=${name}>
    ${sectionLabel(name, html`<span class="hint">${hint}</span>`)} ${markRow(o)}
  </section>`;
}

/** Master: the mixer's groups and the volume knob, as meters. */
export function mixerTile(o: Overview, fresh: Fresh) {
  if (!o.mixer?.length) return nothing;
  return html`<section class="tile mixer" aria-label="mixer">
    <div class="mixlbl">mixer</div>
    <div class="meters">${meters(o.mixer, fresh)}</div>
  </section>`;
}

/** A zoon engine's 24 keys, F to E twice: the 14 white keys and the 10 black ones over their seams. */
export function keyboard(o: Overview) {
  const m = o.plug.manifest;
  const names = m ? docKeyNames(m) : null;
  if (!m || !names) return nothing;
  return html`<div class="kb">
    ${WHITE_KEYS.map((k, i) => html`<span class="wk" style=${`grid-column: ${2 * i + 1} / span 2`}>${names[k]}</span>`)}
    ${BLACK_KEYS.map((k) => {
      const after = WHITE_KEYS.filter((w) => w < k).length;
      return html`<span class="bk" style=${`grid-column: ${2 * after} / span 2`}>${names[k]}</span>`;
    })}
  </div>`;
}

/** The keys' tile: what they set, then the keyboard. */
export function keysTile(o: Overview) {
  const kb = keyboard(o);
  if (kb === nothing) return nothing;
  const keys = o.plug.manifest?.doc?.keys || null;
  return html`<section class="tile keys" aria-label="keys">
    ${sectionLabel("keys", keys ? html`<span class="hint">${keys.name}</span>` : nothing)} ${kb}
  </section>`;
}

/** The 16 steps: numbers, trig dots, the playhead's box (yellow, red on a held step), the steps past the count dim. */
export function seqTile(o: Overview) {
  const s = o.seq;
  const at = s.held ?? s.head;
  return html`<section class="tile seq" aria-label="sequencer">
    <span class="sec">sequencer</span>
    ${
      at !== null
        ? html`<span class=${`now ${s.held !== null ? "held" : ""}`} style=${`grid-column: ${at + 2}`}></span>`
        : nothing
    }
    ${s.trigs.map(
      (on, i) =>
        html`<span class=${`num ${i >= s.count ? "past" : ""}`} style=${`grid-column: ${i + 2}`}>${i + 1}</span>
          <span class=${`trig ${on ? "on" : ""} ${i >= s.count ? "past" : ""}`} style=${`grid-column: ${i + 2}`}></span>`,
    )}
    <span class="len" style=${`grid-column: 2 / span ${s.count}`}></span>
  </section>`;
}

/** TE's scale line: step count, step length, the track's length. */
export function scaleLine(o: Overview) {
  const s = o.seq;
  return html`<div class="scale">
    <span><span class="lbl">step count</span><span class="val">${s.count}</span></span>
    <span><span class="lbl">step len</span><span class="val">${s.stepLength}</span></span>
    <span class="sum"><span class="lbl">track len</span><span class="val">${s.trackLength}</span></span>
  </div>`;
}

/** The knob just turned on this track, large, with its zones and the engine's line about it. */
export function turnedBlock(store: LiveStore, o: Overview, opts: { recent?: number } = {}) {
  const last = lastTurned(store, o);
  const recent = opts.recent ?? 4000;
  if (!last || last.age > recent) {
    return html`<div class="turned idle"><span class="lbl">turn a knob</span>
      <span class="hint">its name, value and zone show here</span></div>`;
  }
  const k = last.knob;
  const zones = zonesOf(o.view, k);
  return html`<div class="turned">
    <span class="lbl">${k.label}</span>
    ${osName(o.view, k) ? html`<span class="os">${osName(o.view, k)} on the OP-Z</span>` : nothing}
    <span class="big">${cellValue(o, k)}</span>
    <span class="byte">byte ${k.index} · ${k.value}${k.locked ? " · locked" : ""}</span>
    ${
      zones.length > 1
        ? html`<span class="zstrip">${zones.map(
            (z) =>
              html`<span class=${k.value >= z.from && k.value <= z.to ? "on" : ""} style=${`flex: ${z.to - z.from + 1}`}
                >${z.name}</span
              >`,
          )}</span>`
        : nothing
    }
    ${k.text ? html`<span class="text">${k.text}</span>` : nothing}
  </div>`;
}

/** The device line: project and pattern, tempo, playing, battery. */
export function statusLine(store: LiveStore) {
  const m = store.model;
  const g = m.global?.block;
  return html`<span class="status">
    ${g ? html`<span>${g.tempo} bpm</span>` : nothing}
    <span class=${m.play?.playing ? "play on" : "play"}>${m.play?.playing ? "play" : "stop"}</span>
    ${m.synth ? html`<span>${m.synth.battery}%</span>` : nothing}
  </span>`;
}

/** The track's name over the grid (TE's), the project on the left, the device on the right. */
export function headRow(store: LiveStore, o: Overview | null) {
  const m = store.model;
  const held = m.ui?.heldStep ?? null;
  return html`<header class="head">
    <span class="where">${m.chain ? html`project ${m.chain.project} · pattern ${m.chain.pattern}` : nothing}</span>
    <h2 class="tname">${o ? TRACKS[o.track]!.label : trackLabel(m.activeTrack)}${
      held !== null ? html` <span class="stepflag">step ${held + 1}</span>` : nothing
    }</h2>
    ${statusLine(store)}
  </header>`;
}

/** TE's tempo screen in the grid: bpm, swing, metronome. */
export function tempoTile(store: LiveStore) {
  const g = store.model.global?.block;
  if (!g) return nothing;
  return html`<section class="tile held-screen" aria-label="tempo">
    <div class="hs-big"><span class="lbl">tempo</span><span class="num">${g.tempo}</span><span class="lbl">bpm</span></div>
    <div class="hs-cells">
      <div class="cell"><span class="lbl">swing</span><span class="glyph">${teDial(g.swing, { dial: "green", lit: true })}</span><span class="val">${swingText(g.swing)}</span></div>
      <div class="cell"><span class="lbl">metronome</span><span class="glyph">${teDial(g.metronomeLevel, { dial: "blue", lit: true })}</span><span class="val">${g.metronomeLevel ? Math.round((g.metronomeLevel * 100) / 255) : "off"}</span></div>
    </div>
  </section>`;
}

/** TE's mixer in the grid: the eight instrument tracks' levels, then the groups. */
export function mixerScreenTile(store: LiveStore, fresh: Fresh) {
  const g = store.model.global?.block;
  const mutes = store.model.mutes();
  const list: Meter[] = TRACKS.slice(0, 8).map((t) => {
    const v = store.model.sound(t.index)?.bytes[P.level] ?? 0;
    const muted = (mutes?.[t.index] ?? 0) !== 0;
    return {
      track: t.index,
      index: P.level,
      label: t.label,
      value: muted ? 0 : v,
      display: muted ? "mute" : String(Math.round((v * 100) / 255)),
    };
  });
  const groups: Meter[] = g
    ? GROUPS.map((label, i) => ({
        track: null,
        index: null,
        label,
        value: g.groups[i]!,
        display: String(Math.round((g.groups[i]! * 100) / 255)),
      }))
    : [];
  return html`<section class="tile held-screen" aria-label="mixer">
    <div class="hs-meters">
      <div class="meters">${meters(list, fresh, { lit: true })}</div>
      <div class="meters groups">${meters(groups, fresh)}</div>
    </div>
  </section>`;
}

/** TE's project screen in the grid: project, pattern, the chain. */
export function projectTile(store: LiveStore) {
  const c = store.model.chain;
  if (!c) return nothing;
  return html`<section class="tile held-screen" aria-label="project">
    <div class="hs-big"><span class="lbl">project</span><span class="num">${c.project}</span></div>
    <div class="hs-big"><span class="lbl">pattern</span><span class="num">${c.pattern}</span></div>
    <div class="hs-chain"><span class="lbl">chain</span>
      <span class="links">${c.chain.map((p) => html`<span class=${p === c.pattern ? "on" : ""}>${p}</span>`)}</span>
    </div>
  </section>`;
}

/** The grid's look, in TE units: views set `--u` (one canvas unit) and lay the tiles out. */
export const gridStyles = css`
  :host {
    --hair: #34373c;
    --off: #63666c;
    --sel: var(--ink);
  }
  .tile {
    position: relative;
    min-width: 0;
    min-height: 0;
    background: var(--bg);
    grid-auto-rows: minmax(0, 1fr);
  }
  .lbl,
  .sec,
  .mixlbl,
  .src,
  .hint,
  .zone,
  .os,
  .sub {
    text-transform: uppercase;
    font-stretch: 75%;
    letter-spacing: 0.03em;
    line-height: 1;
  }
  .lbl,
  .mixlbl {
    font-size: calc(52 * var(--u));
    font-weight: 600;
    color: var(--ink-2);
  }
  .sec {
    font-size: calc(58 * var(--u));
    font-weight: 700;
    color: var(--ink);
  }
  .hint,
  .os,
  .sub,
  .src {
    font-size: calc(38 * var(--u));
    font-weight: 600;
    color: var(--ink-3);
  }
  .val {
    font-size: calc(62 * var(--u));
    font-stretch: 87.5%;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    color: var(--ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }
  .zone {
    font-size: calc(38 * var(--u));
    font-weight: 700;
    color: var(--ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }

  /* the label column */
  .side {
    display: flex;
    flex-direction: column;
    gap: calc(16 * var(--u));
    padding: calc(28 * var(--u)) calc(36 * var(--u));
    border-right: 1px solid var(--hair);
    min-width: 0;
  }
  .plug {
    display: flex;
    align-items: center;
    gap: calc(20 * var(--u));
    min-width: 0;
  }
  .plug .icon {
    width: calc(78 * var(--u));
    height: calc(78 * var(--u));
    flex: none;
    display: inline-block;
    background: var(--ink);
    mask: var(--icon) center / contain no-repeat;
  }
  .pname {
    font-size: calc(84 * var(--u));
    font-stretch: 75%;
    font-weight: 700;
    line-height: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* a parameter cell: legend, glyph, value */
  .cells {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    grid-auto-rows: minmax(0, 1fr);
    min-height: 0;
  }
  .cell {
    position: relative;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    justify-items: center;
    padding: calc(20 * var(--u)) calc(18 * var(--u)) calc(18 * var(--u));
    border-right: 1px solid var(--hair);
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }
  .cell:last-child {
    border-right: 0;
  }
  .cell > .lbl {
    grid-row: 1;
    justify-self: start;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-stretch: 62.5%;
  }
  .cell > .glyph {
    grid-row: 2;
  }
  .cell > .vline {
    grid-row: 3;
  }
  .lbl .os,
  .lbl .sub {
    margin-left: 0.25em;
  }
  .vline {
    display: flex;
    align-items: baseline;
    justify-content: center;
    gap: calc(12 * var(--u));
    max-width: 100%;
    min-width: 0;
  }
  .vline .val {
    flex: none;
    max-width: none;
    overflow: visible;
  }
  .vline .zone {
    flex: 0 1 auto;
    min-width: 0;
  }
  .glyph {
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    place-items: center;
    width: 100%;
    min-height: 0;
    padding: calc(10 * var(--u)) 0;
  }
  .glyph svg {
    min-height: 0;
    height: 100%;
    max-height: calc(104 * var(--u));
    width: auto;
    max-width: 100%;
    overflow: visible;
  }
  .word {
    font-size: calc(70 * var(--u));
    font-stretch: 75%;
    font-weight: 700;
    text-transform: uppercase;
    line-height: 1;
    text-align: center;
  }
  .cell.lit .word {
    color: var(--c);
  }
  .dot {
    width: calc(50 * var(--u));
    height: calc(50 * var(--u));
    border-radius: 50%;
    background: var(--off);
  }
  .lit .dot {
    background: var(--c);
  }

  /* the colours: lit in the encoder's, grey otherwise */
  .green {
    --c: var(--green-fill);
  }
  .blue {
    --c: var(--blue-fill);
  }
  .yellow {
    --c: var(--yellow-fill);
  }
  .red {
    --c: var(--red-fill);
  }
  .te-dial .disc {
    fill: var(--off);
  }
  .te-dial .arm {
    stroke: var(--off);
    stroke-width: 7;
    stroke-linecap: butt;
  }
  .te-dial .plus line {
    stroke: var(--bg);
    stroke-width: 6;
  }
  .te-dial .ring {
    fill: none;
    stroke: var(--off);
    stroke-width: 3;
    stroke-dasharray: 4 7;
  }
  .te-dial.green {
    --c: var(--green-fill);
  }
  .te-dial.blue {
    --c: var(--blue-fill);
  }
  .te-dial.yellow {
    --c: var(--yellow-fill);
  }
  .te-dial.red {
    --c: var(--red-fill);
  }
  .te-dial:not(.off) .disc {
    fill: var(--c);
  }
  .te-dial:not(.off) .arm {
    stroke: var(--c);
  }
  .te-shape {
    overflow: visible;
  }
  .te-shape path {
    fill: none;
    stroke: var(--off);
    stroke-width: 6;
    stroke-linejoin: round;
  }
  .te-shape:not(.off) path {
    stroke: var(--c);
  }
  .te-shape.red {
    --c: var(--red-fill);
  }

  /* a turned knob: TE's frame in its colour */
  .fresh::after {
    content: "";
    position: absolute;
    z-index: 2;
    inset: 0;
    border: max(2px, calc(9 * var(--u))) solid var(--c, var(--ink));
    pointer-events: none;
  }
  .locked > .val::before,
  .locked .val::before {
    content: "";
    display: inline-block;
    width: 0.42em;
    height: 0.42em;
    margin-right: 0.3em;
    vertical-align: 0.12em;
    border-radius: 50%;
    background: var(--red-fill);
  }
  .inert .val,
  .inert .lbl {
    color: var(--ink-3);
  }

  /* the page the dials are on: TE's selection frame */
  .sel {
    position: relative;
  }
  .sel::before {
    content: "";
    position: absolute;
    inset: 0;
    border: max(2px, calc(10 * var(--u))) solid var(--sel);
    pointer-events: none;
    z-index: 1;
  }

  /* envelope */
  .env {
    display: grid;
    grid-template-columns: calc(500 * var(--ux)) minmax(0, 1fr);
  }
  .envbox {
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    min-width: 0;
  }
  .curve {
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    place-items: center;
    padding: calc(36 * var(--u)) calc(40 * var(--u)) calc(20 * var(--u));
    min-height: 0;
  }
  .te-env {
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow: visible;
  }
  .te-env .dash {
    stroke: var(--hair);
    stroke-width: 2;
    stroke-dasharray: 8 10;
  }
  .te-env .guide {
    stroke: var(--off);
    stroke-width: 2.5;
    stroke-dasharray: 8 8;
  }
  .te-env .base {
    stroke: var(--off);
    stroke-width: 3;
  }
  .te-env .seg {
    fill: none;
    stroke: var(--off);
    stroke-width: 5;
  }
  .te-env .mark {
    fill: var(--off);
  }
  .te-env .handle circle {
    fill: var(--off);
  }
  .te-env .handle line {
    stroke: var(--bg);
    stroke-width: 5;
  }
  .te-env .green {
    --c: var(--green-fill);
  }
  .te-env .blue {
    --c: var(--blue-fill);
  }
  .te-env .yellow {
    --c: var(--yellow-fill);
  }
  .te-env .red {
    --c: var(--red-fill);
  }
  .te-env .seg:not(.off) {
    stroke: var(--c);
  }
  .te-env .handle:not(.off) circle {
    fill: var(--c);
  }
  .envvals {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    border-top: 1px solid var(--hair);
  }
  .ev {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: start;
    gap: calc(12 * var(--u));
    padding: calc(22 * var(--u)) calc(22 * var(--u));
    border-right: 1px solid var(--hair);
    min-width: 0;
  }
  .ev:last-child {
    border-right: 0;
  }
  .ev.lit .lbl {
    color: var(--c);
  }
  .ev .lbl {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-stretch: 62.5%;
  }
  .ev .vline,
  .trk .vline {
    justify-content: start;
  }

  /* LFO */
  .lfo {
    display: grid;
    grid-template-columns: calc(500 * var(--ux)) minmax(0, 1fr);
  }
  .lfobox {
    display: grid;
    grid-auto-rows: minmax(0, 1fr);
    min-height: 0;
    grid-template-columns: repeat(4, calc(300 * var(--ux))) minmax(0, 1fr);
    min-width: 0;
  }
  .preview {
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    place-items: center;
    padding: calc(40 * var(--u)) calc(50 * var(--u));
    min-width: 0;
    min-height: 0;
  }
  .te-preview {
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow: visible;
  }
  .te-preview .axis {
    stroke: var(--hair);
    stroke-width: 3;
  }
  .te-preview .wave {
    fill: none;
    stroke: var(--off);
    stroke-width: 5;
    stroke-linejoin: round;
  }
  .te-preview.lit .wave {
    stroke: var(--led-purple);
  }
  .te-preview .wave.flat {
    stroke-dasharray: 10 12;
  }
  .te-preview .run {
    fill: var(--ink);
  }
  .te-arp {
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow: visible;
  }
  .te-arp .oct {
    stroke: var(--hair);
    stroke-width: 3;
    stroke-dasharray: 8 10;
  }
  .te-arp rect {
    fill: var(--off);
  }
  .te-arp.lit rect {
    fill: var(--led-purple);
  }

  /* mix (TE's amp block) */
  .mix {
    display: grid;
    grid-template-columns: calc(500 * var(--ux)) repeat(2, minmax(0, 1fr));
    grid-template-rows: repeat(3, minmax(0, 1fr));
  }
  .mixlbl {
    display: flex;
    flex-direction: column;
    gap: calc(12 * var(--u));
    padding: calc(28 * var(--u)) calc(36 * var(--u));
    border-right: 1px solid var(--hair);
  }
  .mix > .mixlbl:not(:first-child),
  .mix > .slide {
    border-top: 1px solid var(--hair);
  }
  .mix > .cell + .cell {
    border-right: 0;
  }
  .slide {
    position: relative;
    grid-column: span 2;
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    padding: calc(20 * var(--u)) calc(40 * var(--u)) calc(18 * var(--u));
    min-width: 0;
  }

  .rail {
    position: relative;
    align-self: center;
    height: calc(90 * var(--u));
    margin: 0 calc(70 * var(--u));
  }
  .groove {
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    height: max(2px, calc(8 * var(--u)));
    transform: translateY(-50%);
    background: var(--hair);
  }
  .groove .fill {
    position: absolute;
    inset: 0 auto 0 0;
    width: var(--at);
    background: var(--off);
  }
  .lit .groove .fill {
    background: var(--c);
  }
  .knobdot {
    position: absolute;
    top: 50%;
    left: var(--at);
    width: calc(76 * var(--u));
    height: calc(76 * var(--u));
    transform: translate(-50%, -50%);
  }
  .knobdot svg {
    display: block;
    width: 100%;
    height: 100%;
  }
  .knobdot circle {
    fill: var(--off);
  }
  .knobdot line {
    stroke: var(--bg);
    stroke-width: 9;
  }
  .lit .knobdot circle {
    fill: var(--c);
  }
  .end {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    font-size: calc(40 * var(--u));
    font-weight: 700;
    color: var(--ink-3);
  }
  .end.l {
    right: calc(100% + 22 * var(--u));
  }
  .end.r {
    left: calc(100% + 22 * var(--u));
  }

  /* the track column */
  .trk {
    display: grid;
    grid-template-rows: repeat(var(--rows, 4), minmax(0, 1fr));
  }
  .trk .row {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: calc(22 * var(--u));
    padding: 0 calc(40 * var(--u));
    border-bottom: 1px solid var(--hair);
    min-width: 0;
  }
  .trk .row:last-child {
    border-bottom: 0;
  }
  .trk .row .lbl {
    display: flex;
    align-items: center;
    gap: calc(16 * var(--u));
    font-stretch: 62.5%;
    white-space: nowrap;
  }
  .trk .mark {
    width: calc(26 * var(--u));
    height: calc(26 * var(--u));
    border-radius: 50%;
    background: var(--hair);
    flex: none;
  }
  .trk .row.lit .mark {
    background: var(--c);
  }
  .trk .val {
    font-size: calc(80 * var(--u));
  }
  .trk .val.big {
    font-size: calc(150 * var(--u));
    font-stretch: 75%;
    color: var(--red-fill);
  }
  .trk.held {
    box-shadow: inset 0 0 0 max(2px, calc(10 * var(--u))) var(--red-fill);
  }

  /* meters: sends, mixer */
  .sends {
    display: grid;
    grid-template-columns: calc(500 * var(--ux)) minmax(0, 1fr);
  }
  .mixer {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
  }
  .mixer .mixlbl {
    border-right: 0;
  }
  .meters {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    grid-auto-rows: minmax(0, 1fr);
    min-width: 0;
    min-height: 0;
  }
  .sends .meters {
    grid-template-columns: repeat(8, minmax(0, 300fr)) minmax(0, 400fr);
  }
  .meter {
    position: relative;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr) auto;
    justify-items: center;
    gap: calc(22 * var(--u));
    padding: calc(24 * var(--u)) 0 calc(28 * var(--u));
    border-right: 1px solid var(--hair);
    min-width: 0;
  }
  .meter:last-child {
    border-right: 0;
  }
  .shaft {
    position: relative;
    width: max(3px, calc(12 * var(--u)));
    margin: calc(36 * var(--u)) 0;
    background: var(--hair);
  }
  .shaft .fill {
    position: absolute;
    inset: auto 0 0 0;
    height: var(--at);
    background: var(--off);
  }
  .shaft .cap {
    position: absolute;
    left: 50%;
    bottom: var(--at);
    width: calc(70 * var(--u));
    height: calc(70 * var(--u));
    border-radius: 50%;
    background: var(--ink-2);
    transform: translate(-50%, 50%);
  }
  .meter.on .fill,
  .meter.fresh .fill {
    background: var(--ink-2);
  }
  .meter.fresh .cap {
    background: var(--ink);
    box-shadow: 0 0 0 max(2px, calc(9 * var(--u))) var(--bg), 0 0 0 max(3px, calc(18 * var(--u))) var(--ink);
  }
  .meter .lbl {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 0 calc(8 * var(--u));
  }
  .mixer .meters {
    padding: 0 calc(20 * var(--u));
  }

  /* marks: into tape, transposed by master */
  .marks {
    display: grid;
    grid-template-columns: calc(500 * var(--ux)) minmax(0, 1fr);
  }
  .markrow {
    display: grid;
    grid-template-columns: repeat(var(--n, 5), minmax(0, 1fr));
    align-content: center;
    gap: calc(40 * var(--u)) 0;
    padding: calc(30 * var(--u)) 0;
  }
  .mk {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: calc(18 * var(--u));
  }
  .mk .led {
    width: calc(60 * var(--u));
    height: calc(60 * var(--u));
    border-radius: 50%;
    border: max(1.5px, calc(6 * var(--u))) solid var(--off);
  }
  .mk.on .led {
    background: var(--ink);
    border-color: var(--ink);
  }
  .mk:not(.on) .lbl {
    color: var(--ink-3);
  }

  /* keys */
  .keys {
    display: grid;
    grid-template-columns: calc(500 * var(--ux)) minmax(0, 1fr);
  }
  .kb {
    display: grid;
    grid-template-columns: repeat(28, minmax(0, 1fr));
    grid-template-rows: repeat(2, minmax(0, 1fr));
    min-width: 0;
  }
  .wk,
  .bk {
    display: flex;
    align-items: end;
    justify-content: center;
    padding: 0 calc(6 * var(--u)) calc(22 * var(--u));
    min-width: 0;
    overflow: hidden;
    font-size: calc(34 * var(--u));
    font-stretch: 75%;
    font-weight: 600;
    line-height: 1.05;
    text-align: center;
    color: var(--ink-2);
  }
  .wk {
    grid-row: 1 / span 2;
    border-right: 1px solid var(--hair);
  }
  .bk {
    grid-row: 1;
    z-index: 1;
    margin: 0 calc(16 * var(--u));
    background: var(--surface-2);
    color: var(--ink);
    align-items: center;
    padding-bottom: 0;
  }

  /* the sequencer */
  .seq {
    display: grid;
    grid-template-columns: calc(100 * var(--ux)) repeat(16, minmax(0, 1fr));
    grid-template-rows: repeat(3, minmax(0, 1fr));
    align-items: center;
  }
  .seq .sec {
    grid-column: 1 / -1;
    grid-row: 1;
    padding-left: calc(150 * var(--u));
  }
  .seq .num {
    grid-row: 2;
    justify-self: center;
    font-size: calc(44 * var(--u));
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--ink-3);
  }
  .seq .trig {
    grid-row: 3;
    justify-self: center;
    width: calc(54 * var(--u));
    height: calc(54 * var(--u));
    border-radius: 50%;
    border: max(1.5px, calc(6 * var(--u))) solid var(--off);
    z-index: 1;
  }
  .seq .trig.on {
    background: var(--ink);
    border-color: var(--ink);
  }
  .seq .past {
    opacity: 0.3;
  }
  .seq .now {
    grid-row: 2 / span 2;
    align-self: stretch;
    border: max(2px, calc(10 * var(--u))) solid var(--yellow-fill);
  }
  .seq .now.held {
    border-color: var(--red-fill);
  }
  .seq .len {
    grid-row: 3;
    align-self: end;
    height: max(2px, calc(8 * var(--u)));
    margin-bottom: calc(10 * var(--u));
    background: var(--hair);
  }

  /* the scale line under the grid */
  .scale {
    display: flex;
    gap: calc(260 * var(--u));
    align-items: center;
    padding: 0 calc(200 * var(--u));
  }
  .scale {
    flex-wrap: wrap;
    row-gap: calc(20 * var(--u));
  }
  .scale > span {
    display: flex;
    flex: none;
    align-items: baseline;
    gap: calc(40 * var(--u));
  }
  .scale .val {
    overflow: visible;
  }
  .scale .sum {
    margin-left: auto;
  }

  /* zoon's column: the engine, the knob turned */
  .zoon {
    display: flex;
    flex-direction: column;
    gap: calc(40 * var(--u));
    padding: calc(40 * var(--u)) calc(36 * var(--u));
    min-width: 0;
  }
  .zoon .icon {
    width: calc(150 * var(--u));
    height: calc(150 * var(--u));
    display: inline-block;
    background: var(--ink);
    mask: var(--icon) center / contain no-repeat;
  }
  .zoon .ztype {
    font-size: calc(44 * var(--u));
    color: var(--ink-2);
    line-height: 1.25;
  }
  .turned {
    display: flex;
    flex-direction: column;
    gap: calc(14 * var(--u));
    padding-top: calc(36 * var(--u));
    border-top: 1px solid var(--hair);
    min-width: 0;
  }
  .turned .big {
    font-size: calc(120 * var(--u));
    font-stretch: 75%;
    font-weight: 700;
    line-height: 1;
    overflow-wrap: anywhere;
  }
  .turned .byte {
    font-family: var(--font-data);
    font-size: calc(34 * var(--u));
    color: var(--ink-3);
  }
  .turned .text {
    font-size: calc(40 * var(--u));
    line-height: 1.3;
    color: var(--ink-2);
  }
  .turned.idle .lbl {
    color: var(--ink-3);
  }
  .zstrip {
    display: flex;
    gap: 2px;
  }
  .zstrip span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: calc(10 * var(--u)) calc(6 * var(--u));
    background: var(--surface-2);
    color: var(--ink-3);
    font-size: calc(30 * var(--u));
    font-stretch: 75%;
    font-weight: 700;
    text-transform: uppercase;
    text-align: center;
  }
  .zstrip span.on {
    background: var(--ink);
    color: var(--bg);
  }

  /* the head row */
  .head {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    gap: calc(60 * var(--u));
    padding-right: var(--head-end, 0px);
  }
  .where,
  .status {
    font-size: calc(46 * var(--u));
    font-stretch: 87.5%;
    font-weight: 600;
    color: var(--ink-2);
  }
  .status {
    display: flex;
    gap: calc(40 * var(--u));
    justify-content: end;
    font-variant-numeric: tabular-nums;
  }
  .play::before {
    content: "";
    display: inline-block;
    width: 0.6em;
    height: 0.6em;
    margin-right: 0.35em;
    background: var(--ink-3);
  }
  .play.on::before {
    background: var(--green-fill);
    clip-path: polygon(0 0, 100% 50%, 0 100%);
  }
  .tname {
    margin: 0;
    font-size: calc(140 * var(--u));
    font-stretch: 75%;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.02em;
    line-height: 1.15;
  }
  .stepflag {
    font-size: 0.5em;
    vertical-align: middle;
    padding: 0.1em 0.4em;
    background: var(--red-fill);
    color: #fff;
  }

  /* a held button's screen */
  .held-screen {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: calc(200 * var(--u));
    padding: calc(60 * var(--u));
  }
  .hs-big {
    display: grid;
    justify-items: center;
    gap: calc(20 * var(--u));
  }
  .hs-big .num {
    font-size: calc(520 * var(--u));
    font-stretch: 75%;
    font-weight: 700;
    line-height: 0.85;
    font-variant-numeric: tabular-nums;
  }
  .hs-cells {
    display: grid;
    grid-template-columns: repeat(2, calc(340 * var(--u)));
    height: calc(340 * var(--u));
    border: 1px solid var(--hair);
  }
  .hs-meters {
    display: flex;
    gap: calc(80 * var(--u));
    width: 100%;
    height: min(100%, calc(900 * var(--u)));
  }
  .hs-meters .meters {
    flex: 8;
  }
  .hs-meters .meters.groups {
    flex: 4;
  }
  .hs-meters .groups {
    border-left: 1px solid var(--hair);
  }
  .hs-chain {
    display: grid;
    gap: calc(30 * var(--u));
  }
  .hs-chain .links {
    display: flex;
    flex-wrap: wrap;
    gap: calc(14 * var(--u));
    max-width: calc(1600 * var(--u));
  }
  .hs-chain .links span {
    min-width: calc(110 * var(--u));
    padding: calc(16 * var(--u));
    border: 1px solid var(--hair);
    font-size: calc(60 * var(--u));
    font-weight: 600;
    text-align: center;
  }
  .hs-chain .links span.on {
    background: var(--ink);
    color: var(--bg);
  }
`;

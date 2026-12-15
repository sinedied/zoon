/**
 * Pieces the concepts share: a knob as a dial with its name and value (and the OS's name under an engine's own), a
 * zoon engine's zone strip, the plug's line with its icon, and the held buttons' screens (tempo, mixer, project).
 */

import { TRACKS } from "@zoon/core";
import {
  type KnobView,
  knobDoc,
  knobView,
  type PageView,
  type PlugInfo,
  type TrackView,
} from "@zoon/core/play/naming.ts";
import { css, html, nothing } from "lit";
import type { LiveStore } from "../../state/live.ts";
import { knob } from "./draw.ts";
import { DIALS, type Dial, GROUPS, swingText } from "./screen-state.ts";

/** The OS's name for a knob a zoon engine renamed, to show under the engine's. */
export function osName(view: TrackView, k: KnobView): string | null {
  if (!k.custom || k.index === null || k.index <= 1) return null;
  const plain = knobView({ ...view, plug: { ...view.plug, manifest: null } }, k.index);
  return plain.label !== k.label ? plain.label : null;
}

/** A knob's zones from its engine's doc: each with its share of 0–255. */
export function zonesOf(view: TrackView, k: KnobView): { name: string; from: number; to: number }[] {
  if (k.index === null) return [];
  const doc = knobDoc(view, k.index) || undefined;
  if (!doc?.zones?.length) return [];
  let from = 0;
  return doc.zones.map((z) => {
    const out = { name: z.name, from, to: z.to };
    from = z.to + 1;
    return out;
  });
}

export function zoneStrip(view: TrackView, k: KnobView) {
  const zones = zonesOf(view, k);
  if (zones.length < 2) return nothing;
  return html`<div class="zones" aria-label=${`zone ${k.zone ?? ""}`}>
    ${zones.map(
      (z) =>
        html`<span
          class=${k.value >= z.from && k.value <= z.to ? "zone on" : "zone"}
          style=${`flex: ${z.to - z.from + 1}`}
          >${z.name}</span
        >`,
    )}
  </div>`;
}

/** Under a value: the byte when the value says something else, the zone, a lock. */
export function rawLine(k: KnobView): string {
  const parts = [
    k.display !== String(k.value) && !k.inert ? String(k.value) : "",
    k.zone ?? "",
    k.locked ? "locked" : "",
  ];
  return parts.filter(Boolean).join(" · ") || "\u00a0";
}

/** A dial with its name, its value, what the engine calls it and its zones. */
export function knobBlock(view: TrackView, k: KnobView, dial: Dial | null, fresh: boolean) {
  const os = osName(view, k);
  return html`<div class=${`kb ${fresh ? "fresh" : ""} ${k.locked ? "locked" : ""}`} title=${k.text ?? ""}>
    <div class="dial">${knob(k.value, { dial, bipolar: k.bipolar, inert: k.inert })}</div>
    <div class="kname">${k.label}${k.sublabel ? html` <span class="sub">${k.sublabel}</span>` : nothing}</div>
    ${os ? html`<div class="osname">${os} on the OP-Z</div>` : nothing}
    <div class="kval">${k.inert ? "unused" : k.display}</div>
    <div class="kraw data">${rawLine(k)}</div>
    ${zoneStrip(view, k)}
  </div>`;
}

/** The dials of a page, in encoder order and colour (the track page's settings have none). */
export function pageKnobs(view: TrackView, page: PageView, fresh: (index: number | null) => boolean) {
  return page.knobs.map((k, i) =>
    knobBlock(view, k, page.key === "track" ? (k.index === null ? null : DIALS[i]!) : DIALS[i]!, fresh(k.index)),
  );
}

/** A zoon engine's icon (one colour, drawn in the ink), when the screen knows the engine. */
export function plugIcon(store: LiveStore, plug: PlugInfo) {
  if (plug.source !== "zoon") return nothing;
  const svg = store.engines.find((e) => e.manifest.name === plug.engine)?.icon;
  if (!svg) return nothing;
  // one-colour icons, drawn as a mask in the ink (DESIGN.md: engine spec)
  const url = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  return html`<span class="icon" aria-hidden="true" style=${`--icon: ${url}`}></span>`;
}

export function plugLine(store: LiveStore, plug: PlugInfo) {
  const source = plug.source === "zoon" ? "zoon" : plug.source === "sample" ? "yours" : "";
  return html`<span class="plugline">
    ${plugIcon(store, plug)}
    <span class="pname">${plug.name}</span>
    ${source ? html`<span class="badge">${source}</span>` : nothing}
    ${plug.type ? html`<span class="ptype">${plug.type}</span>` : nothing}
  </span>`;
}

/** TE's tempo screen: bpm, swing, the metronome. */
export function tempoScreen(store: LiveStore) {
  const g = store.model.global?.block;
  if (!g) return nothing;
  return html`<div class="held-screen tempo">
    <div class="big"><span class="num">${g.tempo}</span><span class="unit">bpm</span></div>
    <dl>
      <div><dt class="label">swing</dt><dd>${swingText(g.swing)}</dd></div>
      <div><dt class="label">metronome</dt><dd>${g.metronomeLevel ? `${Math.round((g.metronomeLevel * 100) / 255)}%` : "off"}</dd></div>
    </dl>
  </div>`;
}

/** TE's mixer: the eight instrument tracks' levels, then the groups. */
export function mixerScreen(store: LiveStore, fresh: (track: number, index: number) => boolean) {
  const g = store.model.global?.block;
  const mutes = store.model.mutes();
  return html`<div class="held-screen mixer">
    <div class="faders">
      ${TRACKS.slice(0, 8).map((t) => {
        const level = store.model.sound(t.index)?.bytes[11] ?? 0;
        const muted = (mutes?.[t.index] ?? 0) !== 0;
        return html`<div class=${`fader ${t.index < 4 ? "drum" : "synth"} ${muted ? "muted" : ""} ${fresh(t.index, 11) ? "fresh" : ""}`}>
          <div class="rail"><div class="fill" style=${`transform: scaleY(${level / 255})`}></div></div>
          <span class="label">${t.label}</span>
        </div>`;
      })}
      ${
        g
          ? GROUPS.map(
              (name, i) => html`<div class="fader group">
                <div class="rail"><div class="fill" style=${`transform: scaleY(${g.groups[i]! / 255})`}></div></div>
                <span class="label">${name}</span>
              </div>`,
            )
          : nothing
      }
    </div>
  </div>`;
}

/** TE's project screen: project, pattern, the chain. */
export function projectScreen(store: LiveStore) {
  const c = store.model.chain;
  if (!c) return nothing;
  return html`<div class="held-screen project">
    <div class="big"><span class="label">project</span><span class="num">${c.project}</span></div>
    <div class="big"><span class="label">pattern</span><span class="num">${c.pattern}</span></div>
    <div class="chain">
      <span class="label">chain</span>
      <div class="links">${c.chain.map((p) => html`<span class=${p === c.pattern ? "on" : ""}>${p}</span>`)}</div>
    </div>
  </div>`;
}

export const partStyles = css`
  .kb {
    display: grid;
    justify-items: center;
    align-content: start;
    gap: 2px;
    min-width: 0;
    padding: var(--s2);
    border-radius: var(--radius-key);
    transition: background var(--t-med) var(--ease-out);
  }
  .kb.fresh {
    background: color-mix(in srgb, var(--ink) 7%, transparent);
  }
  .kb .dial {
    width: var(--dial, 88px);
    margin-bottom: var(--s1);
  }
  .kname {
    font-stretch: 87.5%;
    font-weight: 600;
    text-align: center;
  }
  .kname .sub,
  .osname {
    font-stretch: 75%;
    font-weight: 600;
    font-size: var(--text-xs);
    color: var(--ink-3);
    text-transform: lowercase;
  }
  .kval {
    font-size: var(--kval, var(--text-xl));
    font-stretch: 87.5%;
    font-weight: 600;
    line-height: 1.1;
    text-align: center;
  }
  .kraw {
    color: var(--ink-3);
  }
  .kb.locked .kval::after {
    content: "";
    display: inline-block;
    width: 7px;
    height: 7px;
    margin-left: 6px;
    vertical-align: middle;
    border-radius: var(--radius-round);
    background: var(--red-fill);
  }
  .zones {
    display: flex;
    gap: 2px;
    width: 100%;
    margin-top: var(--s1);
  }
  .zone {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 2px 4px;
    border-radius: 3px;
    background: var(--surface-2);
    color: var(--ink-3);
    font-size: var(--text-xs);
    font-stretch: 75%;
    text-align: center;
  }
  .zone.on {
    background: var(--key);
    color: var(--key-ink);
  }
  .plugline {
    display: inline-flex;
    align-items: baseline;
    gap: var(--s2);
    flex-wrap: wrap;
    min-width: 0;
  }
  .icon {
    display: inline-block;
    width: 1.1em;
    height: 1.1em;
    align-self: center;
    background: var(--ink);
    mask: var(--icon) center / contain no-repeat;
  }
  .pname {
    font-stretch: 87.5%;
    font-weight: 700;
  }
  .badge {
    font-stretch: 75%;
    font-weight: 600;
    font-size: var(--text-xs);
    text-transform: lowercase;
    padding: 1px 6px;
    border-radius: var(--radius-round);
    border: 1px solid var(--ink-3);
    color: var(--ink-2);
  }
  .ptype {
    color: var(--ink-3);
  }
  .held-screen {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    justify-content: center;
    gap: var(--s6);
  }
  .held-screen .big {
    display: grid;
    justify-items: center;
  }
  .held-screen .num {
    font-size: clamp(4rem, 12vw, 9rem);
    font-stretch: 75%;
    font-weight: 700;
    line-height: 0.9;
  }
  .held-screen .unit {
    color: var(--ink-3);
    font-stretch: 75%;
  }
  .held-screen dl {
    display: grid;
    gap: var(--s3);
    margin: 0;
  }
  .held-screen dd {
    margin: 0;
    font-size: var(--text-2xl);
    font-stretch: 87.5%;
    font-weight: 600;
  }
  .faders {
    display: flex;
    gap: var(--s3);
    align-items: end;
  }
  .fader {
    display: grid;
    justify-items: center;
    gap: var(--s1);
  }
  .fader .rail {
    position: relative;
    width: 14px;
    height: 9rem;
    border-radius: 7px;
    background: var(--key-off);
    overflow: hidden;
  }
  .fader .fill {
    position: absolute;
    inset: 0;
    background: var(--ink-2);
    transform-origin: bottom;
    transition: transform var(--t-fast) linear;
  }
  .fader.drum .fill {
    background: var(--green-fill);
  }
  .fader.synth .fill {
    background: var(--blue-fill);
  }
  .fader.muted .fill {
    background: var(--key-off);
  }
  .fader.group {
    margin-left: var(--s2);
  }
  .fader.group .fill {
    background: var(--ink);
  }
  .chain .links {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: var(--s1);
  }
  .chain .links span {
    min-width: 2rem;
    padding: 4px 6px;
    border-radius: var(--radius-key);
    background: var(--surface-2);
    text-align: center;
    font-weight: 600;
  }
  .chain .links span.on {
    background: var(--key);
    color: var(--key-ink);
  }
`;

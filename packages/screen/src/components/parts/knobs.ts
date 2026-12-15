/**
 * Pieces the views share about a knob and a plug: the OP-Z's name for a knob a zoon engine renamed, a knob's zones
 * from its engine's doc, the engine's icon.
 */

import { type KnobView, knobDoc, knobView, type PlugInfo, type TrackView } from "@zoon/core/play/naming.ts";
import { html, nothing } from "lit";
import type { LiveStore } from "../../state/live.ts";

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

/** A zoon engine's icon (one colour, drawn in the ink), when the screen knows the engine. */
export function plugIcon(store: LiveStore, plug: PlugInfo) {
  if (plug.source !== "zoon") return nothing;
  const svg = store.engines.find((e) => e.manifest.name === plug.engine)?.icon;
  if (!svg) return nothing;
  // one-colour icons, drawn as a mask in the ink (DESIGN.md: engine spec)
  const url = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  return html`<span class="icon" aria-hidden="true" style=${`--icon: ${url}`}></span>`;
}

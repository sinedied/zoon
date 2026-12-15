import { TRACKS } from "@zoon/core";
import { allKnobs } from "@zoon/core/play/naming.ts";
import { css, html, nothing } from "lit";
import { LiveView, viewBase } from "../parts/base.ts";
import { GROUPS, heldWords, swingText } from "../parts/screen-state.ts";

/** StateSync's message names (TE's), for the frame log. */
const NAMES: Record<number, string> = {
  0: "hello",
  1: "reply",
  2: "delta",
  3: "play",
  4: "synth",
  5: "position",
  6: "ui",
  7: "chain",
  8: "bank again",
  9: "bank part",
  10: "bank end",
  11: "ack",
  12: "global",
  13: "persistent",
  14: "sound",
  17: "version",
  18: "mixer",
  19: "pattern",
  20: "module",
  25: "sampler",
  26: "sampler ui",
  27: "levels",
};

const hex = (n: number) => `$${n.toString(16).padStart(2, "0")}`;

/**
 * The raw view: every track's 18 bytes, named and as the OS reads them, the raw byte under each; the device's
 * state in facts; the frames, counted and logged. What every concept is checked against.
 */
export class OzDebug extends LiveView {
  static styles = [
    ...viewBase,
    css`
      :host {
        display: block;
        padding: var(--s4);
      }
      .facts {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2) var(--s5);
        margin-bottom: var(--s4);
      }
      .fact {
        display: grid;
      }
      .fact b {
        font-stretch: 87.5%;
        font-weight: 600;
      }
      .scroll {
        overflow-x: auto;
        border-top: 1px solid var(--rule-strong);
      }
      table {
        border-collapse: collapse;
        font-size: var(--text-sm);
      }
      th,
      td {
        padding: 4px 6px;
        border-bottom: 1px solid var(--rule);
        text-align: left;
        vertical-align: top;
        white-space: nowrap;
      }
      th[scope="row"] {
        position: sticky;
        left: 0;
        background: var(--bg);
        z-index: 1;
        font-stretch: 87.5%;
        font-weight: 600;
      }
      thead th {
        font-weight: 400;
      }
      tr.active th[scope="row"],
      tr.active td {
        background: var(--surface-2);
      }
      tr.active th[scope="row"]::before {
        content: "›";
        margin-right: 4px;
      }
      .plug {
        min-width: 9rem;
      }
      .plug small {
        display: block;
        color: var(--ink-3);
      }
      .cell .label {
        display: block;
        max-width: 7rem;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .cell .v {
        display: block;
      }
      .cell .raw {
        color: var(--ink-3);
      }
      .cell.custom .label {
        color: var(--ink-2);
      }
      .cell.locked .v::after {
        content: " ●";
        color: var(--red-fill);
        font-size: 0.6em;
        vertical-align: super;
      }
      .cell.fresh {
        background: color-mix(in srgb, var(--yellow-fill) 22%, transparent);
      }
      .cell .zone {
        color: var(--ink-3);
      }
      .bytes {
        font-family: var(--font-data);
        color: var(--ink-2);
      }
      .lower {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
        gap: var(--s5);
        margin-top: var(--s5);
      }
      h2 {
        font-size: var(--text-lg);
        margin-bottom: var(--s2);
      }
      .counts {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s1) var(--s3);
      }
      .log {
        max-height: 18rem;
        overflow: auto;
      }
      .log div {
        display: grid;
        grid-template-columns: 5rem 2rem 6rem 1fr;
        gap: var(--s2);
      }
      .out {
        color: var(--blue);
      }
      .empty {
        color: var(--ink-3);
        padding: var(--s5) 0;
      }
      @media (max-width: 720px) {
        .lower {
          grid-template-columns: 1fr;
        }
      }
    `,
  ];

  private facts() {
    const s = this.store;
    const m = s.model;
    const g = m.global?.block;
    const fact = (label: string, value: unknown) =>
      html`<div class="fact"><span class="label">${label}</span><b>${value ?? "?"}</b></div>`;
    return html`<div class="facts">
      ${fact("os", m.identity ? `${m.identity.firmware} · ${m.identity.serial || "no serial"}` : null)}
      ${fact("project · pattern", m.chain ? `${m.chain.project} · ${m.chain.pattern}` : null)}
      ${fact("chain", m.chain ? m.chain.chain.join(" ") || "none" : null)}
      ${fact("tempo", g ? `${g.tempo} bpm · swing ${swingText(g.swing)}` : null)}
      ${fact("play", m.play ? (m.play.playing ? "playing" : "stopped") : null)}
      ${fact("active", m.play ? `${TRACKS[m.play.track]!.label} · octave ${m.play.octave}` : null)}
      ${fact("page", m.ui ? m.ui.page + 1 : null)}
      ${fact("held", m.ui ? heldWords(s).join(", ") || "nothing" : null)}
      ${fact("battery · volume", m.synth ? `${m.synth.battery}% · ${m.synth.volume}` : null)}
      ${fact("mixer", g ? GROUPS.map((n, i) => `${n} ${g.groups[i]}`).join(" · ") : null)}
      ${fact("bank", m.bank ? `stamp ${m.stamp} · ${m.deltas} deltas · ${m.resyncs} resyncs` : `${m.transferParts} parts`)}
      ${fact("plugs.json", s.plugs ? `${s.plugs.length} plugs` : "not read yet")}
    </div>`;
  }

  private table() {
    const s = this.store;
    const m = s.model;
    if (!m.bank) return html`<p class="empty">Waiting for the OP-Z's project…</p>`;
    const head = allKnobs({ track: 5, plug: s.plug(5), bytes: new Array(18).fill(0) }).map(
      (_, i) => html`<th scope="col" class="label">${i}</th>`,
    );
    return html`<div class="scroll">
      <table>
        <thead>
          <tr>
            <th scope="col" class="label">track</th>
            <th scope="col" class="label">plug</th>
            ${head}
          </tr>
        </thead>
        <tbody>
          ${TRACKS.map((t) => {
            const view = s.view(t.index);
            if (!view) return nothing;
            const p = view.plug;
            const control = t.kind === "control";
            return html`<tr class=${m.activeTrack === t.index ? "active" : ""}>
              <th scope="row">${t.index + 1} ${t.label}</th>
              <td class="plug">${p.name}<small>${p.source === "none" ? "" : p.source} ${p.id || ""}</small></td>
              ${
                control
                  ? html`<td colspan="18" class="bytes">${view.bytes.join(" ")}</td>`
                  : allKnobs(view).map((k, i) => {
                      const cls = [
                        "cell",
                        k.custom ? "custom" : "",
                        k.locked ? "locked" : "",
                        this.fresh(t.index, i) ? "fresh" : "",
                      ].join(" ");
                      return html`<td class=${cls} title=${k.text ?? ""}>
                        <span class="label">${k.label}</span>
                        <span class="v">${k.inert ? "unused" : k.display}</span>
                        <span class="raw data">${k.value}${k.zone ? html` <span class="zone">${k.zone}</span>` : nothing}</span>
                      </td>`;
                    })
              }
            </tr>`;
          })}
        </tbody>
      </table>
    </div>`;
  }

  private frames() {
    const m = this.store.model;
    const counts = [...m.counts.entries()].sort((a, b) => a[0] - b[0]);
    const log = this.store.log.slice(-60).reverse();
    const t0 = this.store.log[0]?.at ?? 0;
    return html`<div class="lower">
      <section>
        <h2>received</h2>
        <div class="counts data">
          ${counts.map(([id, n]) => html`<span>${hex(id)} ${NAMES[id] ?? "?"} <b>${n}</b></span>`)}
        </div>
      </section>
      <section>
        <h2>frames</h2>
        <div class="log data">
          ${log.map(
            (f) => html`<div class=${f.dir}>
              <span>${((f.at - t0) / 1000).toFixed(2)}</span><span>${f.dir === "in" ? "←" : "→"}</span
              ><span>${hex(f.id)} ${NAMES[f.id] ?? ""}</span><span>${f.size} B</span>
            </div>`,
          )}
        </div>
      </section>
    </div>`;
  }

  render() {
    return html`${this.facts()}${this.table()}${this.frames()}`;
  }
}

customElements.define("oz-debug", OzDebug);

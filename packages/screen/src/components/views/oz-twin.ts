/**
 * Concept 3, hardware twin.
 * THESIS: the device and its missing screen together: the OP-Z drawn as it is right now (its dials, the page's LEDs,
 * the step lights, track and shift), a small screen above it saying what the device can't. Refuses the abstract
 * readout: the knob you turn is the knob that moves.
 * OWN-WORLD: zoon's drawn OP-Z (TE's top view, dark grey), lit as the device lights; above it a black display panel
 * in zoon's legends, the page's LED colour on its title.
 * STORY: look at the drawing to find the knob, read the screen for its name, value and zone; the steps run under it.
 * FIRST VIEWPORT: the screen panel (track, plug, page, four values, the page's drawing), the OP-Z under it filling the
 * width, compact on a phone.
 * FORM: user-pinned concept 3 of 4, the app's player OP-Z as the staging.
 */

import "@zoon/app/components/oz-opz.ts";
import type { DialView } from "@zoon/app/components/oz-opz.ts";
import { css, html, nothing } from "lit";
import { LiveView, viewBase } from "../parts/base.ts";
import { envelope, lfo } from "../parts/draw.ts";
import { mixerScreen, partStyles, plugLine, projectScreen, rawLine, tempoScreen, zoneStrip } from "../parts/knobs.ts";
import { pageLed, pageName, type Screen, screenOf, trackLabel } from "../parts/screen-state.ts";

export class OzTwin extends LiveView {
  static styles = [
    ...viewBase,
    partStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: var(--s4);
        padding: var(--s4);
      }
      .lcd {
        width: min(100%, 760px);
        display: grid;
        gap: var(--s3);
        padding: var(--s4) var(--s5);
        border-radius: 14px;
        background: #000;
        box-shadow:
          inset 0 0 0 1px var(--rule),
          0 18px 40px -18px rgb(0 0 0 / 0.8);
      }
      .lcd-top {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: var(--s3);
        flex-wrap: wrap;
      }
      .lcd-top > span:first-child {
        display: flex;
        align-items: baseline;
        gap: var(--s3);
        flex-wrap: wrap;
      }
      .lcd-top .track {
        font-size: var(--text-xl);
        font-stretch: 75%;
        font-weight: 700;
      }
      .lcd-top .meta {
        color: var(--ink-3);
        font-stretch: 87.5%;
      }
      .title {
        display: flex;
        align-items: center;
        gap: var(--s2);
        font-stretch: 87.5%;
        font-weight: 700;
      }
      .title .led {
        width: 8px;
        height: 8px;
        border-radius: var(--radius-round);
        background: var(--led);
        box-shadow: 0 0 10px color-mix(in srgb, var(--led) 70%, transparent);
      }
      .values {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: var(--s3);
      }
      .val {
        display: grid;
        gap: 2px;
        min-width: 0;
        padding-top: var(--s1);
        border-top: 3px solid var(--dial);
        transition: background var(--t-med) var(--ease-out);
      }
      .val.fresh {
        background: color-mix(in srgb, var(--dial) 16%, transparent);
      }
      .val .n {
        font-size: var(--text-sm);
        font-stretch: 75%;
        font-weight: 600;
        color: var(--ink-2);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .val .v {
        font-size: var(--text-lg);
        font-stretch: 87.5%;
        font-weight: 700;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .val .z {
        color: var(--ink-3);
        font-size: var(--text-xs);
      }
      .drawing {
        height: 4.5rem;
      }
      .held-screen {
        --dial: 56px;
      }
      .held-screen .num {
        font-size: clamp(3rem, 8vw, 5rem);
      }
      .fader .rail {
        height: 5rem;
      }
      oz-opz {
        width: min(100%, 1100px);
      }
      .empty {
        color: var(--ink-3);
      }
      @media (max-width: 640px) {
        .values {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
    `,
  ];

  private compact = matchMedia("(max-width: 700px)");

  private lcd(s: Screen) {
    const m = this.store.model;
    const g = m.global?.block;
    const meta = [
      m.chain ? `project ${m.chain.project} · pattern ${m.chain.pattern}` : "",
      g ? `${g.tempo} bpm` : "",
      m.play?.playing ? "▶" : "■",
    ]
      .filter(Boolean)
      .join(" · ");
    let body: unknown = html`<p class="empty">Waiting for the OP-Z's project…</p>`;
    let title = "";
    let led = "var(--key-off)";
    if (s.kind === "tempo") [body, title] = [tempoScreen(this.store), "tempo"];
    else if (s.kind === "mixer") [body, title] = [mixerScreen(this.store, (t, i) => this.fresh(t, i)), "mixer"];
    else if (s.kind === "project") [body, title] = [projectScreen(this.store), "project"];
    else if (s.view && s.page) {
      title = pageName(s.page.key);
      led = s.kind === "page" ? pageLed(s.page.key) : led;
      const dials = ["var(--green-fill)", "var(--blue-fill)", "var(--yellow-fill)", "var(--red-fill)"];
      const zoned = s.page.knobs.find((k) => k.custom && k.zone);
      const drawing =
        s.page.key === "envelope"
          ? html`<div class="drawing">${envelope(s.view.bytes, (s.track ?? 0) < 4)}</div>`
          : s.page.key === "lfo"
            ? html`<div class="drawing">${lfo(s.view.bytes)}</div>`
            : nothing;
      body = html`<div class="values">
          ${s.page.knobs.map(
            (k, i) => html`<div
              class=${`val ${this.fresh(s.track!, k.index) ? "fresh" : ""}`}
              style=${`--dial: ${s.kind === "track" && k.index === null ? "var(--key-off)" : dials[i]}`}
              title=${k.text ?? ""}
            >
              <span class="n">${k.label}${k.sublabel ? ` · ${k.sublabel}` : ""}</span>
              <span class="v">${k.inert ? "unused" : k.display}${k.locked ? " ●" : ""}</span>
              <span class="z data">${rawLine(k)}</span>
            </div>`,
          )}
        </div>
        ${zoned ? zoneStrip(s.view, zoned) : nothing} ${drawing}`;
    }
    return html`<div class="lcd" style=${`--led: ${led}`}>
      <div class="lcd-top">
        <span><span class="track">${trackLabel(s.track)}</span> ${s.view ? plugLine(this.store, s.view.plug) : nothing}</span>
        <span class="meta">${meta}</span>
      </div>
      ${title ? html`<div class="title"><span class="led"></span>${title}${m.ui?.heldStep != null ? ` · step ${m.ui.heldStep + 1}` : ""}</div>` : nothing}
      ${body}
    </div>`;
  }

  /** The OP-Z's dials as the device has them: the page's four, else the sound page's. */
  private dials(s: Screen): DialView[] {
    const page = s.kind === "page" || s.kind === "track" ? s.page : null;
    if (!page) return [];
    return page.knobs.map((k) => ({
      label: k.label,
      value: k.value,
      display: k.inert ? "" : k.display,
      bipolar: k.bipolar,
      reset: k.bipolar ? 128 : 0,
      inert: k.inert || k.index === null,
    }));
  }

  /** The step keys' LEDs: a step with a note lit, the playhead white, the held step red. */
  private stepLeds(s: Screen): Array<string | null> {
    const m = this.store.model;
    const t = s.track;
    if (t === null) return [];
    const trigs = m.trigs(t) ?? [];
    const head = m.play?.playing ? m.playhead(this.store.now())?.[t] : null;
    return Array.from({ length: 16 }, (_, i) => {
      if (m.ui?.heldStep === i) return "#e8392c";
      if (head === i) return "#ffffff";
      return trigs[i] ? "#7d8086" : null;
    });
  }

  render() {
    const s = screenOf(this.store);
    const m = this.store.model;
    const led = s.kind === "page" && s.page ? pageLed(s.page.key) : null;
    return html`${this.lcd(s)}
      <oz-opz
        ?compact=${this.compact.matches}
        .dials=${this.dials(s)}
        .leds=${led ? [led, led, led, led] : []}
        .held=${[]}
        .octave=${m.play?.octave ?? 0}
        .drum=${(s.track ?? 4) < 4}
        .engine=${s.view?.plug.name ?? ""}
        controls
        .trackHeld=${m.ui?.track ?? false}
        .shiftHeld=${m.ui?.shift ?? false}
        .playing=${m.play?.playing ?? false}
        .steps=${this.stepLeds(s)}
      ></oz-opz>`;
  }
}

customElements.define("oz-twin", OzTwin);

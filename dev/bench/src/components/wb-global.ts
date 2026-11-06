import { css, html, LitElement } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import type { InputKind } from "../audio/messages.ts";
import { bench } from "../bench.ts";
import { OCTAVE_MAX, OCTAVE_MIN } from "../model/keys.ts";
import {
  DEFAULT_MIXER,
  defaultTrack,
  enumParam,
  MIXER_GROUPS,
  modelBytes,
  P,
  paramView,
  TRACK,
  TRACK_NAMES,
  TRACK_VOICES,
  tracksFor,
} from "../model/params.ts";
import { startBytes } from "../model/presets.ts";
import { store, TEMPO_MAX, TEMPO_MIN } from "../state.ts";
import "./wb-knob.ts";

type Knob = { index: number; label?: string };

/** The master track's page in the OS chain (track 11): drive, filter and resonance. */
const MASTER: readonly Knob[] = [
  { index: P.p2, label: "drive" },
  { index: P.filter },
  { index: P.resonance, label: "reso" },
];

const INPUTS: readonly InputKind[] = ["loop", "saw", "noise", "keys", "silence"];
const CHANNELS = ["track", "all"] as const;
const signed = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : "0");

/**
 * Everything around the engine's track but the send effects (their own section), as knobs: playing (track, note
 * style, portamento, velocity, bend, octave, an effect's input), the tempo and the project mixer, the OS chain's
 * master (track 11) and which MIDI channels play (MIDI connects by itself).
 */
export class WbGlobal extends LitElement {
  #state = new StoreController(this, store);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr));
        gap: var(--s4) var(--s6);
      }
      section {
        border-top: 1px solid var(--rule);
        padding-top: var(--s2);
        display: grid;
        gap: var(--s2);
        align-content: start;
        min-width: 0;
      }
      h3 {
        font-size: var(--text-md);
      }
      .knobs {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s3) 0;
      }
    `,
  ];

  #trackKnob(index: number, k: Knob, track: number, value: number, reset: number, fx: boolean) {
    const view = paramView(index, { fx });
    return html`<wb-knob
      .value=${value}
      .reset=${reset}
      .label=${k.label ?? view.label}
      .display=${view.format(value)}
      .bipolar=${view.bipolar}
      @change=${(e: CustomEvent<number>) => bench.setParam(track, index, e.detail)}
    ></wb-knob>`;
  }

  #play() {
    const s = this.#state.value;
    const e = bench.engine;
    if (!e) return "";
    const tracks = tracksFor(e.kind);
    const bytes = bench.bytesOf(s.track);
    const defaults = startBytes(e.presets, e.kind, s.track);
    const style = enumParam(P.noteStyle)!;
    const synth = e.kind === "synth";
    return html`<section aria-label="play">
      <h3>play</h3>
      <div class="knobs">
        <wb-knob
          title=${tracks.map((t) => `${TRACK_NAMES[t]}: ${t < TRACK_VOICES.length ? TRACK_VOICES[t] : 1} voices`).join(", ")}
          .options=${tracks.map((t) => TRACK_NAMES[t]!)}
          .value=${Math.max(0, tracks.indexOf(s.track))}
          .reset=${Math.max(0, tracks.indexOf(defaultTrack(e.kind)))}
          label="track"
          @change=${(ev: CustomEvent<number>) => bench.setTrack(tracks[ev.detail]!)}
        ></wb-knob>
        ${
          synth
            ? html`<wb-knob
                .options=${style.options}
                .value=${style.index(bytes[P.noteStyle] ?? 0)}
                .reset=${style.index(defaults[P.noteStyle] ?? 0)}
                label="note style"
                @change=${(ev: CustomEvent<number>) => bench.setParam(s.track, P.noteStyle, style.byte(ev.detail))}
              ></wb-knob>
              ${this.#trackKnob(P.portamento, { index: P.portamento }, s.track, bytes[P.portamento] ?? 0, defaults[P.portamento] ?? 0, false)}`
            : ""
        }
        ${
          e.kind === "fx"
            ? html`<wb-knob
                title="what the effect hears: it plays as the lead track, sent to the effect (keys: the keyboard plays a saw into it)"
                .options=${INPUTS}
                .value=${Math.max(0, INPUTS.indexOf(s.input))}
                .reset=${0}
                label="input"
                @change=${(ev: CustomEvent<number>) => bench.setInput(INPUTS[ev.detail]!)}
              ></wb-knob>`
            : ""
        }
        <wb-knob
          .min=${1}
          .max=${127}
          .value=${s.velocity}
          .reset=${100}
          label="velocity"
          @change=${(ev: CustomEvent<number>) => bench.setVelocity(ev.detail)}
        ></wb-knob>
        <wb-knob
          .min=${-200}
          .max=${200}
          .value=${s.bend}
          .reset=${0}
          bipolar
          spring
          label="bend"
          .display=${`${signed(s.bend)} ¢`}
          @change=${(ev: CustomEvent<number>) => bench.bend(ev.detail)}
        ></wb-knob>
        <wb-knob
          .min=${OCTAVE_MIN}
          .max=${OCTAVE_MAX}
          .value=${s.octave}
          .reset=${0}
          bipolar
          label="octave"
          .display=${signed(s.octave)}
          @change=${(ev: CustomEvent<number>) => bench.setOctave(ev.detail)}
        ></wb-knob>
      </div>
    </section>`;
  }

  #mixer() {
    const c = this.#state.value.chain;
    return html`<section aria-label="tempo and mixer">
      <h3>tempo · mixer</h3>
      <div class="knobs">
        <wb-knob
          .min=${TEMPO_MIN}
          .max=${TEMPO_MAX}
          .value=${c.tempo}
          .reset=${120}
          label="tempo"
          .display=${`${c.tempo} bpm`}
          @change=${(e: CustomEvent<number>) => bench.setTempo(e.detail)}
        ></wb-knob>
        ${MIXER_GROUPS.map(
          (name, group) => html`<wb-knob
            .value=${c.mixer[group] ?? DEFAULT_MIXER[group]!}
            .reset=${DEFAULT_MIXER[group]!}
            .label=${name}
            @change=${(e: CustomEvent<number>) => bench.setMixer(group, e.detail)}
          ></wb-knob>`,
        )}
      </div>
    </section>`;
  }

  #master() {
    const bytes = bench.bytesOf(TRACK.master);
    const defaults = modelBytes(TRACK.master);
    return html`<section aria-label="master">
      <h3>master</h3>
      <div class="knobs">
        ${MASTER.map((k) => this.#trackKnob(k.index, k, TRACK.master, bytes[k.index] ?? 0, defaults[k.index] ?? 0, true))}
      </div>
    </section>`;
  }

  #midi() {
    const m = this.#state.value.midi;
    return html`<section aria-label="midi">
      <h3>midi</h3>
      <div class="knobs">
        <wb-knob
          title="notes from the engine track's channel only, or from every channel"
          .options=${CHANNELS}
          .value=${m.omni ? 1 : 0}
          .reset=${0}
          label="channels"
          @change=${(e: CustomEvent<number>) => bench.setOmni(e.detail === 1)}
        ></wb-knob>
      </div>
    </section>`;
  }

  render() {
    return html`${this.#play()} ${this.#mixer()} ${this.#master()} ${this.#midi()}`;
  }
}

customElements.define("wb-global", WbGlobal);

declare global {
  interface HTMLElementTagNameMap {
    "wb-global": WbGlobal;
  }
}

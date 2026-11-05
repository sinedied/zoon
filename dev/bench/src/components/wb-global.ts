import { css, html, LitElement } from "lit";
import { StoreController } from "../../../../app/src/state/store.ts";
import { base } from "../../../../app/src/styles/shared.ts";
import type { InputKind } from "../audio/messages.ts";
import { bench } from "../bench.ts";
import { OCTAVE_MAX, OCTAVE_MIN } from "../model/keys.ts";
import {
  DEFAULT_FX_TIMING,
  DEFAULT_MIXER,
  defaultTrack,
  enumParam,
  FX_TIMING,
  FX2_MODELS,
  type Fx2Model,
  formatFdnDecay,
  formatFdnTone,
  formatFxTiming,
  formatPan,
  formatPreDelay,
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

type Knob = { index: number; label?: string; format?: (byte: number) => string };
/** An FX track's page: its knobs and what its FX timing means (FX1: the delay time, fdn reverb: the pre-delay). */
type Panel = { track: number; title: string; timing: "delay" | "pre-delay" | null; knobs: Knob[] };

/** The knobs every TE effect shares after P1/P2: the track filter, pan = the wet return's balance, the dry level of
 * the sending tracks (byte 12) and level (host.md § FX tracks). */
const FX_KNOBS: Knob[] = [
  { index: P.filter },
  { index: P.resonance, label: "reso" },
  { index: P.pan, label: "balance", format: formatPan },
  { index: P.portamento, label: "dry level" },
  { index: P.level },
];

const FX2_TITLES: Record<Fx2Model, string> = { fdnreverb: "fdn reverb", reverb: "reverb" };

/** The FX tracks' pages in op-zoo's host model: FX1 = its delay, FX2 = its fdn reverb or reverb (dev/sim/README.md
 * § The chain). */
function panels(fx2: Fx2Model): Panel[] {
  return [
    {
      track: TRACK.fx1,
      title: "fx 1 · delay",
      timing: "delay",
      knobs: [{ index: P.p1, label: "feedback" }, { index: P.p2, label: "tone" }, ...FX_KNOBS],
    },
    fx2 === "fdnreverb"
      ? {
          track: TRACK.fx2,
          title: "fx 2 · fdn reverb",
          timing: "pre-delay",
          knobs: [
            { index: P.p1, label: "decay", format: formatFdnDecay },
            { index: P.p2, label: "tone", format: formatFdnTone },
            ...FX_KNOBS,
          ],
        }
      : {
          track: TRACK.fx2,
          title: "fx 2 · reverb",
          timing: null,
          knobs: [{ index: P.p1, label: "decay" }, { index: P.p2, label: "low cut" }, ...FX_KNOBS],
        },
    {
      track: TRACK.master,
      title: "master",
      timing: null,
      knobs: [{ index: P.p2, label: "drive" }, { index: P.filter }, { index: P.resonance, label: "reso" }],
    },
  ];
}

const INPUTS: readonly InputKind[] = ["loop", "saw", "noise", "keys", "silence"];
const CHANNELS = ["track", "all"] as const;
const signed = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : "0");

/**
 * Everything around the engine's track, as knobs: playing (track, note style, portamento, velocity, bend, octave,
 * an effect's input), the tempo and the project mixer, the OS chain's FX1 delay, FX2 fdn reverb and master (tracks 8, 9,
 * 11, with the FX timing) and MIDI (connected by itself). When the engine is an effect on FX1 or FX2, that page is the
 * engine's: its knobs are the OP-Z's encoders.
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
      .display=${(k.format ?? view.format)(value)}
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

  #panel(p: Panel) {
    const s = this.#state.value;
    const mine = bench.engine?.kind === "fx" && s.track === p.track;
    const bytes = bench.bytesOf(p.track);
    const defaults = modelBytes(p.track, s.chain.fx2);
    const timing = s.chain.fxTiming[p.track === TRACK.fx2 ? 1 : 0] ?? DEFAULT_FX_TIMING;
    const model =
      p.track === TRACK.fx2
        ? html`<wb-knob
            title="FX2's model: TE's fdn reverb (plug 43, the OP-Z's second reverb) or reverb (plug 35)"
            .options=${FX2_MODELS.map((m) => FX2_TITLES[m])}
            .value=${FX2_MODELS.indexOf(s.chain.fx2)}
            .reset=${0}
            label="model"
            @change=${(e: CustomEvent<number>) => bench.setFx2Model(FX2_MODELS[e.detail] ?? "fdnreverb")}
          ></wb-knob>`
        : "";
    return html`<section aria-label=${p.title}>
      <h3>${mine ? `${p.title.split(" · ")[0]} · ${bench.engine?.name}` : p.title}</h3>
      ${
        mine
          ? html`<p class="note">The engine under test plays here: its knobs are the OP-Z's encoders and rows above.</p>`
          : html`<div class="knobs">
              ${model}
              ${p.knobs.map((k) => this.#trackKnob(k.index, k, p.track, bytes[k.index] ?? 0, defaults[k.index] ?? 0, true))}
              ${
                p.timing === "delay"
                  ? html`<wb-knob
                      title="FX timing: the delay's time, a fraction of a bar at the tempo (a note held on the FX track)"
                      .options=${FX_TIMING.map((_, i) => formatFxTiming(i))}
                      .value=${timing}
                      .reset=${DEFAULT_FX_TIMING}
                      label="timing"
                      @change=${(e: CustomEvent<number>) => bench.setFxTiming(p.track, e.detail)}
                    ></wb-knob>`
                  : p.timing === "pre-delay"
                    ? html`<wb-knob
                        title="FX timing: the fdn reverb's pre-delay, 32 t² + 128 t samples (a note held on the FX track)"
                        .options=${FX_TIMING.map((_, i) => formatPreDelay(i))}
                        .value=${timing}
                        .reset=${DEFAULT_FX_TIMING}
                        label="pre-delay"
                        @change=${(e: CustomEvent<number>) => bench.setFxTiming(p.track, e.detail)}
                      ></wb-knob>`
                    : ""
              }
            </div>`
      }
    </section>`;
  }

  #midi() {
    const s = this.#state.value;
    const m = s.midi;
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
      <p class="note">
        ${
          m.status === "on"
            ? m.inputs.length
              ? html`Listening to ${m.inputs.join(", ")}.`
              : "No MIDI input yet: plug one in (an OP-Z on USB) and it plays."
            : m.status === "off"
              ? "Asking the browser for MIDI…"
              : m.status === "unsupported"
                ? "This browser has no Web MIDI (use Chrome or Edge)."
                : "MIDI access was refused: allow it in the site settings and reload."
        }
        Notes on channel ${s.track + 1} (${TRACK_NAMES[s.track]}); the encoders' CCs move that track's knobs and fx 1 /
        fx 2's (channels 9 and 10); nothing is sent back. ${m.last ? html`Last: <span class="data">${m.last}</span>` : ""}
      </p>
    </section>`;
  }

  render() {
    const fx2 = this.#state.value.chain.fx2;
    return html`${this.#play()} ${this.#mixer()} ${panels(fx2).map((p) => this.#panel(p))} ${this.#midi()}`;
  }
}

customElements.define("wb-global", WbGlobal);

declare global {
  interface HTMLElementTagNameMap {
    "wb-global": WbGlobal;
  }
}

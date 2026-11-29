import { StoreController } from "@zoon/app/state/store.ts";
import { base } from "@zoon/app/styles/shared.ts";
import { OCTAVE_MAX, OCTAVE_MIN } from "@zoon/core/play/keys.ts";
import {
  DEFAULT_MIXER,
  DRUM_PLAY_MODE,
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
} from "@zoon/core/play/params.ts";
import { startBytes } from "@zoon/core/play/presets.ts";
import { css, html, LitElement } from "lit";
import { lab } from "../lab.ts";
import { store, TEMPO_MAX, TEMPO_MIN } from "../state.ts";
import "./lab-knob.ts";

type Knob = { index: number; label?: string; format?: (byte: number) => string };

/** The master track's page in the OS chain (track 11): chorus (P1, off at 0), drive, filter and resonance. */
const MASTER: readonly Knob[] = [
  { index: P.p1, label: "chorus", format: (b) => (b === 0 ? "off" : String(b)) },
  { index: P.p2, label: "drive" },
  { index: P.filter },
  { index: P.resonance, label: "reso" },
];

const CHANNELS = ["track", "all"] as const;
const signed = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : "0");

/**
 * Everything around the engine's track but the send effects (their own section), as knobs: playing (track, note
 * style and portamento or a drum's play mode, velocity, bend, octave; for an effect under test, its source synth's), the tempo and the project
 * mixer, the OS chain's master (track 11: chorus, drive, filter, resonance) and which MIDI channels play.
 */
export class LabGlobal extends LitElement {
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
    return html`<lab-knob
      .value=${value}
      .reset=${reset}
      .label=${k.label ?? view.label}
      .display=${(k.format ?? view.format)(value)}
      .bipolar=${view.bipolar}
      @change=${(e: CustomEvent<number>) => lab.setParam(track, index, e.detail)}
    ></lab-knob>`;
  }

  #play() {
    const s = this.#state.value;
    const e = lab.engine;
    if (!e) return "";
    const tracks = tracksFor(e.kind, e.manifest.plug?.trackmask ?? 0);
    /* an effect under test: the keys play its source synth (on the lead) */
    const track = lab.playTrack;
    const src = lab.isFxMode ? lab.sourceEngine : e;
    const bytes = lab.bytesOf(track);
    const defaults = src ? startBytes(src.presets, src.kind, track) : bytes;
    const style = enumParam(P.noteStyle)!;
    const synth = src?.kind === "synth";
    const drum = src?.kind === "drum";
    return html`<section aria-label="play">
      <h3>play</h3>
      <div class="knobs">
        ${
          lab.isFxMode
            ? ""
            : html`<lab-knob
                title=${tracks.map((t) => `${TRACK_NAMES[t]}: ${t < TRACK_VOICES.length ? TRACK_VOICES[t] : 1} voices`).join(", ")}
                .options=${tracks.map((t) => TRACK_NAMES[t]!)}
                .value=${Math.max(0, tracks.indexOf(s.track))}
                .reset=${Math.max(0, tracks.indexOf(defaultTrack(e.kind, e.manifest.plug?.trackmask ?? 0)))}
                label="track"
                @change=${(ev: CustomEvent<number>) => lab.setTrack(tracks[ev.detail]!)}
              ></lab-knob>`
        }
        ${
          synth
            ? html`<lab-knob
                .options=${style.options}
                .value=${style.index(bytes[P.noteStyle] ?? 0)}
                .reset=${style.index(defaults[P.noteStyle] ?? 0)}
                label="note style"
                @change=${(ev: CustomEvent<number>) => lab.setParam(track, P.noteStyle, style.byte(ev.detail))}
              ></lab-knob>
              ${this.#trackKnob(P.portamento, { index: P.portamento }, track, bytes[P.portamento] ?? 0, defaults[P.portamento] ?? 0, false)}`
            : drum
              ? html`<lab-knob
                  title="the drum track's play mode (byte 17): the OS plays mono, the engine gate and loop"
                  .options=${DRUM_PLAY_MODE.options}
                  .value=${DRUM_PLAY_MODE.index(bytes[P.noteStyle] ?? 0)}
                  .reset=${DRUM_PLAY_MODE.index(defaults[P.noteStyle] ?? 0)}
                  label="play mode"
                  @change=${(ev: CustomEvent<number>) =>
                    lab.setParam(track, P.noteStyle, DRUM_PLAY_MODE.byte(ev.detail))}
                ></lab-knob>`
              : ""
        }
        <lab-knob
          .min=${1}
          .max=${127}
          .value=${s.velocity}
          .reset=${100}
          label="velocity"
          @change=${(ev: CustomEvent<number>) => lab.setVelocity(ev.detail)}
        ></lab-knob>
        <lab-knob
          .min=${-200}
          .max=${200}
          .value=${s.bend}
          .reset=${0}
          bipolar
          spring
          label="bend"
          .display=${`${signed(s.bend)} ¢`}
          @change=${(ev: CustomEvent<number>) => lab.bend(ev.detail)}
        ></lab-knob>
        <lab-knob
          .min=${OCTAVE_MIN}
          .max=${OCTAVE_MAX}
          .value=${s.octave}
          .reset=${0}
          bipolar
          label="octave"
          .display=${signed(s.octave)}
          @change=${(ev: CustomEvent<number>) => lab.setOctave(ev.detail)}
        ></lab-knob>
      </div>
    </section>`;
  }

  #mixer() {
    const c = this.#state.value.chain;
    return html`<section aria-label="tempo and mixer">
      <h3>tempo · mixer</h3>
      <div class="knobs">
        <lab-knob
          .min=${TEMPO_MIN}
          .max=${TEMPO_MAX}
          .value=${c.tempo}
          .reset=${120}
          label="tempo"
          .display=${`${c.tempo} bpm`}
          @change=${(e: CustomEvent<number>) => lab.setTempo(e.detail)}
        ></lab-knob>
        ${MIXER_GROUPS.map(
          (name, group) => html`<lab-knob
            .value=${c.mixer[group] ?? DEFAULT_MIXER[group]!}
            .reset=${DEFAULT_MIXER[group]!}
            .label=${name}
            @change=${(e: CustomEvent<number>) => lab.setMixer(group, e.detail)}
          ></lab-knob>`,
        )}
      </div>
    </section>`;
  }

  #master() {
    const bytes = lab.bytesOf(TRACK.master);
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
        <lab-knob
          title="notes from the engine track's channel only, or from every channel"
          .options=${CHANNELS}
          .value=${m.omni ? 1 : 0}
          .reset=${0}
          label="channels"
          @change=${(e: CustomEvent<number>) => lab.setOmni(e.detail === 1)}
        ></lab-knob>
      </div>
    </section>`;
  }

  render() {
    /* an effect under test on master has the master page in the effects section */
    return html`${this.#play()} ${this.#mixer()} ${lab.isMasterMode ? "" : this.#master()} ${this.#midi()}`;
  }
}

customElements.define("lab-global", LabGlobal);

declare global {
  interface HTMLElementTagNameMap {
    "lab-global": LabGlobal;
  }
}

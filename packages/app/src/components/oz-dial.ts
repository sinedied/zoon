import { css, html, LitElement, svg } from "lit";
import type { DialColour } from "../services/engine-docs.ts";

/** Each colour's resting angle, as the logo tilts its dials: never two alike side by side. */
const ANGLES: Record<DialColour, number> = { green: -32, blue: 24, yellow: 10, red: -78 };

/**
 * One OP-Z encoder dial, drawn as the logo draws its "oo": an ink ring, a coloured bar across it and a coloured hub
 * with a LEGO-axle "+" socket. `colour` is the dial's place on its page (green, blue, yellow, red); without one it
 * is an empty ring, for a knob that has no dial on the track. Decorative: always set beside the knob's name.
 */
export class OzDial extends LitElement {
  static properties = { colour: { type: String }, size: { type: Number } };
  declare colour: DialColour | "";
  declare size: number;

  static styles = css`
    :host {
      display: inline-flex;
      flex: none;
      line-height: 0;
      color: var(--ink);
    }
    .ring {
      fill: none;
      stroke: currentColor;
      stroke-width: 9;
    }
    .none .ring {
      stroke: var(--ink-3);
      stroke-width: 6;
      stroke-dasharray: 8 7;
    }
    .plus {
      fill: #111214;
    }
    .green {
      fill: var(--green-fill);
    }
    .blue {
      fill: var(--blue-fill);
    }
    .yellow {
      fill: var(--yellow-fill);
    }
    .red {
      fill: var(--red-fill);
    }
  `;

  constructor() {
    super();
    this.colour = "";
    this.size = 32;
  }

  render() {
    const colour = this.colour;
    return html`<svg width=${this.size} height=${this.size} viewBox="0 0 100 100" aria-hidden="true" class=${colour ? "" : "none"}>
      ${
        colour
          ? svg`<g class=${colour} transform="rotate(${ANGLES[colour]} 50 50)">
              <rect x="7" y="47" width="86" height="6" />
              <circle cx="50" cy="50" r="19" />
              <path class="plus" d="M46.8 38.5h6.4v8.3h8.3v6.4h-8.3v8.3h-6.4v-8.3h-8.3v-6.4h8.3z" />
            </g>`
          : null
      }
      <circle class="ring" cx="50" cy="50" r="45.5" />
    </svg>`;
  }
}

customElements.define("oz-dial", OzDial);

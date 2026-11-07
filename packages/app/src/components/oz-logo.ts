import { css, html, LitElement, svg } from "lit";

/** Geometry of docs/brand/op-zoo.svg (viewBox 574 × 133; the letters are 100 tall, the p's stem hangs to 133). */
const W = 574;
const H = 133;
const X = 100;
const Z =
  "M274.00,0.00 L348.00,0.00 L348.00,9.00 L285.33,91.00 L348.00,91.00 L348.00,100.00 L274.00,100.00 L274.00,91.00 L336.67,9.00 L274.00,9.00 Z";
const YELLOW = {
  bars: "M366.67,54.95 L393.75,50.17 L394.79,56.08 L367.71,60.86 Z M429.21,43.92 L456.29,39.14 L457.33,45.05 L430.25,49.83 Z",
  hub: "M393.00,50.00 a19.0,19.0 0 1 0 38.00,0 a19.0,19.0 0 1 0 -38.00,0 Z",
  plus: "M406.85,39.23 L413.15,38.12 L414.60,46.29 L422.77,44.85 L423.88,51.15 L415.71,52.60 L417.15,60.77 L410.85,61.88 L409.40,53.71 L401.23,55.15 L400.12,48.85 L408.29,47.40 Z",
};
const RED = {
  bars: "M511.61,93.88 L517.32,66.98 L523.19,68.23 L517.47,95.13 Z M524.81,31.77 L530.53,4.87 L536.39,6.12 L530.68,33.02 Z",
  hub: "M505.00,50.00 a19.0,19.0 0 1 0 38.00,0 a19.0,19.0 0 1 0 -38.00,0 Z",
  plus: "M512.09,50.74 L513.42,44.48 L521.54,46.20 L523.26,38.09 L529.52,39.42 L527.80,47.54 L535.91,49.26 L534.58,55.52 L526.46,53.80 L524.74,61.91 L518.48,60.58 L520.20,52.46 Z",
};

function dial(cx: number, color: "yellow" | "red", d: typeof YELLOW) {
  return svg`<g class=${color}>
      <path d=${d.bars} />
      <g class="solid"><path d=${d.hub} /><path class="plus" d=${d.plus} /></g>
      <path class="cut" fill-rule="evenodd" d="${d.hub} ${d.plus}" />
    </g>
    <circle class="ring" cx=${cx} cy="50" r="45.5" />`;
}

/**
 * The op-zoo wordmark: light monoline "op-z", then two OP-Z encoder dials (yellow, red) as the "oo". Letters, rings
 * and the hubs' "+" follow the ink; in dark mode the "+" is cut out of the hubs. `size` is the full height in px;
 * only the letters take up layout space, the p's stem hangs below them like a descender so the wordmark centres
 * optically next to other content.
 */
export class OzLogo extends LitElement {
  static properties = { size: { type: Number } };
  declare size: number;

  static styles = css`
    :host {
      display: inline-flex;
      color: var(--ink);
      line-height: 0;
    }
    svg {
      display: block;
      overflow: visible;
    }
    .ink,
    .plus {
      fill: currentColor;
    }
    .ring {
      fill: none;
      stroke: currentColor;
      stroke-width: 9;
    }
    .yellow {
      fill: var(--yellow-fill, #f6c700);
    }
    .red {
      fill: var(--red-fill, #e8392c);
    }
    .cut {
      display: none;
    }
    @media (prefers-color-scheme: dark) {
      .solid {
        display: none;
      }
      .cut {
        display: inline;
      }
    }
  `;

  constructor() {
    super();
    this.size = 24;
  }

  render() {
    const width = Math.round((this.size * W * 100) / H) / 100;
    const descender = Math.round((this.size * (H - X) * 100) / H) / 100;
    return html`<svg
      viewBox="0 0 ${W} ${H}"
      width=${width}
      height=${this.size}
      style="margin-bottom:-${descender}px"
      role="img"
      aria-label="op-zoo"
    >
      <g class="ink">
        <circle class="ring" cx="50" cy="50" r="45.5" />
        <rect x="115" y="0" width="9" height="133" />
        <circle class="ring" cx="165" cy="50" r="45.5" />
        <rect x="230" y="45.5" width="34" height="9" />
        <path d=${Z} />
      </g>
      ${dial(412, "yellow", YELLOW)} ${dial(524, "red", RED)}
    </svg>`;
  }
}

customElements.define("oz-logo", OzLogo);

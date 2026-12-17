import { css, html, LitElement, svg } from "lit";

/** Geometry of docs/icons/zoon.svg (viewBox 405 × 100: the letters, nothing above or below them). */
const W = 405;
const H = 100;
/** The em the wordmark is sized by: 133 units, so its letters are 100/133 of `size` (as zoon's were). */
const EM = 133;
const Z =
  "M0.00,0.00 L74.00,0.00 L74.00,9.00 L11.33,91.00 L74.00,91.00 L74.00,100.00 L0.00,100.00 L0.00,91.00 L62.67,9.00 L0.00,9.00 Z";
const N = "M319.50,100 V45.00 A40.5,40.5 0 0 1 400.50,45.00 V100";
const YELLOW = {
  bars: "M92.67,54.95 L119.75,50.17 L120.79,56.08 L93.71,60.86 Z M155.21,43.92 L182.29,39.14 L183.33,45.05 L156.25,49.83 Z",
  hub: "M119.00,50.00 a19.00,19.00 0 1 0 38.00,0 a19.00,19.00 0 1 0 -38.00,0 Z",
  plus: "M132.85,39.23 L139.15,38.12 L140.60,46.29 L148.77,44.85 L149.88,51.15 L141.71,52.60 L143.15,60.77 L136.85,61.88 L135.40,53.71 L127.23,55.15 L126.12,48.85 L134.29,47.40 Z",
};
const RED = {
  bars: "M237.61,93.88 L243.32,66.98 L249.19,68.23 L243.47,95.13 Z M250.81,31.77 L256.53,4.87 L262.39,6.12 L256.68,33.02 Z",
  hub: "M231.00,50.00 a19.00,19.00 0 1 0 38.00,0 a19.00,19.00 0 1 0 -38.00,0 Z",
  plus: "M238.09,50.74 L239.42,44.48 L247.54,46.20 L249.26,38.09 L255.52,39.42 L253.80,47.54 L261.91,49.26 L260.58,55.52 L252.46,53.80 L250.74,61.91 L244.48,60.58 L246.20,52.46 Z",
};

/**
 * The Santa hat, drawn upright on the yellow ring, then tilted around its centre. The brim is an arc of the ring's
 * own circle that covers its stroke, the felt's base an arc hidden under it. `at` is where it lands (the fall's pivot).
 */
const HAT = {
  at: [141, 8],
  tilt: 4,
  body: "M108.6,9.6 C105.6,-24.2 120.6,-62.3 150.6,-62.3 C170.6,-62.3 188,-48.8 194,-28 C185,-36 174,-35 169,-22 C167,-14 173,5.3 174,15.3 A50,50 0 0 0 108.6,9.6 Z",
  brim: "M107.22,10.6 A50,50 0 0 1 175.16,16.54",
  pompom: { cx: 193, cy: -28, r: 11 },
};

function hat() {
  const [x, y] = HAT.at;
  const { pompom } = HAT;
  return svg`<g class="hat" style="transform-origin: ${x}px ${y}px">
      <g transform="rotate(${HAT.tilt} 138 50)">
        <path class="hat-gap" d=${HAT.brim} />
        <path class="hat-body" d=${HAT.body} />
        <path class="hat-brim" d=${HAT.brim} />
        <circle class="hat-pompom" cx=${pompom.cx} cy=${pompom.cy} r=${pompom.r} />
      </g>
    </g>`;
}

const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

function dial(cx: number, color: "yellow" | "red", d: typeof YELLOW) {
  return svg`<g class="dial ${color}" style="transform-origin: ${cx}px 50px">
      <path d=${d.bars} />
      <g class="solid"><path d=${d.hub} /><path class="plus" d=${d.plus} /></g>
      <path class="cut" fill-rule="evenodd" d="${d.hub} ${d.plus}" />
    </g>
    <circle class="line ring" cx=${cx} cy="50" r="45.5" style="transform-origin: ${cx}px 50px" />`;
}

/**
 * The zoon wordmark: light monoline "z" and "n", the "oo" two OP-Z encoder dials (yellow, red). Letters, rings and
 * the hubs' "+" follow the ink; in dark mode the "+" is cut out of the hubs. `size` is the em in px: the letters are
 * 100/133 of it, the same size whatever the wordmark.
 *
 * `intro` plays the entrance once: the rings draw and the dials spin into their detent, then "z" and "n" slide out
 * from them. `turn(step)` turns the dials by detents (the enter button's feedback); `turn(0)` puts them back. `spin()`
 * whirls them a full turn back to rest.
 *
 * `hat` puts a Santa hat on the first "o": with `intro` it falls onto it once the letters are out, and wobbles at
 * each detent. `hatOff()` fades it.
 */
export class OzLogo extends LitElement {
  static properties = {
    size: { type: Number },
    intro: { type: Boolean, reflect: true },
    hat: { type: Boolean, reflect: true },
  };
  declare size: number;
  declare intro: boolean;
  declare hat: boolean;

  static styles = css`
    :host {
      display: inline-flex;
      color: var(--ink);
      line-height: 0;
      --turn: 0;
    }
    svg {
      display: block;
      overflow: visible;
    }
    .ink,
    .plus {
      fill: currentColor;
    }
    .line {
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

    /* the detents: yellow turns clockwise, red the other way */
    .dial {
      transform-box: view-box;
      transition: transform 260ms cubic-bezier(0.16, 1, 0.3, 1);
    }
    .yellow {
      transform: rotate(calc(var(--turn) * 30deg));
    }
    .red {
      transform: rotate(calc(var(--turn) * -30deg));
    }

    /* the entrance: rings draw, dials spin into place, then the letters slide out from them */
    :host([intro]) .ring {
      stroke-dasharray: 286;
      transform-box: view-box;
      rotate: -90deg;
      animation: draw 820ms cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    :host([intro]) .dial {
      animation: spin 1100ms cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    :host([intro]) .dial.red,
    :host([intro]) .ring:last-of-type {
      animation-delay: 140ms;
    }
    :host([intro]) .dial.red {
      animation-name: spin-back;
    }
    :host([intro]) .z,
    :host([intro]) .n {
      animation: letter-z 620ms cubic-bezier(0.16, 1, 0.3, 1) 900ms both;
    }
    :host([intro]) .n {
      animation-name: letter-n;
    }
    @keyframes draw {
      from {
        stroke-dashoffset: 286;
      }
      to {
        stroke-dashoffset: 0;
      }
    }
    @keyframes spin {
      from {
        rotate: -220deg;
        scale: 0.6;
        opacity: 0;
      }
      40% {
        opacity: 1;
      }
      82% {
        rotate: 8deg;
        scale: 1;
      }
      to {
        rotate: 0deg;
        scale: 1;
      }
    }
    @keyframes spin-back {
      from {
        rotate: 200deg;
        scale: 0.6;
        opacity: 0;
      }
      40% {
        opacity: 1;
      }
      82% {
        rotate: -8deg;
        scale: 1;
      }
      to {
        rotate: 0deg;
        scale: 1;
      }
    }
    @keyframes letter-z {
      from {
        opacity: 0;
        translate: 44px 0;
        filter: blur(6px);
      }
    }
    @keyframes letter-n {
      from {
        opacity: 0;
        translate: -44px 0;
        filter: blur(6px);
      }
    }

    /* the hat: red felt, white trim (ink on the dark panel), the brim set off the ring by a gap of background */
    .hat {
      --trim: #fff;
      transform-box: view-box;
    }
    @media (prefers-color-scheme: dark) {
      .hat {
        --trim: currentColor;
      }
    }
    .hat-body {
      fill: var(--red-fill, #e8392c);
    }
    .hat-gap,
    .hat-brim {
      fill: none;
      stroke-linecap: round;
    }
    .hat-gap {
      stroke: var(--bg);
      stroke-width: 24;
    }
    .hat-brim {
      stroke: var(--trim);
      stroke-width: 17;
    }
    .hat-pompom {
      fill: var(--trim);
    }
    /* it drops in once the letters are out, lands with a squash and wobbles to rest */
    :host([intro]) .hat {
      animation: hat-fall 1000ms 1500ms both;
    }
    @keyframes hat-fall {
      from {
        translate: 0 -220px;
        rotate: -34deg;
        opacity: 0;
        animation-timing-function: cubic-bezier(0.5, 0, 1, 0.5);
      }
      10% {
        opacity: 1;
      }
      42% {
        translate: 0 0;
        rotate: 0deg;
        scale: 1;
        animation-timing-function: cubic-bezier(0.16, 1, 0.3, 1);
      }
      52% {
        scale: 1.1 0.84;
      }
      66% {
        scale: 0.96 1.05;
        rotate: 7deg;
      }
      80% {
        scale: 1;
        rotate: -4deg;
      }
      90% {
        rotate: 2deg;
      }
      to {
        translate: 0 0;
        rotate: 0deg;
        scale: 1;
        opacity: 1;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      :host([intro]) .ring,
      :host([intro]) .dial {
        animation: fade 400ms ease-out both;
      }
      :host([intro]) .z,
      :host([intro]) .n,
      :host([intro]) .hat {
        animation: fade 400ms ease-out 300ms both;
      }
      .dial {
        transition: none;
      }
      @keyframes fade {
        from {
          opacity: 0;
        }
      }
    }
  `;

  constructor() {
    super();
    this.size = 24;
    this.intro = false;
    this.hat = false;
  }

  get #hat(): SVGGElement | null {
    return this.renderRoot.querySelector(".hat");
  }

  /** Turns the dials `step` detents from rest. */
  turn(step: number): void {
    this.style.setProperty("--turn", String(step));
    const hat = this.#hat;
    if (step > 0 && hat && typeof hat.animate === "function" && !reducedMotion()) {
      hat.animate([{ rotate: "0deg" }, { rotate: "-7deg" }, { rotate: "4deg" }, { rotate: "0deg" }], {
        duration: 380,
        easing: "ease-out",
      });
    }
  }

  /** Whirls the dials a full turn (yellow clockwise, red the other way) and settles them at rest. */
  async spin(duration = 900): Promise<void> {
    this.turn(0);
    const dials = [...this.renderRoot.querySelectorAll<SVGGElement>(".dial")];
    if (reducedMotion() || dials.some((d) => typeof d.animate !== "function")) return;
    const timing = { duration, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" };
    await Promise.all(
      dials.map((d) => {
        const to = d.classList.contains("red") ? "-360deg" : "360deg";
        return d.animate([{ rotate: "0deg" }, { rotate: to }], timing).finished;
      }),
    ).catch(() => {});
  }

  /** Fades the hat away; resolves at once without one. */
  async hatOff(duration = 180): Promise<void> {
    const hat = this.#hat;
    if (!hat || typeof hat.animate !== "function") return;
    await hat.animate([{ opacity: 1 }, { opacity: 0 }], { duration, fill: "forwards" }).finished.catch(() => {});
  }

  render() {
    const px = (units: number) => Math.round((this.size * units * 100) / EM) / 100;
    return html`<svg viewBox="0 0 ${W} ${H}" width=${px(W)} height=${px(H)} role="img" aria-label="zoon">
      <path class="ink z" d=${Z} />
      ${dial(138, "yellow", YELLOW)} ${dial(250, "red", RED)}
      <path class="line n" d=${N} />
      ${this.hat ? hat() : null}
    </svg>`;
  }
}

customElements.define("oz-logo", OzLogo);

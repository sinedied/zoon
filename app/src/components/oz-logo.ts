import { css, html, LitElement } from "lit";

/**
 * The op-z∞ wordmark: "op-z" set in condensed Archivo, the "oo" drawn as one infinity loop at the same stem weight.
 */
export class OzLogo extends LitElement {
  static properties = { size: { type: Number } };
  declare size: number;

  static styles = css`
    :host {
      display: inline-flex;
      align-items: center;
      color: var(--ink);
      line-height: 1;
    }
    .mark {
      display: inline-flex;
      align-items: baseline;
      font-stretch: 87.5%;
      font-weight: 800;
      letter-spacing: -0.03em;
    }
    svg {
      height: 0.62em;
      width: auto;
      margin-left: 0.04em;
      overflow: visible;
      align-self: center;
      transform: translateY(0.1em);
    }
    path {
      fill: none;
      stroke: currentColor;
      stroke-width: 3.1;
      stroke-linecap: round;
    }
  `;

  constructor() {
    super();
    this.size = 22;
  }

  render() {
    return html`<span class="mark" style="font-size:${this.size}px" role="img" aria-label="op-zoo"
      ><span aria-hidden="true">op-z</span
      ><svg viewBox="0 0 30 14" aria-hidden="true">
        <path d="M15 7C12.4 3.4 10 1.8 7.4 1.8a5.2 5.2 0 0 0 0 10.4C10 12.2 12.4 10.6 15 7s5-5.2 7.6-5.2a5.2 5.2 0 0 1 0 10.4C20 12.2 17.6 10.6 15 7z" /></svg
    ></span>`;
  }
}

customElements.define("oz-logo", OzLogo);

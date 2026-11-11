import catalog from "virtual:op-zoo-catalog";
import { css, html, LitElement, nothing } from "lit";
import {
  docSections,
  documented,
  docView,
  type EngineDocView,
  GROUP_TITLES,
  iconMask,
  type KeyView,
  type ParamView,
} from "../../services/engine-docs.ts";
import { base } from "../../styles/shared.ts";
import "../oz-dial.ts";

/** The dev server previews engines in progress (with their status); a build documents released engines only. */
const PREVIEW = import.meta.env.DEV;

/**
 * Engines: the manual of op-zoo's released engines, laid out like teenage engineering's OP-Z guide (reference § 24.1):
 * sections of synths, drums, fx and tape fx; each engine a printed spec (name, type, icon, P1 and P2 on their green
 * and blue dials) beside what its knobs do and what its keys play. `#/engines/<name>` scrolls to one.
 */
export class OzEnginesView extends LitElement {
  static properties = { engine: { type: String } };
  /** The engine the route points at. */
  declare engine: string;

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s6);
        max-width: 1000px;
        --white-key: #f4f4f3;
        --white-key-ink: #111214;
        --black-key: #16171a;
        --black-key-ink: #f4f4f3;
      }
      h1 {
        font-size: var(--text-3xl);
      }
      .intro {
        display: grid;
        gap: var(--s3);
      }
      .lede {
        font-size: var(--text-lg);
        max-width: 46ch;
      }

      /* the index: every engine's icon, one tap from its spec */
      .index {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .index a {
        display: grid;
        grid-template-columns: 28px auto;
        align-items: center;
        gap: 0 var(--s2);
        min-height: var(--tap);
        padding: var(--s1) var(--s3) var(--s1) var(--s2);
        border: 1px solid var(--rule);
        border-radius: var(--radius-key);
        background: var(--surface);
        color: var(--ink);
        text-decoration: none;
        transition: border-color var(--t-fast) var(--ease-out);
      }
      .index a:hover {
        border-color: var(--ink);
      }
      .index .art,
      .index .blank {
        grid-row: span 2;
        width: 28px;
        height: 28px;
      }
      .index .blank {
        border: 1px dashed var(--rule);
      }
      .index b {
        font-stretch: 87.5%;
        font-size: var(--text-sm);
        line-height: 1.1;
      }
      .index .label {
        line-height: 1.1;
      }

      section {
        display: grid;
        gap: var(--s4);
      }
      h2 {
        font-size: var(--text-xl);
        padding-bottom: var(--s2);
        border-bottom: 1px solid var(--rule-strong);
      }
      .engines {
        display: grid;
        gap: var(--s6);
      }

      /* one engine: the printed spec beside its details */
      article {
        display: grid;
        gap: var(--s4);
        scroll-margin-top: 88px;
      }
      @media (min-width: 640px) {
        article {
          grid-template-columns: 248px minmax(0, 1fr);
          gap: var(--s5);
          align-items: start;
        }
        .spec {
          position: sticky;
          top: 88px;
        }
      }
      @media (min-width: 900px) {
        article {
          scroll-margin-top: var(--s5);
        }
        .spec {
          top: var(--s5);
        }
      }

      .spec {
        display: grid;
        grid-template-columns: 1fr 1fr;
        border: 1px solid var(--rule-strong);
        background: var(--surface);
        max-width: 320px;
      }
      .spec > * {
        grid-column: 1 / -1;
      }
      .spec h3 {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--s2);
        padding: var(--s2) var(--s3);
        background: var(--key);
        color: var(--key-ink);
        font-size: var(--text-md);
        font-stretch: 87.5%;
        letter-spacing: 0;
      }
      .spec .type {
        padding: var(--s2) var(--s3);
        font-size: var(--text-sm);
        color: var(--ink-2);
        border-bottom: 1px solid var(--rule-strong);
      }
      .spec .art,
      .spec .blank {
        aspect-ratio: 3 / 2;
        margin: var(--s4) var(--s5);
      }
      .spec .art {
        background: currentColor;
      }
      .spec .blank {
        border: 1px dashed var(--rule);
      }
      .spec .dial,
      .spec .knob {
        grid-column: auto;
        display: flex;
        justify-content: center;
        border-top: 1px solid var(--rule-strong);
      }
      .spec .dial {
        padding: var(--s3) 0;
      }
      .spec .knob {
        padding: var(--s2) var(--s2);
        font-stretch: 87.5%;
        font-weight: 600;
        font-size: var(--text-sm);
        text-align: center;
        overflow-wrap: anywhere;
      }
      .spec .dial.first,
      .spec .knob.first {
        border-right: 1px solid var(--rule-strong);
      }
      .art {
        -webkit-mask: var(--icon) center / contain no-repeat;
        mask: var(--icon) center / contain no-repeat;
        background: currentColor;
        color: var(--ink);
      }

      .details {
        display: grid;
        gap: var(--s4);
        min-width: 0;
      }
      .summary {
        max-width: 62ch;
      }
      .meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2) var(--s3);
      }
      .status {
        display: inline-flex;
        padding: 1px var(--s2);
        border: 1px solid var(--ink-3);
        border-radius: var(--radius-round);
        color: var(--ink-2);
        font-stretch: 75%;
        font-weight: 700;
        font-size: var(--text-xs);
      }
      .status.experimental {
        border-color: var(--yellow);
        color: var(--yellow);
      }
      .spec h3 .status {
        border-color: currentColor;
        color: inherit;
        opacity: 0.8;
      }

      /* what each knob does: the dial, the engine's name for it, one line, its zones */
      .params {
        display: grid;
        margin: 0;
        border-top: 1px solid var(--rule);
      }
      .param {
        display: grid;
        grid-template-columns: 32px minmax(0, 1fr);
        gap: var(--s1) var(--s3);
        padding: var(--s3) 0;
        border-bottom: 1px solid var(--rule);
      }
      .param oz-dial {
        grid-row: span 3;
        margin-top: 2px;
      }
      .param dt {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: 0 var(--s2);
      }
      .param dt b {
        font-stretch: 87.5%;
        font-size: var(--text-md);
      }
      .param dd {
        margin: 0;
        color: var(--ink-2);
        font-size: var(--text-sm);
        max-width: 62ch;
      }
      .zones {
        display: grid;
        margin-top: var(--s2);
        border-top: 2px solid var(--zone, var(--ink));
      }
      .zones > span {
        display: grid;
        gap: 2px;
        padding: var(--s1) var(--s2) 0;
        border-left: 1px solid var(--rule);
        min-width: 0;
      }
      .zones > span:first-child {
        border-left: 0;
        padding-left: 0;
      }
      .zones b {
        font-stretch: 87.5%;
        font-size: var(--text-sm);
        color: var(--ink);
      }
      .zone-green {
        --zone: var(--green-fill);
      }
      .zone-blue {
        --zone: var(--blue-fill);
      }
      .zone-yellow {
        --zone: var(--yellow-fill);
      }
      .zone-red {
        --zone: var(--red-fill);
      }

      /* the keys, as the OP-Z lays them out: black keys a half step up, between the white ones */
      .keys {
        display: grid;
        gap: var(--s2);
      }
      .keys h4 {
        margin: 0;
      }
      .keyboard {
        display: grid;
        grid-template-columns: repeat(28, minmax(0, 1fr));
        grid-template-rows: auto auto;
        gap: 3px 0;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .keyboard li {
        display: flex;
        justify-content: center;
        min-height: 96px;
        margin: 0 1.5px;
        padding: var(--s2) 0;
        border-radius: var(--radius-key);
        overflow: hidden;
      }
      .keyboard li > span[aria-hidden] {
        writing-mode: vertical-rl;
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        line-height: 1;
        letter-spacing: 0.02em;
        white-space: nowrap;
      }
      .keyboard .white {
        grid-row: 2;
        background: var(--white-key);
        color: var(--white-key-ink);
        box-shadow: inset 0 0 0 1px var(--rule);
      }
      .keyboard .black {
        grid-row: 1;
        background: var(--black-key);
        color: var(--black-key-ink);
        box-shadow: inset 0 0 0 1px var(--rule);
      }

      .empty-state {
        display: grid;
        gap: var(--s3);
        padding: var(--s5) 0;
        border-top: 1px solid var(--rule-strong);
      }
      .empty-state h2 {
        font-size: var(--text-lg);
        padding: 0;
        border: 0;
      }
    `,
  ];

  constructor() {
    super();
    this.engine = "";
  }

  updated(changed: Map<string, unknown>): void {
    if (changed.has("engine") && this.engine) {
      this.renderRoot.querySelector(`#engine-${CSS.escape(this.engine)}`)?.scrollIntoView({ block: "start" });
    }
  }

  /** The icon drawn in the ink colour; `label` empty = decorative (the name is beside it). */
  #art(icon: string | undefined, label: string) {
    if (!icon) return html`<div class="blank" aria-hidden="true"></div>`;
    return label
      ? html`<div class="art" role="img" aria-label=${label} style="--icon: ${iconMask(icon)}"></div>`
      : html`<div class="art" aria-hidden="true" style="--icon: ${iconMask(icon)}"></div>`;
  }

  #status(v: EngineDocView) {
    return PREVIEW && v.status && v.status !== "released"
      ? html`<span class="status ${v.status === "experimental" ? "experimental" : ""}">${v.status}</span>`
      : nothing;
  }

  #param(p: ParamView, colour: string, label: string) {
    return html`<div class="param">
      <oz-dial colour=${colour} size="28"></oz-dial>
      <dt><b>${p.name}</b><span class="label">${label}</span></dt>
      <dd>${p.text}</dd>
      ${
        p.zones.length
          ? html`<dd class="zones zone-${colour || "none"}" style="grid-template-columns: ${p.zones.map((z) => `${z.to - z.from + 1}fr`).join(" ")}">
            ${p.zones.map((z) => html`<span><b>${z.name}</b><span class="label">${z.from}–${z.to}</span></span>`)}
          </dd>`
          : nothing
      }
    </div>`;
  }

  #keys(keys: KeyView[]) {
    // 14 white keys on 28 half columns: white i spans 2i+1..2i+2, the black key after it straddles the gap,
    // 2i+2..2i+3 (none after B and E, as on the OP-Z).
    let white = 0;
    const cells = keys.map((k) => {
      const col = k.black ? 2 * white : 2 * white + 1;
      if (!k.black) white++;
      return html`<li class=${k.black ? "black" : "white"} style="grid-column: ${col} / span 2">
        <span class="visually-hidden">${k.note}: ${k.name}</span><span aria-hidden="true">${k.name}</span>
      </li>`;
    });
    return html`<div class="keys">
      <h4 class="label">keys</h4>
      <ol class="keyboard">${cells}</ol>
    </div>`;
  }

  #engine(v: EngineDocView) {
    return html`<article id="engine-${v.name}" aria-labelledby="name-${v.name}">
      <div class="spec">
        <h3 id="name-${v.name}">${v.name}${this.#status(v)}</h3>
        <p class="type">${v.type}</p>
        ${this.#art(v.icon, `${v.name} icon`)}
        <div class="dial first"><oz-dial colour="green" size="44"></oz-dial></div>
        <div class="dial"><oz-dial colour="blue" size="44"></oz-dial></div>
        <span class="knob first">${v.p1.name}</span>
        <span class="knob">${v.p2.name}</span>
      </div>
      <div class="details">
        <p class="summary">${v.summary}</p>
        <p class="meta"><span class="label">plays on ${v.tracks.join(" · ")}</span></p>
        <dl class="params">
          ${this.#param(v.p1, "green", "p1")}
          ${this.#param(v.p2, "blue", "p2")}
          ${v.knobs.map((k) =>
            this.#param(k, k.colour ?? "", k.page ? `${k.label} · ${k.page} page` : `${k.label} · no dial`),
          )}
        </dl>
        ${v.keys ? this.#keys(v.keys) : nothing}
      </div>
    </article>`;
  }

  render() {
    const views = documented(catalog, PREVIEW).map(docView);
    const sections = docSections(views);
    return html`
      <div class="intro">
        <h1>engines</h1>
        <p class="lede">
          op-zoo's engines, read the way the OP-Z's guide reads its own: P1 on the green dial, P2 on the blue, and
          every knob that works differently here.
        </p>
        ${
          PREVIEW
            ? html`<p class="note">
              Dev server: engines in progress show here with their status. A build lists released engines only.
            </p>`
            : nothing
        }
      </div>
      ${
        sections.length === 0
          ? html`<div class="empty-state">
            <h2>No released engines yet</h2>
            <p class="note">
              The first op-zoo synths and effects are being tried on real OP-Zs. Each one gets its page here once it
              is released, ready to install from the sounds tab.
            </p>
          </div>`
          : html`
            <ul class="index" aria-label="all engines">
              ${sections.flatMap((s) =>
                s.engines.map(
                  (v) => html`<li>
                    <a href="#/engines/${v.name}">
                      ${this.#art(v.icon, "")}
                      <b>${v.name}</b>
                      <span class="label">${GROUP_TITLES[s.group]}</span>
                    </a>
                  </li>`,
                ),
              )}
            </ul>
            ${sections.map(
              (s) => html`<section aria-labelledby="group-${s.group.replace(" ", "-")}">
                <h2 id="group-${s.group.replace(" ", "-")}">${GROUP_TITLES[s.group]}</h2>
                <div class="engines">${s.engines.map((v) => this.#engine(v))}</div>
              </section>`,
            )}
          `
      }
    `;
  }
}

customElements.define("oz-engines-view", OzEnginesView);

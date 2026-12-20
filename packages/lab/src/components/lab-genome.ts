import { StoreController } from "@zoon/app/state/store.ts";
import { base } from "@zoon/app/styles/shared.ts";
import { css, html, LitElement } from "lit";
import { lab } from "../lab.ts";
import { store } from "../state.ts";

/**
 * A genome engine's specimen (plug.json "genome", dev/sdk/include/opz_genome.h), in one line: the engine's reference
 * genome, a random one, an OP-Z's (typed as its serial number: the genome an install writes for it) or 64 hex digits
 * pasted (from opz genome, a render's name). The module sets up again with it, as initModule grows the sound from it.
 */
export class LabGenome extends LitElement {
  #state = new StoreController(this, store);

  static styles = [
    base,
    css`
      .strip {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--s2) var(--s3);
        min-height: 30px;
      }
      .hex {
        font-family: var(--font-data);
        font-size: var(--text-sm);
        overflow-wrap: anywhere;
      }
      .note {
        color: var(--ink-3);
        font-size: var(--text-xs);
      }
      .mini {
        box-sizing: border-box;
        font: inherit;
        font-size: var(--text-xs);
        height: 28px;
        min-height: 28px;
        padding: 0 var(--s2);
        border-radius: var(--radius-key);
      }
      input {
        box-sizing: border-box;
        font-family: var(--font-data);
        font-size: var(--text-xs);
        height: 28px;
        width: 22ch;
        padding: 0 var(--s2);
        border: 1px solid var(--rule-strong);
        border-radius: var(--radius-key);
        background: var(--bg);
        color: var(--ink);
      }
    `,
  ];

  #submit(e: Event): void {
    e.preventDefault();
    const input = this.renderRoot.querySelector<HTMLInputElement>("input");
    if (!input?.value.trim()) return;
    void lab.setGenome(input.value);
    input.value = "";
  }

  render() {
    const g = this.#state.value.genome;
    const what = !g
      ? html`<span class="note" title="the engine's reference genome: the simulator's, the goldens', an OP-Z without a serial"
          >[reference]</span
        >`
      : html`<span class="hex">${g.hex.slice(0, 8)}</span>
          <span class="note"
            >${g.from === "serial" ? `serial ${g.serial}: what an install writes` : g.from === "random" ? "random" : "pasted"}</span
          >`;
    return html`<form class="strip" @submit=${(e: Event) => this.#submit(e)}>
      ${what}
      <button type="button" class="btn mini quiet" title="a random specimen" @click=${() => lab.setGenome("random")}>
        random
      </button>
      ${
        g
          ? html`<button type="button" class="btn mini quiet" title="the engine's reference genome" @click=${() => lab.setGenome("")}>
              reference
            </button>`
          : ""
      }
      <input
        aria-label="a serial number or 64 hex digits"
        placeholder="serial or 64 hex digits"
        spellcheck="false"
        autocomplete="off"
      />
      ${g ? html`<button type="button" class="btn mini quiet" title="copy the 64 hex digits" @click=${() => void navigator.clipboard?.writeText(g.hex)}>copy</button>` : ""}
    </form>`;
  }
}

customElements.define("lab-genome", LabGenome);

declare global {
  interface HTMLElementTagNameMap {
    "lab-genome": LabGenome;
  }
}

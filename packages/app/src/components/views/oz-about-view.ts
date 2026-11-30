import { css, html, LitElement } from "lit";
import { base } from "../../styles/shared.ts";
import { heart } from "../icons.ts";

const AUTHOR_URL = "https://github.com/sinedied";
// Empty until GitHub Sponsors is set up: "https://github.com/sponsors/sinedied".
const SPONSOR_URL: string = "";
const DONATE_URL = "https://ko-fi.com/sinedied";
const FIRMWARE_NOTES_URL = "https://github.com/ioma8/opz-firmware-notes";
const OP_FREE_URL = "https://github.com/mutlisensor/op-free";
const TE_URL = "https://teenage.engineering";

/** The about page: who made zoon and how to support it, thanks, and the custom engines warning. */
export class OzAboutView extends LitElement {
  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s6);
        max-width: 68ch;
      }
      h1 {
        font-size: var(--text-3xl);
      }
      .intro {
        display: grid;
        gap: var(--s4);
      }
      .lede {
        font-size: var(--text-lg);
        line-height: 1.45;
      }
      .heart {
        vertical-align: -0.12em;
      }
      .support {
        display: flex;
        flex-wrap: wrap;
        gap: var(--s2);
      }
      section {
        display: grid;
        gap: var(--s3);
      }
      h2 {
        font-size: var(--text-xl);
        padding-bottom: var(--s2);
        border-bottom: 1px solid var(--rule-strong);
      }
      p a {
        color: var(--ink);
        text-decoration: underline;
        text-decoration-thickness: 1px;
        text-underline-offset: 0.18em;
      }
      p a:hover {
        text-decoration-thickness: 2px;
      }
      .note {
        font-size: inherit;
      }
    `,
  ];

  render() {
    return html`
      <h1>about</h1>
      <div class="intro">
        <p class="lede">
          Made with ${heart} by <a href=${AUTHOR_URL} target="_blank" rel="noreferrer">sinedied</a>.<br />
          Crafted through countless hours of work and tweaks.
        </p>
        <div class="support">
          ${SPONSOR_URL ? html`<a class="btn" href=${SPONSOR_URL} target="_blank" rel="noreferrer">sponsor on github</a>` : null}
          ${DONATE_URL ? html`<a class="btn" href=${DONATE_URL} target="_blank" rel="noreferrer">donate</a>` : null}
        </div>
      </div>
      <section aria-labelledby="thanks">
        <h2 id="thanks">thanks</h2>
        <p>
          To <a href=${FIRMWARE_NOTES_URL} target="_blank" rel="noreferrer">ioma8</a>, who first decrypted the OP-Z
          firmware, and to <a href=${OP_FREE_URL} target="_blank" rel="noreferrer">op-free</a> for showing the way. They
          made this work possible.
        </p>
        <p>
          None of this would exist without
          <a href=${TE_URL} target="_blank" rel="noreferrer">teenage engineering</a>, who dreamed up such a unique
          little device.
        </p>
      </section>
      <section aria-labelledby="compatibility">
        <h2 id="compatibility">compatibility</h2>
        <p class="note warn">
          zoon engines can't be used alongside op-free or any other custom engines: their memory slots may clash and leave
          your OP-Z unusable. If you installed any before, back up your OP-Z and factory reset it before using zoon, and
          again each time you switch between custom engine projects.
        </p>
      </section>
    `;
  }
}

customElements.define("oz-about-view", OzAboutView);

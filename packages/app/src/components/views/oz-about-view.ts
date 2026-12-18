import { css, html, LitElement } from "lit";
import { APP_BUILD, COMMIT_URL } from "../../services/build.ts";
import { COMMUNITY_URL } from "../../services/community.ts";
import { base } from "../../styles/shared.ts";
import { heart } from "../icons.ts";

const AUTHOR_URL = "https://github.com/sinedied";
// Empty until GitHub Sponsors is set up: "https://github.com/sponsors/sinedied".
const SPONSOR_URL: string = "";
const DONATE_URL = "https://ko-fi.com/sinedied";
const FIRMWARE_NOTES_URL = "https://github.com/ioma8/opz-firmware-notes";
const OP_FREE_URL = "https://github.com/mutlisensor/op-free";
const TE_URL = "https://teenage.engineering";
const ISSUES_URL = "https://github.com/sinedied/zoon/issues/new";
const SDK_URL = "https://github.com/sinedied/zoon/";

/** The about page: who made zoon and how to support it, thanks, the custom engines warning, a short faq and the build. */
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
      dl {
        display: grid;
        gap: var(--s4);
      }
      dt {
        font-weight: 600;
      }
      dd {
        margin: var(--s1) 0 0;
      }
      dd a {
        color: var(--ink);
        text-decoration: underline;
        text-decoration-thickness: 1px;
        text-underline-offset: 0.18em;
      }
      dd a:hover {
        text-decoration-thickness: 2px;
      }
      .build {
        padding-top: var(--s4);
        border-top: 1px solid var(--rule);
        font-size: var(--text-xs);
        color: var(--ink-3);
      }
      .build span,
      .build a {
        font-family: var(--font-data);
        color: inherit;
      }
      .build a {
        text-decoration: underline;
        text-decoration-thickness: 1px;
        text-underline-offset: 0.18em;
      }
      .build a:hover {
        color: var(--ink);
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
          ${DONATE_URL ? html`<a class="btn" href=${DONATE_URL} target="_blank" rel="noreferrer">buy me a coffee</a>` : null}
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
          zoon engines, the community's included, can't be used alongside op-free or any other custom engines: their memory slots may clash and leave
          your OP-Z unusable. If you installed any before, back up your OP-Z and factory reset it before using zoon, and
          again each time you switch between custom engine projects.
        </p>
      </section>
      <section aria-labelledby="faq">
        <h2 id="faq">faq</h2>
        <dl>
          <div>
            <dt>Which OS does zoon need?</dt>
            <dd>OS 1.2.45, the latest. Update your OP-Z first.</dd>
          </div>
          <div>
            <dt>One of your synth sounds muffled or very quiet?</dt>
            <dd>
              That's a known OP-Z bug in latest firmware: after a pattern change, an engine with its own filter (like zoon synths) can get the default track's filter as well, or lose it, when another engine plays on that track in another pattern. Keep engines on their own track, or avoid superposing notes from different engines on the same track. Just restart the OP-Z to fix it.
            </dd>
          </div>
          <div>
            <dt>My OP-Z froze with a loud constant beep!</dt>
            <dd>
              Oops. Despite my best efforts, that may happen on rare cases due to a CPU overload or a bug. Just restart the OP-Z and it will be fine, with just a few seconds of slower boot after.
              Please report it on <a href=${ISSUES_URL} target="_blank" rel="noreferrer">GitHub</a> with as much context as you can: the engines in use, what you were doing, etc.
            </dd>
          </div>
          <div>
            <dt>How do I go back to TE's plugs?</dt>
            <dd>
              Pick them again on the device page, or restore a backup. zoon's engines stay on the OP-Z, outside any
              slot, until a factory reset.
            </dd>
          </div>
          <div>
            <dt>Where are my backups?</dt>
            <dd>In this browser storage only, clearing its data deletes them. Download them to keep them safe.</dd>
          </div>
          <div>
            <dt>Can you add {my engine idea}?</dt>
            <dd>
              No. But you can build it with the <a href=${SDK_URL} target="_blank" rel="noreferrer">SDK</a> and share
              it in <a href=${COMMUNITY_URL} target="_blank" rel="noreferrer">zoon-community</a>.
            </dd>
          </div>
          <div>
            <dt>What are community engines?</dt>
            <dd>
              Engines made by other OP-Z users and shared through
              <a href=${COMMUNITY_URL} target="_blank" rel="noreferrer">zoon-community</a>. Each one passed zoon's
              automated checks and a review, and its author played it on an OP-Z. Turn on the community switch on the
              engines page to see them, and to pick them on the device page.
            </dd>
          </div>
        </dl>
      </section>
      <footer class="build">
        version
        ${
          COMMIT_URL
            ? html`<a href=${COMMIT_URL} target="_blank" rel="noreferrer">${APP_BUILD}</a>`
            : html`<span>${APP_BUILD}</span>`
        }
      </footer>
    `;
  }
}

customElements.define("oz-about-view", OzAboutView);

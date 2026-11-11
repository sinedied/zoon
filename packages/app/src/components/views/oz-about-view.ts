import { css, html, LitElement } from "lit";
import { app } from "../../state/app.ts";
import { StoreController } from "../../state/store.ts";
import { base } from "../../styles/shared.ts";

/** What op-zoo does, what each kind of backup holds, what this browser can do, and the safety rules. */
export class OzAboutView extends LitElement {
  #state = new StoreController(this, app.store);

  static styles = [
    base,
    css`
      :host {
        display: grid;
        gap: var(--s6);
        max-width: 760px;
      }
      h1 {
        font-size: var(--text-3xl);
      }
      h2 {
        font-size: var(--text-lg);
        margin-bottom: var(--s3);
      }
      section {
        display: grid;
        gap: var(--s3);
      }
      p,
      li {
        color: var(--ink-2);
        max-width: 68ch;
      }
      .lede {
        font-size: var(--text-lg);
        color: var(--ink);
        max-width: 40ch;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        font-size: var(--text-sm);
      }
      th,
      td {
        text-align: left;
        padding: var(--s2) var(--s3) var(--s2) 0;
        border-bottom: 1px solid var(--rule);
        vertical-align: top;
      }
      thead th {
        font-stretch: 75%;
        font-weight: 600;
        font-size: var(--text-xs);
        color: var(--ink-3);
        text-transform: lowercase;
        border-bottom-color: var(--rule-strong);
      }
      td:not(:first-child) {
        white-space: nowrap;
      }
      .yes {
        color: var(--green);
        font-weight: 600;
      }
      .no {
        color: var(--ink-3);
      }
      ol {
        padding-left: 1.2em;
        display: grid;
        gap: var(--s2);
        margin: 0;
      }
      .small {
        font-size: var(--text-sm);
      }
      a {
        color: var(--ink);
      }
      footer {
        border-top: 1px solid var(--rule);
        padding-top: var(--s4);
        font-size: var(--text-xs);
        color: var(--ink-3);
      }
    `,
  ];

  render() {
    const caps = this.#state.value.caps;
    const mark = (ok: boolean) => html`<span class=${ok ? "yes" : "no"}>${ok ? "yes" : "no"}</span>`;
    return html`
      <h1>about</h1>
      <p class="lede">
        op-zoo keeps your OP-Z safe: one tap to back it up, one confirmed tap to put it back. Next come curated synths
        and effects, installed slot by slot.
      </p>

      <section aria-labelledby="what">
        <h2 id="what">what a backup holds</h2>
        <table>
          <thead>
            <tr>
              <th><span class="visually-hidden">what</span></th>
              <th>quick</th>
              <th>full</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>What sits in every sound slot (synths, effects, drum kits, your samples)</td>
              <td class="yes">yes</td>
              <td class="yes">yes</td>
            </tr>
            <tr>
              <td>The 10 projects: patterns, sounds, the plug each track uses</td>
              <td class="yes">yes</td>
              <td class="yes">yes</td>
            </tr>
            <tr>
              <td>op-zoo engines in use (the OP-Z can't give them back)</td>
              <td class="yes">yes</td>
              <td class="yes">yes</td>
            </tr>
            <tr>
              <td>The audio of the samples you recorded or imported</td>
              <td class="no">no</td>
              <td class="yes">yes</td>
            </tr>
            <tr>
              <td>Presets you stored by hand, MIDI and device settings</td>
              <td class="no">no</td>
              <td class="yes">yes</td>
            </tr>
          </tbody>
        </table>
        <p class="small">
          A quick backup goes over USB MIDI in normal mode. A full backup also reads the OP-Z's disk (content mode),
          which only Chrome and Edge on a computer can do. teenage engineering's own sounds are never copied: every
          OP-Z already has them.
        </p>
      </section>

      <section aria-labelledby="here">
        <h2 id="here">on this browser</h2>
        <table>
          <tbody>
            <tr>
              <td>Talk to the OP-Z over USB (Web MIDI)</td>
              <td>${mark(caps.midi)}</td>
            </tr>
            <tr>
              <td>Read and write the OP-Z disk (full backups)</td>
              <td>${mark(caps.disk)}</td>
            </tr>
            <tr>
              <td>Share a backup to Files, Drive, mail…</td>
              <td>${mark(caps.shareFiles)}</td>
            </tr>
            <tr>
              <td>Keep backups when storage runs low</td>
              <td>${mark(caps.persist)}</td>
            </tr>
          </tbody>
        </table>
        <p class="small">
          Android: Chrome over a USB-C cable. iPhone and iPad: Safari has no Web MIDI; a Web MIDI browser app works.
          Install op-zoo from the browser menu to use it offline.
        </p>
      </section>

      <section aria-labelledby="safe">
        <h2 id="safe">how op-zoo writes to your OP-Z</h2>
        <ol>
          <li>
            It backs up the OP-Z as it is now, every time, before anything else. If you keep your own backups, you can
            turn this off on the Device page: then it reads only the slot map and plug list first.
          </li>
          <li>It shows every slot and project that will change, before → after, and waits for your yes.</li>
          <li>It reads back what it wrote and puts the previous state back if anything differs.</li>
          <li>It never moves your own samples out of a slot: the OP-Z deletes samples that sit in no slot.</li>
        </ol>
        <p class="small">
          Close teenage engineering's OP-Z app while op-zoo is connected. Parts marked experimental have not been
          tried on a real OP-Z yet.
        </p>
      </section>

      <footer>
        op-zoo ${__APP_VERSION__} · GPL-3.0-only · an independent project, not affiliated with teenage engineering. OP-Z is a
        trademark of teenage engineering. Built on the research of
        <a href="https://github.com/mutlisensor/op-free" rel="noopener">op-free</a>.
      </footer>
    `;
  }
}

customElements.define("oz-about-view", OzAboutView);

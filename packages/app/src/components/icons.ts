import { html } from "lit";

/** The heart path on a 20px grid: two half rings over a right-angled point. */
const HEART = "M10 16.5 3.6 10.1a3.9 3.9 0 0 1 5.5-5.5l.9.9.9-.9a3.9 3.9 0 0 1 5.5 5.5z";

/** The tab icons (20px high monoline, in the text's colour), which the navbar shows instead of the labels on narrow screens. */
export const navIcons = {
  /** The OP-Z from above, wider than the others: its body, four encoders and a row of keys. */
  device: html`<svg class="icon" width="24" height="20" viewBox="0 0 24 20" aria-hidden="true">
    <rect x="1.8" y="4.6" width="20.4" height="10.8" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.6" />
    <g fill="currentColor">
      <circle cx="9.9" cy="8.4" r="1.3" />
      <circle cx="12.9" cy="8.4" r="1.3" />
      <circle cx="15.9" cy="8.4" r="1.3" />
      <circle cx="18.9" cy="8.4" r="1.3" />
      <circle cx="4.8" cy="12.6" r="0.65" />
      <circle cx="7.2" cy="12.6" r="0.65" />
      <circle cx="9.6" cy="12.6" r="0.65" />
      <circle cx="12" cy="12.6" r="0.65" />
      <circle cx="14.4" cy="12.6" r="0.65" />
      <circle cx="16.8" cy="12.6" r="0.65" />
      <circle cx="19.2" cy="12.6" r="0.65" />
    </g>
  </svg>`,
  /** The logo's dial: ring, bar and hub. */
  engines: html`<svg class="icon" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
    <circle cx="10" cy="10" r="7.4" fill="none" stroke="currentColor" stroke-width="1.6" />
    <path d="M2.6 10h14.8" stroke="currentColor" stroke-width="1.6" />
    <circle cx="10" cy="10" r="3" fill="currentColor" />
  </svg>`,
  /** A waveform: bars of a sound, as the samples page draws one (dev server only). */
  samples: html`<svg class="icon" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
    <path
      d="M2.6 10v0M5.3 7.4v5.2M8 4v12M10.7 6.6v6.8M13.4 8.6v2.8M16.1 5.8v8.4"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
    />
  </svg>`,
  /** An "i" in a ring. */
  about: html`<svg class="icon" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
    <circle cx="10" cy="10" r="7.4" fill="none" stroke="currentColor" stroke-width="1.6" />
    <circle cx="10" cy="6.4" r="1.05" fill="currentColor" />
    <path d="M10 9.2v5.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
  </svg>`,
};

/** An inline heart, 1em and filled, read as "love". */
export const heart = html`<svg class="heart" width="1em" height="1em" viewBox="0 0 20 20" role="img" aria-label="love">
  <path d=${HEART} fill="currentColor" />
</svg>`;

/** The samples page's 16px monoline icons, in the text's colour. */
export const sampleIcons = {
  /** Trigger: plays through to the end, an arrow to a stop. */
  trig: html`<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 8h8.5M7.5 5l3 3-3 3M13.5 3.5v9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
  /** Gate: sounds while held, a pulse. */
  gate: html`<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 11.5h3v-7h7v7h3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
  /** Loop: two arrows in a circle. */
  loop: html`<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M12.6 6.2A5 5 0 0 0 3.3 5.6M3.4 9.8a5 5 0 0 0 9.3.6M3.3 2.6v3h3M12.7 13.4v-3h-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
  fwd: html`<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8h10.5M9.5 4.5 13 8l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
  rev: html`<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 8H3M6.5 4.5 3 8l3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
  /** Open the editor: two corners out. */
  zoom: html`<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
  clear: html`<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /></svg>`,
  prev: html`<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
  next: html`<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
  /** Opens the kits: a chevron down. */
  down: html`<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>`,
  /** Duplicate: a square over another. */
  dup: html`<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5" /><path d="M10.5 3.5V3a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /></svg>`,
  plus: html`<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" /></svg>`,
};

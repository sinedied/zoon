import { html } from "lit";

/** The heart path on a 20px grid: two half rings over a right-angled point. */
const HEART = "M10 16.5 3.6 10.1a3.9 3.9 0 0 1 5.5-5.5l.9.9.9-.9a3.9 3.9 0 0 1 5.5 5.5z";

/** The tab icons (20px monoline, in the text's colour), which the navbar shows instead of the labels on narrow screens. */
export const navIcons = {
  /** The OP-Z from above: its body and four encoders. */
  device: html`<svg class="icon" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
    <rect x="1.8" y="6.2" width="16.4" height="7.6" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.6" />
    <g fill="currentColor">
      <circle cx="5.5" cy="10" r="1.1" />
      <circle cx="8.5" cy="10" r="1.1" />
      <circle cx="11.5" cy="10" r="1.1" />
      <circle cx="14.5" cy="10" r="1.1" />
    </g>
  </svg>`,
  /** The logo's dial: ring, bar and hub. */
  engines: html`<svg class="icon" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
    <circle cx="10" cy="10" r="7.4" fill="none" stroke="currentColor" stroke-width="1.6" />
    <path d="M2.6 10h14.8" stroke="currentColor" stroke-width="1.6" />
    <circle cx="10" cy="10" r="3" fill="currentColor" />
  </svg>`,
  about: html`<svg class="icon" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
    <path d=${HEART} fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" />
  </svg>`,
};

/** An inline heart, 1em and filled, read as "love". */
export const heart = html`<svg class="heart" width="1em" height="1em" viewBox="0 0 20 20" role="img" aria-label="love">
  <path d=${HEART} fill="currentColor" />
</svg>`;

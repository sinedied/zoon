/**
 * zoon's own drawings for teenage engineering's sounds (not TE's artwork), one per engine file in
 * `assets/te-icons/<engine>.svg`, in the engines' icon format: square, one colour, shades from opacity.
 */

import { teSound } from "@zoon/core";

const ICONS = import.meta.glob<string>("../assets/te-icons/*.svg", { query: "?raw", import: "default", eager: true });

/** The icon of a TE engine (`engines/saw013a.engine` or `saw013a`); sample packs get their player's. */
export function teIcon(engine: string): string | undefined {
  const sound = teSound(engine);
  return sound ? ICONS[`../assets/te-icons/${sound.engine}.svg`] : undefined;
}

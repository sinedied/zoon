/// <reference types="vite/client" />

/** The full sha of the commit the app is built from, empty without git. */
declare const __APP_COMMIT__: string;
/** True unless built in GitHub Actions. */
declare const __APP_DEV__: boolean;

declare module "virtual:zoon-catalog" {
  import type { CatalogEntry } from "@zoon/core";

  const catalog: CatalogEntry[];
  export default catalog;
}

declare module "virtual:player-worklet" {
  /** The URL of the engines page player's AudioWorklet module. */
  export function workletUrl(): string;
}

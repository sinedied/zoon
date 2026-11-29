/// <reference types="vite/client" />

declare const __APP_VERSION__: string;

declare module "virtual:zoon-catalog" {
  import type { CatalogEntry } from "@zoon/core";

  const catalog: CatalogEntry[];
  export default catalog;
}

declare module "virtual:player-worklet" {
  /** The URL of the engines page player's AudioWorklet module. */
  export function workletUrl(): string;
}

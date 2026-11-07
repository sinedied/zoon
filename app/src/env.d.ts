/// <reference types="vite/client" />

declare const __APP_VERSION__: string;

declare module "virtual:op-zoo-catalog" {
  import type { CatalogEntry } from "@op-zoo/core";

  const catalog: CatalogEntry[];
  export default catalog;
}

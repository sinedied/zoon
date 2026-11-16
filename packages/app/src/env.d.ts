/// <reference types="vite/client" />

declare const __APP_VERSION__: string;

declare module "virtual:zoon-catalog" {
  import type { CatalogEntry } from "@zoon/core";

  const catalog: CatalogEntry[];
  export default catalog;
}

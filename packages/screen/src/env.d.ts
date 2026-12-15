/// <reference types="vite/client" />

declare module "virtual:zoon-engines" {
  import type { ScreenEngine } from "../scripts/engines-plugin.ts";

  const engines: ScreenEngine[];
  export default engines;
}

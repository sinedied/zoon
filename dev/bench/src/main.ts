import "@op-zoo/app/styles/tokens.css";
import favicon from "@op-zoo/app/assets/favicon.svg?no-inline";
import { bench } from "./bench.ts";
import "./components/wb-app.ts";

document.querySelector<HTMLLinkElement>("link[rel=icon]")!.href = favicon;

void bench.init();

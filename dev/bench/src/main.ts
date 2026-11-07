import "../../../app/src/styles/tokens.css";
import favicon from "../../../app/src/assets/favicon.svg?no-inline";
import { bench } from "./bench.ts";
import "./components/wb-app.ts";

document.querySelector<HTMLLinkElement>("link[rel=icon]")!.href = favicon;

void bench.init();

import "@zoon/app/styles/tokens.css";
import favicon from "@zoon/app/assets/favicon.svg?no-inline";
import { lab } from "./lab.ts";
import "./components/lab-app.ts";

document.querySelector<HTMLLinkElement>("link[rel=icon]")!.href = favicon;

void lab.init();

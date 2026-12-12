import "@zoon/app/styles/tokens.css";
import favicon from "@zoon/app/assets/favicon.svg";
import { ENGINES_TOOL } from "./components/rec-app.ts";
import { engines, restorePlan } from "./engines.ts";
import { run } from "./run.ts";

document.querySelector<HTMLLinkElement>("link[rel=icon]")!.href = favicon;

if (ENGINES_TOOL) void restorePlan();

// a dump being read, or read and not saved, is lost with the page, and a check, staging or cleanup stops
addEventListener("beforeunload", (e) => {
  const { phase, zip, saved } = run.value;
  if (phase === "connecting" || phase === "reading" || (zip && !saved) || engines.value.busy) e.preventDefault();
});

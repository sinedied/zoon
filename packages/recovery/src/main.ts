import "@zoon/app/styles/tokens.css";
import favicon from "@zoon/app/assets/favicon.svg";
import { run } from "./run.ts";
import "./components/rec-app.ts";

document.querySelector<HTMLLinkElement>("link[rel=icon]")!.href = favicon;

// a dump being read, or read and not saved, is lost with the page
addEventListener("beforeunload", (e) => {
  const { phase, zip, saved } = run.value;
  if (phase === "connecting" || phase === "reading" || (zip && !saved)) e.preventDefault();
});

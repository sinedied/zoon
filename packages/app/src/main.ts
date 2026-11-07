import "./styles/tokens.css";
import "./components/oz-app.ts";

// Offline and installable when served over http(s) (GitHub Pages). Opened from disk, the single file works as is.
if (import.meta.env.PROD && "serviceWorker" in navigator && location.protocol.startsWith("http")) {
  addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      // offline caching is a bonus: the app works without it
    });
  });
}

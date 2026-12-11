/**
 * Keeps the screen awake while a dump reads: a computer nobody touches dims, then sleeps, and the browser slows a
 * page it thinks is idle while the OP-Z streams. The browser drops the lock when the tab is hidden: it is taken
 * again when the page shows. No wake lock in this browser, or a refusal: the dump reads as it would without it.
 */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | null = null;
  let done = false;
  const take = async () => {
    if (done || document.visibilityState !== "visible" || !("wakeLock" in navigator)) return;
    try {
      lock = await navigator.wakeLock.request("screen");
    } catch {
      lock = null;
    }
    // released while the request was pending
    if (done) await lock?.release().catch(() => {});
  };
  const onVisible = () => {
    if (!lock || lock.released) void take();
  };
  document.addEventListener("visibilitychange", onVisible);
  void take();
  return () => {
    done = true;
    document.removeEventListener("visibilitychange", onVisible);
    void lock?.release().catch(() => {});
    lock = null;
  };
}

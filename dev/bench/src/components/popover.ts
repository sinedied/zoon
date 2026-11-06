/**
 * Puts a popover under its button (left- or right-aligned to it, kept 16 px inside the window). The geometry is set in
 * full, inline, so no engine's UA popover style (inset: 0, margin: auto) stretches it: it is as tall as its content.
 */
export function anchorPopover(pop: HTMLElement, button: HTMLElement | null, align: "left" | "right"): void {
  if (!button) return;
  const r = button.getBoundingClientRect();
  const width = Math.min(pop.offsetWidth || 280, innerWidth - 32);
  Object.assign(pop.style, {
    top: `${r.bottom + 6}px`,
    bottom: "auto",
    height: "auto",
    left: align === "left" ? `${Math.max(16, Math.min(r.left, innerWidth - width - 16))}px` : "auto",
    right: align === "right" ? `${Math.max(16, innerWidth - r.right)}px` : "auto",
  });
}

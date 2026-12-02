/** How far a swipe-deck card is dragged to answer it. */
export const SWIPE_PX = 60;

/** The way a drag of (dx, dy) answers: right, left, up, or null while too short (or down). */
export function swipeWay(dx, dy) {
  if (Math.hypot(dx, dy) < SWIPE_PX) return null;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? "right" : "left";
  return dy < 0 ? "up" : null;
}

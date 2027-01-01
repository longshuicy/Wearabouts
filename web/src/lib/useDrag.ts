import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

const MOVED = 6; // px before a press becomes a drag
const HOLD_MS = 250; // on a touch screen: hold first, so a swipe still scrolls
const EDGE = 70; // px from the top or bottom of the window where dragging scrolls it

/** Drag a piece with the mouse or, after a short hold, a finger. Anything with data-drop="name" is a place to drop it.
 * Put `start(id)` on what can be dragged, and `ghost` on the picture that follows the pointer. */
export function useDrag(onDrop: (id: string, place: string) => void) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const at = useRef({ x: 0, y: 0 });
  const drop = useRef(onDrop);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => {
    drop.current = onDrop;
  });
  useEffect(() => () => stop.current?.(), []);

  // The ghost appears where the pointer already is.
  useEffect(() => {
    if (dragging) place();
  }, [dragging]);
  function place() {
    if (ghost.current) ghost.current.style.transform = `translate(${at.current.x}px, ${at.current.y}px)`;
  }

  const start = (id: string) => (e: ReactPointerEvent) => {
    if (e.button !== 0 || !e.isPrimary) return;
    stop.current?.();
    const touch = e.pointerType !== "mouse";
    const from = { x: e.clientX, y: e.clientY };
    const pointer = e.pointerId;
    const events = new AbortController();
    const on = { signal: events.signal };
    let active = false;
    let frame = 0;
    at.current = from;

    const target = () => document.elementFromPoint(at.current.x, at.current.y)?.closest<HTMLElement>("[data-drop]")?.dataset.drop ?? null;
    const scroll = () => {
      const { y } = at.current;
      const by = y < EDGE ? y - EDGE : y > innerHeight - EDGE ? y - innerHeight + EDGE : 0;
      if (by) {
        window.scrollBy(0, by / 5);
        setOver(target());
      }
      frame = requestAnimationFrame(scroll);
    };
    const begin = () => {
      active = true;
      getSelection()?.removeAllRanges();
      document.body.classList.add("is-dragging");
      setDragging(id);
      frame = requestAnimationFrame(scroll);
    };
    const timer = touch ? window.setTimeout(begin, HOLD_MS) : 0;
    const end = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      events.abort();
      document.body.classList.remove("is-dragging");
      setDragging(null);
      setOver(null);
      stop.current = null;
    };
    stop.current = end;

    window.addEventListener("pointermove", (m) => {
      if (m.pointerId !== pointer) return;
      at.current = { x: m.clientX, y: m.clientY };
      if (!active) {
        if (Math.hypot(m.clientX - from.x, m.clientY - from.y) < MOVED) return;
        if (touch) return end(); // a swipe
        begin();
      }
      place();
      setOver(target());
    }, on);
    window.addEventListener("pointerup", (u) => {
      if (u.pointerId !== pointer) return;
      const where = active ? target() : null;
      if (active) {
        // Letting go is not a click on the link or button it started from.
        const swallow = (c: Event) => { c.preventDefault(); c.stopPropagation(); };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, { capture: true }));
      }
      end();
      if (where) drop.current(id, where);
    }, on);
    window.addEventListener("pointercancel", (c) => c.pointerId === pointer && end(), on);
    window.addEventListener("blur", end, on);
    window.addEventListener("keydown", (k) => k.key === "Escape" && end(), on);
    window.addEventListener("dragstart", (d) => d.preventDefault(), on); // the browser's own drag of pictures and links
    window.addEventListener("contextmenu", (c) => touch && c.preventDefault(), on);
    window.addEventListener("touchmove", (t) => active && t.preventDefault(), { ...on, passive: false });
  };

  return { dragging, over, ghost, start };
}

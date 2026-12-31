import { useEffect, useRef, type ReactNode } from "react";
import { CloseIcon } from "./Icons";

// Bottom sheet on phones, centred dialog on wide screens. Escape and the scrim close it.
// large: more room, and the same height whatever is in it, for a list that is searched.
export function Sheet({ title, onClose, children, actions, large = false }: { title: string; onClose: () => void; children: ReactNode; actions?: ReactNode; large?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // The latest onClose, kept apart so that a parent re-rendering (the wardrobe refreshes every
  // two seconds while pieces are worked on) doesn't reopen the sheet and take the focus away.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
      prev?.focus();
    };
  }, []);

  return (
    <div className="scrim" onClick={onClose}>
      <div ref={ref} className={`sheet ${large ? "is-large" : ""}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" aria-hidden="true" />
        <div className="sheet-head">
          <h2 className="serif sheet-title">{title}</h2>
          {actions ?? (
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <CloseIcon />
            </button>
          )}
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}

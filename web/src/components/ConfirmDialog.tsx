import { useEffect, useRef, type ReactNode } from "react";

/** Asks before something costly or permanent. Opens over a sheet; Escape and the backdrop cancel. */
export function ConfirmDialog({ title, action, danger = false, onAnswer, children }: {
  title: string;
  action: string;
  danger?: boolean;
  onAnswer: (ok: boolean) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="confirm"
      aria-labelledby="confirm-title"
      onCancel={(e) => {
        e.preventDefault();
        onAnswer(false);
      }}
      onKeyDown={(e) => e.key === "Escape" && e.stopPropagation() /* keep the sheet underneath open */}
      onClick={(e) => {
        e.stopPropagation(); // a click here isn't a click on the sheet's scrim
        if (e.target === e.currentTarget) onAnswer(false);
      }}
    >
      <div className="confirm-body stack-12">
        <h2 id="confirm-title" className="serif sheet-title">{title}</h2>
        {children}
        <div className="confirm-actions">
          <button className="btn btn-ghost-border" onClick={() => onAnswer(false)}>Cancel</button>
          <button className={`btn btn-primary ${danger ? "btn-danger" : ""}`} onClick={() => onAnswer(true)}>{action}</button>
        </div>
      </div>
    </dialog>
  );
}

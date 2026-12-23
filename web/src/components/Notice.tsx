import { AlertIcon } from "./Icons";

export function Notices({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <section aria-label="Warnings" className="notices">
      {items.map((t) => (
        <div key={t} className="notice">
          <AlertIcon />
          <span>{t}</span>
        </div>
      ))}
    </section>
  );
}

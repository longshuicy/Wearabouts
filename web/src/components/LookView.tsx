import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { CATEGORIES, MAX_PIECES, typeOf } from "../data/categories";
import { useWardrobe } from "../data/WardrobeProvider";
import type { Outfit } from "../data/types";
import { capitalize } from "../lib/dates";
import { FlatLay, GarmentArt } from "./FlatLay";
import { GarmentSheet } from "./GarmentSheet";
import { CategoryIcon, MinusIcon, SwapIcon } from "./Icons";
import { LooksLink } from "./LooksLink";

/** One look, shown large: picture, name and note, its pieces (click one to edit its labels; swap, remove or add with the buttons) and
 * substitutions. The Day page and the look's own page both use it and add their own buttons. */
export function LookView({ outfit: o, kicker, heading: Heading = "h1", to, editTo, below, children }: {
  outfit: Outfit;
  kicker: string;
  heading?: "h1" | "h2";
  /** makes the name a link */
  to?: string;
  /** the look editor, with a "?" at the end; none when the look can't be changed */
  editTo?: string;
  /** right under the note */
  below?: ReactNode;
  /** the buttons at the end */
  children?: ReactNode;
}) {
  const { data } = useWardrobe();
  const [editId, setEditId] = useState<string | null>(null);
  if (!data) return null;
  const pieces = o.garments.map((g) => data.garmentById.get(g)).filter((g) => !!g);
  const editing = pieces.find((g) => g.id === editId);
  const swaps = (o.substitutions ?? []).flatMap((s) => {
    const from = data.garmentById.get(s.replace);
    const to = s.with.map((w) => data.garmentById.get(w)?.name.toLowerCase()).filter(Boolean);
    return from && to.length ? [{ id: s.replace, from: from.name, to: to.join(" or the ") }] : [];
  });

  return (
    <div className="outfit-layout">
      <figure className="hero-lay tall">
        <FlatLay garments={pieces} label={`${o.name}: ${pieces.map((g) => g.name.toLowerCase()).join(", ")}, laid flat`} />
      </figure>

      <div className="stack-16">
        <section className="stack-8">
          <span className="eyebrow accent">{kicker}</span>
          <Heading className="serif page-title look-title">{to ? <Link to={to}>{o.name}</Link> : o.name}</Heading>
          {o.note && <p className="body">{o.note}</p>}
          {below}
        </section>

        <section>
          <h3 className="eyebrow list-head">In this look</h3>
          {!!o.problems?.length && <p className="small notice">{capitalize(o.problems.join("; "))}.</p>}
          {pieces.map((g) => (
            <div key={g.id} className="look-piece">
            <button type="button" className="garment-row" aria-haspopup="dialog" aria-label={`Edit ${g.name}`} onClick={() => setEditId(g.id)}>
              <div className="garment-thumb"><GarmentArt g={g} small /></div>
              <div className="stack-2">
                <span className="garment-name">{g.name}</span>
                <span className="muted small">{typeOf(g)}{g.colors[0] ? ` · ${g.colors[0].name}` : ""}</span>
              </div>
            </button>
            <LooksLink g={g} className="looks-link" />
            {editTo && <Link className="pill pill-round" data-tip="Swap" to={`${editTo}swap=${encodeURIComponent(g.id)}`} aria-label={`Swap ${g.name}`}><SwapIcon /></Link>}
            {editTo && <Link className="pill pill-round" data-tip="Remove" to={`${editTo}remove=${encodeURIComponent(g.id)}`} aria-label={`Remove ${g.name}`}><MinusIcon /></Link>}
            </div>
          ))}
          {editTo && pieces.length < MAX_PIECES && (
            <div className="pill-row add-pieces" role="group" aria-label="Add a piece">
              <span className="small muted">Add</span>
              {CATEGORIES.filter((c) => data.garments.some((g) => g.category === c.id)).map((c) => (
                <Link key={c.id} className="pill pill-round" data-tip={c.one} aria-label={`Add: ${c.one}`} to={`${editTo}add=${c.id}`}><CategoryIcon category={c.id} /></Link>
              ))}
            </div>
          )}
        </section>

        {swaps.length > 0 && (
          <section className="card stack-8">
            <h3 className="eyebrow">Substitutions</h3>
            {swaps.map((s) => (
              <p key={s.id} className="small-body">
                <strong>{s.from} in the wash?</strong> Wear the {s.to} instead.
              </p>
            ))}
          </section>
        )}

        {children}
      </div>
      {editing && <GarmentSheet garment={editing} config={data.config} onClose={() => setEditId(null)} />}
    </div>
  );
}

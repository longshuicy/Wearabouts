import type { ReactNode } from "react";
import { canBeInLook, CATEGORIES, isExtra, typeOf } from "../data/categories";
import type { Wardrobe } from "../data/WardrobeProvider";
import type { Garment, LaundryRules, Outfit } from "../data/types";
import { colorOrder } from "../lib/colors";
import { capitalize } from "../lib/dates";
import { laundryByWeather } from "../lib/laundry";
import { wardrobeProfile } from "../lib/profile";
import { bandRange, deg, tempSpan, type Units } from "../lib/units";
import { occasionLabel } from "../planner/planner";
import { Lay, piecePictures, PieceStrip } from "./Art";

// What goes in the magazine: each section is some full pages (its opener, a large look), then rows that
// usePages.ts spreads over as many pages as they need. All text is already in the app; nothing asks the AI.
// Left out on purpose, as a PDF is easily passed on: the weekly plan, the location, the weather and settings.

export const SECTION_NAMES = {
  style: "Your style",
  features: "Favorite looks",
  lookbook: "The lookbook",
  collection: "The collection",
  review: "In review",
  laundry: "Laundry",
  ideas: "What’s next",
} as const;
export type SectionId = keyof typeof SECTION_NAMES;

/** Never split over two pages. keep: stays with the next row, as a heading does. */
export interface Row { key: string; node: ReactNode; keep?: boolean }
export interface Section {
  id: SectionId;
  title: string;
  /** one line for the contents page */
  about: string;
  full: { key: string; node: ReactNode }[];
  rows: Row[];
}

export interface Issue { data: Wardrobe; favourites: string[]; onlyFavourites: boolean; laundry: LaundryRules; units: Units }

const many = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const days = (n: number) => many(n, "day");
/** Ids the AI sometimes leaves in a note: dropped in brackets, else the piece's name. */
const tidy = (note: string, { garmentById }: Wardrobe) =>
  note.replace(/\s*\(img-\d+\)/g, "").replace(/\bimg-\d+\b/g, (id) => garmentById.get(id)?.name.toLowerCase() ?? "one piece");
const chunk = <T,>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

export const favouriteLooks = ({ data, favourites }: Pick<Issue, "data" | "favourites">) =>
  favourites.map((id) => data.outfitById.get(id)).filter((o): o is Outfit => !!o);

export const piecesOf = (data: Wardrobe, ids: string[]) => ids.map((id) => data.garmentById.get(id)).filter((g): g is Garment => !!g);

/** The cover: every piece, by color. */
export const coverPieces = (data: Wardrobe) => data.garments.filter((g) => canBeInLook(g)).sort((a, b) => colorOrder(a) - colorOrder(b));

export function buildSections(issue: Issue): Section[] {
  return [style(issue), features(issue), lookbook(issue), collection(issue), review(issue), laundry(issue), ideas(issue)].filter((s) => !!s);
}

const head = (key: string, title: string, side?: string): Row => ({
  key, keep: true, node: <header className="mag-head"><h3>{title}</h3>{side && <span>{side}</span>}</header>,
});

function Opener({ title, intro, children, className = "" }: { title: string; intro?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={`mag-opener ${className}`}>
      <div className="mag-opener-art">{children}</div>
      <h2>{title}</h2>
      {intro && <p>{intro}</p>}
    </div>
  );
}

/** Says when the AI's notes are older than the wardrobe. */
function Written({ data: { analysis: a } }: { data: Wardrobe }) {
  if (!a?.computed_at) return null;
  const date = new Date(a.computed_at).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
  return <p className="mag-small">{a.stale ? `Notes written ${date}. Your wardrobe or looks have changed since.` : `Notes written ${date}.`}</p>;
}

function style({ data }: Issue): Section | null {
  const a = data.analysis;
  if (!a) return null;
  const dna = a.style_dna;
  const { colors, bars } = wardrobeProfile(data.garments.filter((g) => canBeInLook(g) && !isExtra(g)));
  const rows: Row[] = [{
    key: "style-lead",
    node: (
      <div className="mag-lead">
        <p className="mag-dropcap">{dna.summary}</p>
        <div className="mag-aside">
          {dna.silhouettes.length > 0 && <><h4>Shapes</h4><p>{dna.silhouettes.map(capitalize).join(", ")}</p></>}
          {dna.aesthetics.length > 0 && <><h4>Styles</h4><p>{dna.aesthetics.map(capitalize).join(", ")}</p></>}
          <Written data={data} />
        </div>
      </div>
    ),
  }];
  if (colors.length) rows.push(head("style-colors", "Your colors"), {
    key: "style-palette",
    node: (
      <div className="mag-palette">
        {colors.slice(0, 6).map((c) => (
          <div key={c.name}><span style={{ background: c.hex }} /><strong>{capitalize(c.name)}</strong><em>{Math.round(c.share * 100)}%</em></div>
        ))}
      </div>
    ),
  });
  if (bars.length) rows.push(head("style-numbers", "By the numbers"), {
    key: "style-bars",
    node: (
      <div className="mag-two">
        {bars.map(([title, counts]) => (
          <div key={title} className="mag-bars">
            <h4>{title}</h4>
            {counts.slice(0, 5).map(([text, n]) => {
              const share = Math.round((n / data.garments.filter((g) => canBeInLook(g) && !isExtra(g)).length) * 100);
              return <div key={text}><span>{capitalize(text)}</span><i><b style={{ width: `${share}%` }} /></i><em>{share}%</em></div>;
            })}
          </div>
        ))}
      </div>
    ),
  });
  if (dna.traits?.length) rows.push(head("style-traits", "Up close"), ...chunk(dna.traits, 2).map((pair, i) => ({
    key: `style-trait-${i}`,
    node: <div className="mag-two">{pair.map((t) => <div key={t.aspect} className="mag-note"><h4>{capitalize(t.aspect)}</h4><p>{t.note}</p></div>)}</div>,
  })));
  if (dna.formulas?.length) rows.push(head("style-formulas", "Combinations that work for you"), ...chunk(dna.formulas, 3).map((pair, i) => ({
    key: `style-formula-${i}`,
    node: (
      <div className="mag-three">
        {pair.map((f) => <div key={f.name} className="mag-note"><PieceStrip items={piecesOf(data, f.garments)} /><h4>{f.name}</h4><p>{f.note}</p></div>)}
      </div>
    ),
  })));
  return {
    id: "style", title: SECTION_NAMES.style, about: dna.headline || dna.aesthetics.slice(0, 3).map(capitalize).join(", "), rows,
    full: [{
      key: "style-open",
      node: (
        <Opener title={SECTION_NAMES.style} intro={dna.headline} className="is-colors">
          {colors.slice(0, 7).map((c) => <span key={c.name} style={{ background: c.hex, flex: Math.max(c.share, 0.04) * 100 }} />)}
        </Opener>
      ),
    }],
  };
}

const LAYOUTS = ["", "is-low", "is-side"];

function features(issue: Issue): Section | null {
  const { data } = issue;
  const looks = favouriteLooks(issue);
  if (!looks.length) return null;
  return {
    id: "features", title: SECTION_NAMES.features, about: looks.slice(0, 2).map((o) => o.name).join(", "), rows: [],
    full: looks.map((o, i) => {
      const pieces = piecesOf(data, o.garments);
      return {
        key: `feature-${o.id}`,
        node: (
          <article className={`mag-feature ${LAYOUTS[i % LAYOUTS.length]}`}>
            <Lay pieces={pieces} label={o.name} px={1500} />
            <div className="mag-feature-text">
              <h2>{o.name}</h2>
              <p className="mag-small">{tags(o, issue)}</p>
              {o.note && <blockquote>{tidy(o.note, data)}</blockquote>}
              <ul>{pieces.map((g) => <li key={g.id}><span style={{ background: g.colors[0]?.hex }} />{g.name}</li>)}</ul>
            </div>
          </article>
        ),
      };
    }),
  };
}

/** "Work from home, 50°–68°" */
function tags(o: Outfit, { data, units }: Pick<Issue, "data" | "units">, occasion = true): string {
  const where = occasion && data.config && o.facets.occasion?.[0] ? occasionLabel(data.config, o.facets.occasion[0]) : "";
  const [lo, hi] = o.temp_c;
  const temps = lo <= -40 || hi >= 45 ? tempSpan(o) : `${deg(lo, units)}–${deg(hi, units)}`;
  return [where, temps].filter(Boolean).join(", ");
}

function lookbook(issue: Issue): Section | null {
  const { data } = issue;
  const looks = issue.onlyFavourites ? favouriteLooks(issue) : data.outfits;
  if (!looks.length) return null;
  const order = data.config?.occasions.map((o) => o.id) ?? [];
  const groups = new Map<string, Outfit[]>(order.map((id) => [id, []]));
  for (const o of looks) {
    const id = o.facets.occasion?.[0] ?? "";
    groups.set(id, [...(groups.get(id) ?? []), o]);
  }
  const filled = [...groups].filter(([, list]) => list.length);
  const label = (id: string) => (id && data.config ? occasionLabel(data.config, id) : "Any occasion");
  const cover = [...filled].sort((a, b) => b[1].length - a[1].length).map(([, list]) => list[0]);
  const shown = [...new Set([...cover, ...looks])].slice(0, 4);
  return {
    id: "lookbook", title: SECTION_NAMES.lookbook, about: `${many(looks.length, "look")} for ${many(filled.length, "occasion")}`,
    full: [{
      key: "lookbook-open",
      node: (
        <Opener title={SECTION_NAMES.lookbook} intro={`${many(looks.length, "look")}, sorted by where you’d wear them.`} className={shown.length === 4 ? "is-looks" : "is-look"}>
          {(shown.length === 4 ? shown : shown.slice(0, 1)).map((o) => <Lay key={o.id} pieces={piecesOf(data, o.garments)} label={o.name} px={shown.length < 4 ? 1400 : 760} />)}
        </Opener>
      ),
    }],
    rows: filled.flatMap(([id, list]) => [
      head(`lookbook-${id}`, label(id), many(list.length, "look")),
      ...chunk(list, 3).map((three, i) => ({
        key: `lookbook-${id}-${i}`,
        node: (
          <div className="mag-looks">
            {three.map((o) => (
              <figure key={o.id}>
                <Lay pieces={piecesOf(data, o.garments)} label={o.name} />
                <figcaption><strong>{o.name}</strong><span>{tags(o, issue, false)}</span></figcaption>
              </figure>
            ))}
          </div>
        ),
      })),
    ]),
  };
}

function collection({ data }: Issue): Section | null {
  const garments = data.garments.filter((g) => canBeInLook(g));
  if (!garments.length) return null;
  const groups = CATEGORIES.map((c) => {
    const types = data.config?.types?.[c.id] ?? [];
    const place = (g: Garment) => { const i = types.indexOf(g.type ?? ""); return i < 0 ? types.length : i; };
    return { ...c, items: garments.filter((g) => g.category === c.id).sort((a, b) => place(a) - place(b) || a.name.localeCompare(b.name)) };
  }).filter((c) => c.items.length).map((c) => ({ ...c, picture: piecePictures(c.items) }));
  return {
    id: "collection", title: SECTION_NAMES.collection, about: `All ${many(garments.length, "piece")}, from ${groups[0].many.toLowerCase()} to ${groups[groups.length - 1].many.toLowerCase()}`,
    full: [{
      key: "collection-open",
      node: (
        <Opener title={SECTION_NAMES.collection} intro={`Everything you own: ${many(garments.length, "piece")}.`} className="is-mosaic">
          <div style={{ gridTemplateColumns: `repeat(${Math.max(4, Math.ceil(Math.sqrt(garments.length)))}, 1fr)` }}>{groups.flatMap((c) => c.items).map(piecePictures(garments, 160))}</div>
        </Opener>
      ),
    }],
    rows: groups.flatMap((c) => [
      head(`collection-${c.id}`, c.many, many(c.items.length, "piece")),
      ...chunk(c.items, 5).map((five, i) => ({
        key: `collection-${c.id}-${i}`,
        node: (
          <div className="mag-pieces">
            {five.map((g) => (
              <figure key={g.id}>
                {c.picture(g)}
                <figcaption>
                  <em>{typeOf(g)}</em>
                  <strong>{g.name}</strong>
                  <span>{[g.colors.slice(0, 2).map((x) => x.name).join(" and "), g.material].filter(Boolean).map((x) => capitalize(x!)).join(", ")}</span>
                </figcaption>
              </figure>
            ))}
          </div>
        ),
      })),
    ]),
  };
}

function review({ data }: Issue): Section | null {
  const a = data.analysis;
  if (!a) return null;
  const uses = new Map<string, number>();
  for (const o of data.outfits) for (const id of o.garments) uses.set(id, (uses.get(id) ?? 0) + 1);
  const unused = data.garments.filter((g) => canBeInLook(g) && !isExtra(g) && !uses.get(g.id));
  // Notes about pieces that are gone are dropped.
  const notes = (list: { garment: string; note: string }[], prefix: string) => {
    const picture = piecePictures(piecesOf(data, list.map((n) => n.garment)));
    return chunk(list.filter((n) => data.garmentById.has(n.garment)), 2).map((pair, i) => ({
      key: `${prefix}-${i}`,
      node: (
        <div className="mag-two">
          {pair.map((n) => {
            const g = data.garmentById.get(n.garment)!;
            return <div key={g.id} className="mag-used">{picture(g)}<div><h4>{g.name}</h4><span>In {many(uses.get(g.id) ?? 0, "look")}</span><p>{tidy(n.note, data)}</p></div></div>;
          })}
        </div>
      ),
    }));
  };
  const rows: Row[] = [];
  const add = (key: string, title: string, found: Row[], side?: string) => { if (found.length) rows.push(head(key, title, side), ...found); };
  add("review-most", "Most used", notes(a.heavy_lifters, "review-lifter"));
  add("review-least", "Ideas for rarely used pieces", notes(a.forgotten, "review-forgotten"));
  add("review-unused", "Not in any look yet", chunk(unused, 10).map((ten, i) => ({ key: `review-unused-${i}`, node: <PieceStrip items={ten} /> })), many(unused.length, "piece"));
  add("review-same", "Similar pieces", chunk(a.redundant.filter((r) => piecesOf(data, r.garments).length > 1), 2).map((pair, i) => ({
    key: `review-same-${i}`,
    node: <div className="mag-two">{pair.map((r) => <div key={r.garments.join()} className="mag-note"><PieceStrip items={piecesOf(data, r.garments)} /><p>{tidy(r.note, data)}</p></div>)}</div>,
  })));
  add("review-gaps", "Gaps", chunk(a.missing_links, 3).map((pair, i) => ({
    key: `review-gap-${i}`,
    node: (
      <div className="mag-three">
        {pair.map((m) => (
          <div key={m.facet + m.value} className="mag-note">
            <h4>{m.facet === "occasion" && data.config ? occasionLabel(data.config, m.value) : capitalize(m.value.replace(/-/g, " "))}</h4>
            <span>{many(m.outfits, "look")}</span><p>{tidy(m.note, data)}</p>
          </div>
        ))}
      </div>
    ),
  })));
  if (!rows.length) return null;
  rows.push({ key: "review-written", node: <Written data={data} /> });
  const star = a.heavy_lifters.find((h) => data.garmentById.has(h.garment));
  const stars = piecesOf(data, a.heavy_lifters.map((h) => h.garment)).slice(0, 3);
  return {
    id: "review", title: SECTION_NAMES.review, about: "What works hard, what rests, and what’s missing", rows,
    full: [{
      key: "review-open",
      node: <Opener title={SECTION_NAMES.review} intro={star && `“${tidy(star.note, data)}”`} className="is-stars">{stars.map(piecePictures(stars, 800))}</Opener>,
    }],
  };
}

function laundry({ data, laundry: own, units }: Issue): Section | null {
  if (!data.config) return null;
  const { rows, firsts, rules, config } = laundryByWeather(data.outfits, data.garmentById, data.config, own);
  const known = rows.filter((r) => r.ideal !== null);
  if (!known.length) return null;
  const ideals = known.map((r) => r.ideal!), soonest = Math.min(...ideals), latest = Math.max(...ideals);
  const washed = Object.entries(config.wear_groups).filter(([, g]) => g.wears_before_wash);
  const ideal = soonest === latest ? days(latest) : `${soonest}–${latest} days`;
  return {
    id: "laundry", title: SECTION_NAMES.laundry, about: `A wash every ${ideal}`, full: [],
    rows: [
      { key: "laundry-open", keep: true, node: <div className="mag-title"><h2>{SECTION_NAMES.laundry}</h2><p>Wash every {ideal}, and there is always something to choose from.</p></div> },
      {
        key: "laundry-table",
        node: (
          <table className="mag-table">
            <thead><tr><th>Weather</th><th>Wash</th><th>Clean looks last</th><th>Each wash</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.band}>
                  <th>{capitalize(r.band)} <span>{bandRange(r.temps, units)}</span></th>
                  {r.ideal === null ? <td colSpan={3}>Too few looks to say ({r.looks})</td>
                    : <><td>Every {days(r.ideal)}</td><td>Up to {days(r.stretch)}</td><td>{r.load} pieces</td></>}
                </tr>
              ))}
            </tbody>
          </table>
        ),
      },
      {
        key: "laundry-notes",
        node: (
          <div className="mag-two">
            {firsts.length > 0 && <div className="mag-note"><h4>What runs out first</h4><p>{capitalize(firsts.join(" or "))}.</p></div>}
            <div className="mag-note"><h4>Your rules</h4><p>Loads of {rules.load} pieces, at most {days(rules.longest)} apart. Washed after: {washed.map(([name, g]) => `${name} ${many(g.wears_before_wash!, "wear")}`).join(", ")}.</p></div>
          </div>
        ),
      },
    ],
  };
}

function ideas({ data }: Issue): Section | null {
  const a = data.analysis;
  const worth = [...(a?.worth_adding ?? [])].sort((x, y) => x.priority - y.priority);
  const insp = a?.inspiration;
  if (!a || (!worth.length && !insp?.styles.length && !insp?.brands.length)) return null;
  const rows: Row[] = [];
  if (insp?.styles.length) rows.push(head("ideas-styles", "Styles to try"), ...chunk(insp.styles, 2).map((pair, i) => ({
    key: `ideas-style-${i}`,
    node: (
      <div className="mag-two">
        {pair.map((s) => <div key={s.name} className="mag-note"><PieceStrip items={piecesOf(data, s.garments)} /><h4>{s.name}</h4><p>{s.why}</p><p><strong>Try it:</strong> {s.try_it}</p></div>)}
      </div>
    ),
  })));
  if (worth.length) rows.push(head("ideas-worth", "Worth adding"), ...chunk(worth, 2).map((pair, i) => ({
    key: `ideas-worth-${i}`,
    node: (
      <div className="mag-two">
        {pair.map((w) => <div key={w.name} className="mag-note"><PieceStrip items={piecesOf(data, w.pairs_with).slice(0, 5)} /><h4>{w.name}</h4><span>+{many(w.new_outfits, "look")}</span><p>{tidy(w.why, data)}</p></div>)}
      </div>
    ),
  })));
  if (insp?.brands.length) rows.push(head("ideas-brands", "Brands to look at", "Suggested by AI, not checked"), ...chunk(insp.brands, 3).map((pair, i) => ({
    key: `ideas-brand-${i}`,
    node: <div className="mag-three">{pair.map((b) => <div key={b.name} className="mag-note"><h4>{b.name}</h4><span>{capitalize(b.price)}</span><p>{b.known_for}</p><p>{b.why}</p></div>)}</div>,
  })));
  if (insp?.searches.length) rows.push(head("ideas-search", "Search for pictures"), { key: "ideas-searches", node: <p className="mag-searches">{insp.searches.join(", ")}</p> });
  rows.push({ key: "ideas-written", node: <Written data={data} /> });
  const own = piecesOf(data, insp?.styles[0]?.garments ?? worth[0]?.pairs_with ?? []);
  return {
    id: "ideas", title: SECTION_NAMES.ideas, about: insp?.styles.length ? "Styles to try, and what would be worth adding" : "What would be worth adding", rows,
    full: [{
      key: "ideas-open",
      node: (
        <Opener title={SECTION_NAMES.ideas} className="is-stars"
          intro={worth[0] ? `${worth[0].name} would add ${many(worth[0].new_outfits, "look")} to what you already own.` : insp?.styles[0]?.why}>
          {own.slice(0, 3).map(piecePictures(own.slice(0, 3), 800))}
        </Opener>
      ),
    }],
  };
}

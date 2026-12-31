import type { ReactNode } from "react";
import { canBeInLook, CATEGORIES, comboName, isExtra, typeOf } from "../data/categories";
import type { Wardrobe } from "../data/WardrobeProvider";
import type { Garment, LaundryRules, Outfit } from "../data/types";
import { colorMix, hexOrder } from "../lib/colors";
import { capitalize } from "../lib/dates";
import { laundryByWeather } from "../lib/laundry";
import { wardrobeProfile } from "../lib/profile";
import { usage, type PieceUse } from "../lib/usage";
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

/** Never split over two pages. keep: stays with the next row, as a heading does. grow: its pictures get taller to fill the page. */
export interface Row { key: string; node: ReactNode; keep?: boolean; grow?: boolean }
export interface Section {
  id: SectionId;
  title: string;
  /** one line for the contents page, and the pieces pictured there */
  about: string;
  art?: Garment[];
  full: { key: string; node: ReactNode }[];
  rows: Row[];
}

export interface Issue { data: Wardrobe; favourites: string[]; onlyFavourites: boolean; laundry: LaundryRules; units: Units }

const many = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
/** The magazine has no "Show all", so the least used pieces only. */
const RARE_SHOWN = 8;
const days = (n: number) => many(n, "day");
/** Ids the AI sometimes leaves in a note: dropped in brackets, else the piece's name. */
const tidy = (note: string, { garmentById }: Wardrobe) =>
  note.replace(/\s*\(img-\d+\)/g, "").replace(/\bimg-\d+\b/g, (id) => garmentById.get(id)?.name.toLowerCase() ?? "one piece");
const chunk = <T,>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
/** Rows of at most `most`, as equal as possible: 7 is 3, 2 and 2, so no row is left with one item and blank space. */
function evenly<T>(items: T[], most: number): T[][] {
  const rows = Math.ceil(items.length / most);
  return Array.from({ length: rows }, (_, i) => items.slice(Math.ceil((i * items.length) / rows), Math.ceil(((i + 1) * items.length) / rows)));
}
const columns = (n: number) => ({ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` });
/** Black or white, whichever is easier to read on this color. */
const inkOn = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 140 ? "#302d28" : "#fffdf9";
};

export const favouriteLooks = ({ data, favourites }: Pick<Issue, "data" | "favourites">) =>
  favourites.map((id) => data.outfitById.get(id)).filter((o): o is Outfit => !!o);

export const piecesOf = (data: Wardrobe, ids: string[]) => ids.map((id) => data.garmentById.get(id)).filter((g): g is Garment => !!g);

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
  return <p className="mag-small">{a.stale ? `Notes written ${date}. Counts and lists are newer.` : `Notes written ${date}.`}</p>;
}

function style({ data }: Issue): Section | null {
  const a = data.analysis;
  if (!a) return null;
  const dna = a.style_dna;
  const worn = data.garments.filter((g) => canBeInLook(g) && !isExtra(g));
  const { colors, bars } = wardrobeProfile(worn);
  const palette = [...new Map(colorMix(worn, Infinity).reverse().map((c) => [c.hex.toLowerCase(), c])).values()] // of two names for one color, the more common
    .sort((x, y) => hexOrder(x.hex) - hexOrder(y.hex));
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
  if (colors.length) rows.push(head("style-colors", "Worn most"), {
    key: "style-palette", grow: true,
    node: (
      <div className="mag-palette">
        {colors.map((c) => (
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
  if (dna.traits?.length) rows.push(head("style-traits", "Up close"), ...evenly(dna.traits, 3).map((pair, i) => ({
    key: `style-trait-${i}`,
    node: <div className="mag-three" style={columns(pair.length)}>{pair.map((t) => <div key={t.aspect} className="mag-note"><h4>{capitalize(t.aspect)}</h4><p>{t.note}</p></div>)}</div>,
  })));
  const combos = (dna.formulas ?? []).filter((f) => piecesOf(data, f.garments).length > 1);
  if (combos.length) rows.push(head("style-formulas", "Combinations that work for you"), ...combos.map((f) => {
    const pieces = piecesOf(data, f.garments);
    return {
      key: `style-formula-${f.garments.join()}`, grow: true,
      node: <div className="mag-combo"><Lay pieces={pieces} label={comboName(pieces)} px={760} /><div><h4>{comboName(pieces)}</h4><p>{f.note}</p></div></div>,
    };
  }));
  return {
    id: "style", title: SECTION_NAMES.style, about: dna.headline || dna.aesthetics.slice(0, 3).map(capitalize).join(", "), rows, art: piecesOf(data, combos[0]?.garments ?? []),
    full: [{
      key: "style-open",
      node: (
        <Opener title={SECTION_NAMES.style} intro={dna.headline} className="is-colors">
          {evenly(palette, 6).map((row) => <div key={row[0].name}>{row.map((c) => <span key={c.name} style={{ background: c.hex, color: inkOn(c.hex) }}>{capitalize(c.name)}</span>)}</div>)}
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
    id: "features", title: SECTION_NAMES.features, about: looks.slice(0, 2).map((o) => o.name).join(", "), rows: [], art: piecesOf(data, looks[0].garments),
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
    id: "lookbook", title: SECTION_NAMES.lookbook, about: `${many(looks.length, "look")} for ${many(filled.length, "occasion")}`, art: piecesOf(data, shown[0].garments),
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
      ...evenly(list, 3).map((three, i) => ({
        key: `lookbook-${id}-${i}`, grow: true,
        node: (
          <div className={`mag-looks is-${three.length}`} style={columns(three.length)}>
            {three.map((o) => (
              <figure key={o.id}>
                <Lay pieces={piecesOf(data, o.garments)} label={o.name} px={three.length < 3 ? 760 : 620} />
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
  }).filter((c) => c.items.length).reduce<{ id: string; many: string; items: Garment[] }[]>((all, c) => { // one or two pieces join the group before
    const last = all[all.length - 1];
    if (!last || c.items.length > 2) return [...all, c];
    return [...all.slice(0, -1), { ...last, many: `${last.many} and ${c.many.toLowerCase()}`, items: [...last.items, ...c.items] }];
  }, []).map((c) => ({ ...c, picture: piecePictures(c.items) }));
  return {
    id: "collection", title: SECTION_NAMES.collection, about: `All ${many(garments.length, "piece")}, from ${groups[0].many.toLowerCase()} to ${groups[groups.length - 1].many.toLowerCase()}`, art: garments.filter((g) => !isExtra(g)).filter((g, i, all) => all.findIndex((x) => x.category === g.category) === i),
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
      ...evenly(c.items, 5).map((five, i) => ({
        key: `collection-${c.id}-${i}`, grow: true,
        node: (
          <div className="mag-pieces" style={columns(five.length)}>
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
  const { uses, most, rare, gaps } = usage(data);
  const unused = data.garments.filter((g) => canBeInLook(g) && !isExtra(g) && !uses.get(g.id));
  const notes = (list: PieceUse[], prefix: string, most: number) => {
    const picture = piecePictures(list.map((p) => p.g));
    return evenly(list, most).map((row, i) => ({
      key: `${prefix}-${i}`, grow: true,
      node: (
        <div className="mag-three" style={columns(row.length)}>
          {row.map(({ g, looks, note }) => (
            <div key={g.id} className="mag-note mag-used">{picture(g)}<h4>{g.name}</h4><span>In {many(looks, "look")}</span>{note && <p>{tidy(note, data)}</p>}</div>
          ))}
        </div>
      ),
    }));
  };
  const rows: Row[] = [];
  const add = (key: string, title: string, found: Row[], side?: string) => { if (found.length) rows.push(head(key, title, side), ...found); };
  add("review-most", "Most used", notes(most, "review-lifter", 3));
  add("review-least", "Rarely used", notes(rare.slice(0, RARE_SHOWN), "review-forgotten", 4), many(rare.length, "piece"));
  add("review-unused", "Not in any look yet", evenly(unused, 10).map((ten, i) => ({ key: `review-unused-${i}`, node: <PieceStrip items={ten} /> })), many(unused.length, "piece"));
  add("review-same", "Similar pieces", chunk(a.redundant.filter((r) => piecesOf(data, r.garments).length > 1), 2).map((pair, i) => ({
    key: `review-same-${i}`,
    node: <div className="mag-two">{pair.map((r) => <div key={r.garments.join()} className="mag-note"><PieceStrip items={piecesOf(data, r.garments)} least={2} /><p>{tidy(r.note, data)}</p></div>)}</div>,
  })));
  add("review-gaps", "Gaps", evenly(gaps, 3).map((pair, i) => ({
    key: `review-gap-${i}`,
    node: (
      <div className="mag-three" style={columns(pair.length)}>
        {pair.map((m) => (
          <div key={m.facet + m.value} className="mag-note">
            <h4>{m.facet === "occasion" && data.config ? occasionLabel(data.config, m.value) : capitalize(m.value.replace(/-/g, " "))}</h4>
            <span>{many(m.looks, "look")}</span>{m.note && <p>{tidy(m.note, data)}</p>}
          </div>
        ))}
      </div>
    ),
  })));
  if (!rows.length) return null;
  rows.push({ key: "review-written", node: <Written data={data} /> });
  const star = most.find((p) => p.note)?.note;
  const stars = most.slice(0, 3).map((p) => p.g);
  return {
    id: "review", title: SECTION_NAMES.review, about: "What works hard, what rests, and what’s missing", rows, art: most[0] ? [most[0].g] : unused.slice(0, 1),
    full: [{
      key: "review-open",
      node: <Opener title={SECTION_NAMES.review} intro={star && `“${tidy(star, data)}”`} className="is-stars">{stars.map(piecePictures(stars, 800))}</Opener>,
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
    id: "laundry", title: SECTION_NAMES.laundry, about: `A wash every ${ideal}`, full: [], art: data.garments.filter((g) => canBeInLook(g) && g.category === "top").slice(0, 2),
    rows: [
      { key: "laundry-open", keep: true, node: <div className="mag-title"><h2>{SECTION_NAMES.laundry}</h2><p>Wash every {ideal}, and there is always something to choose from.</p></div> },
      {
        key: "laundry-table", grow: true,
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
  if (insp?.styles.length) rows.push(head("ideas-styles", "Styles to try"), ...evenly(insp.styles, 2).map((pair, i) => ({
    key: `ideas-style-${i}`, grow: true,
    node: (
      <div className="mag-two">
        {pair.map((s) => <div key={s.name} className="mag-note"><Lay pieces={piecesOf(data, s.garments)} label={s.name} /><h4>{s.name}</h4><p>{s.why}</p><p><strong>Try it:</strong> {s.try_it}</p></div>)}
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
  if (insp?.brands.length) rows.push(head("ideas-brands", "Brands to look at", "Suggested by AI, not checked"), ...evenly(insp.brands, 3).map((pair, i) => ({
    key: `ideas-brand-${i}`,
    node: <div className="mag-three" style={columns(pair.length)}>{pair.map((b) => <div key={b.name} className="mag-note"><h4>{b.name}</h4><span>{capitalize(b.price)}</span><p>{b.known_for}</p><p>{b.why}</p></div>)}</div>,
  })));
  if (insp?.searches.length) rows.push(head("ideas-search", "Search for pictures"), { key: "ideas-searches", node: <p className="mag-searches">{insp.searches.join(", ")}</p> });
  rows.push({ key: "ideas-written", node: <Written data={data} /> });
  const own = piecesOf(data, insp?.styles[0]?.garments ?? worth[0]?.pairs_with ?? []);
  return {
    id: "ideas", title: SECTION_NAMES.ideas, about: insp?.styles.length ? "Styles to try, and what would be worth adding" : "What would be worth adding", rows, art: own.slice(0, 5),
    full: [{
      key: "ideas-open",
      node: (
        <Opener title={SECTION_NAMES.ideas} className="is-look"
          intro={worth[0] ? `${worth[0].name} would add ${many(worth[0].new_outfits, "look")} to what you already own.` : insp?.styles[0]?.why}>
          {own.length > 0 && <Lay pieces={own} label={insp?.styles[0]?.name ?? worth[0].name} px={1400} />}
        </Opener>
      ),
    }],
  };
}

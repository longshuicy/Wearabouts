import { useEffect, useRef, useState, type CSSProperties } from "react";
import { garmentImage } from "../data/WardrobeProvider";
import { isExtra } from "../data/categories";
import type { Garment } from "../data/types";

// Asymmetric flat-lay composition. Photos when the pipeline has them; otherwise a flat
// silhouette in the garment's main colour.

const SHAPES: Record<string, string> = {
  coat: "M30 6 L44 4 L50 30 L56 4 L70 6 L86 26 L92 88 L80 90 L74 44 L74 96 L26 96 L26 44 L20 90 L8 88 L14 26 Z",
  shirt: "M32 8 L44 4 L50 12 L56 4 L68 8 L84 30 L90 78 L80 80 L72 40 L72 94 L28 94 L28 40 L20 80 L10 78 L16 30 Z",
  knit: "M32 10 Q50 16 68 10 L84 30 L90 80 L80 82 L72 42 L72 92 Q50 96 28 92 L28 42 L20 82 L10 80 L16 30 Z",
  tee: "M30 10 L42 6 Q50 14 58 6 L70 10 L88 26 L78 36 L70 30 L70 92 L30 92 L30 30 L22 36 L12 26 Z",
  trousers: "M28 4 L72 4 L76 96 L58 96 L50 34 L42 96 L24 96 Z",
  skirt: "M34 8 L66 8 L84 92 L16 92 Z",
  dress: "M40 4 L44 4 L46 14 L54 14 L56 4 L60 4 L62 28 L82 94 L18 94 L38 28 Z",
  shoe: "M8 60 L8 42 Q20 42 28 50 Q44 60 70 62 Q92 64 92 76 L92 80 L8 80 Z",
  bag: "M22 40 L78 40 L84 90 L16 90 Z M38 40 Q38 18 50 18 Q62 18 62 40",
  umbrella: "M4 50 Q8 10 50 8 Q92 10 96 50 Q84 42 73 50 Q62 42 52 50 L52 86 Q52 96 43 96 Q34 96 34 86 L38 86 Q38 92 43 92 Q48 92 48 86 L48 50 Q38 42 27 50 Q16 42 4 50 Z",
  ring: "M50 14 A36 36 0 1 1 49.9 14 Z M50 24 A26 26 0 1 0 50.1 24 Z",
  scarf: "M30 6 Q50 18 70 6 L74 26 L62 32 L66 94 L48 94 L46 34 L26 26 Z",
};

function shapeFor(g: Garment): string {
  const sub = g.subcategory.toLowerCase();
  if (g.category === "outerwear") return SHAPES.coat;
  if (g.category === "dress") return SHAPES.dress;
  if (g.category === "shoes") return SHAPES.shoe;
  if (g.category === "accessory") return SHAPES.scarf;
  if (g.category === "bag") return SHAPES.bag;
  if (g.category === "jewelry") return SHAPES.ring;
  if (g.category === "umbrella") return SHAPES.umbrella;
  if (g.category === "bottom") return /skirt/.test(sub) ? SHAPES.skirt : SHAPES.trousers;
  if (/shirt|blouse|oxford/.test(sub) && !/t-?shirt/.test(sub)) return SHAPES.shirt;
  if (/sweater|knit|cardigan|jumper|hoodie|sweatshirt/.test(sub)) return SHAPES.knit;
  return SHAPES.tee;
}

function darken(hex: string, f = 0.85) {
  const n = parseInt(hex.replace("#", ""), 16);
  const c = (s: number) => Math.round(((n >> s) & 255) * f).toString(16).padStart(2, "0");
  return `#${c(16)}${c(8)}${c(0)}`;
}

/** What stands in for a piece without a photo, in a box of 100 by 100. */
export const silhouette = (g: Garment) => ({ path: shapeFor(g), color: g.colors[0]?.hex ?? "#A69E92" });

/** scale: how much of its frame the piece fills, from tileScales. */
export function GarmentArt({ g, small = false, scale = 1, className }: { g: Garment; small?: boolean; scale?: number; className?: string }) {
  const style = scale < 1 ? { transform: `scale(${scale.toFixed(2)})` } : undefined;
  const src = garmentImage(g, small);
  if (src) return <img src={src} alt="" loading="lazy" decoding="async" className={className} style={style} />;
  const { path, color } = silhouette(g);
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" className={className} style={style}>
      <path d={path} fill={color} stroke={darken(color)} strokeWidth={1} strokeLinejoin="round" />
    </svg>
  );
}

// ---------------------------------------------------------------- composition
//
// Pieces are laid out in "real" units so they keep true relative scale, using each photo's own
// proportions. Clothes are sized by their length on the body, not by their longest side: spread
// sleeves would otherwise shrink a shirt next to a vest. Each look gets one of a few arrangements,
// mirrored or not and with its own tilts, chosen from its pieces so it always looks the same.

const has = (g: Garment, re: RegExp) => re.test(`${g.subcategory} ${g.name}`.toLowerCase());

/** Real length from shoulder or waist to hem, laid flat, in centimetres. */
function lengthOf(g: Garment): number {
  switch (g.category) {
    case "bottom":
      if (has(g, /\bshorts\b/)) return 40;
      if (has(g, /skirt/)) return has(g, /maxi/) ? 92 : has(g, /mini|ruffle/) ? 42 : 70;
      return has(g, /overall/) ? 130 : 102;
    case "dress":
      return has(g, /maxi/) ? 135 : has(g, /mini|t-shirt/) ? 88 : 108;
    case "outerwear":
      if (has(g, /\blong\b/)) return 115;
      if (has(g, /trench/)) return 108;
      if (has(g, /\bcoat\b/)) return has(g, /puffer/) ? 92 : 98;
      return has(g, /denim/) ? 58 : 66;
    case "top":
      return has(g, /cardigan|sweater/) ? 60 : has(g, /tank|cami/) ? 58 : 65;
    default:
      return 0;
  }
}
const CROSSBODY = /crossbody|messenger|belt bag|fanny|sling/i;
/** Real longest side in centimetres of a pair of shoes, a bag, a ring and so on, as it lies in the
 * photo. `a` is the photo's width / height: it tells a long, laid-out piece from a closed or coiled one. */
function longestOf(g: Garment, a: number): number {
  const is = (re: RegExp) => has(g, re) || re.test(g.type ?? "");
  const slim = Math.max(a, 1 / a);
  switch (g.category) {
    case "jewelry":
      if (is(/earring|\bstuds?\b|\bhoops?\b/)) return a > 1.5 ? 2.5 : 4; // a pair of studs side by side; hoops and drops
      if (is(/necklace|pendant|chain|choker/)) return 24;
      if (is(/watch/)) return slim > 2.5 ? 23 : 8;
      if (is(/bracelet|bangle|cuff/)) return slim > 2.5 ? 18 : 7;
      if (is(/\brings?\b/)) return 2.5;
      return is(/brooch|\bpin\b/) ? 4 : 6;
    case "umbrella":
      // Folded unless its name says otherwise: one lying at an angle has the proportions of an open one.
      if (!g.image || is(/\bopen\b/)) return 98; // the drawing used without a photo is of an open one
      return is(/stick|cane|\blong\b|golf/) || slim > 6 ? 88 : 28;
    case "bag": // with its handles
      if (is(/clutch|evening|wristlet/)) return 24;
      if (is(CROSSBODY)) return 28;
      if (is(/tote|shopper/)) return 44;
      return is(/backpack|rucksack/) ? 45 : 36;
    case "accessory":
      if (is(/glasses/)) return 15;
      if (is(/belt/)) return slim > 6 ? 100 : slim < 1.25 ? 14 : 50; // straight, rolled up, or folded once or in a loop
      if (is(/scarf|shawl/)) return slim > 3 ? 90 : 50;
      if (is(/bandana/)) return 40;
      if (is(/headband|hair|scrunchie/)) return 13;
      if (is(/glove|mitten/)) return 24;
      if (is(/\bhat\b|beanie|\bcap\b|beret/)) return 27;
      return is(/tights|stockings/) ? 90 : 30;
    default:
      return is(/riding|knee|tall/) ? 46 : 29;
  }
}
/** The size of a small piece in a look, where some are drawn larger than life. Jewelry, to be seen, the smallest
 * the most, as it has room in its column: earrings of 4 cm as 25, a necklace of 24 as 36. Bags, so that none looks
 * smaller than the shoes: a crossbody the most, as its strap takes up much of the photo. Accessories under 30 cm:
 * sunglasses of 15 as 23. */
function drawnSize(g: Garment, a: number): number {
  const real = longestOf(g, a);
  if (g.category === "jewelry") return 19 * real ** 0.2;
  if (g.category === "bag") return CROSSBODY.test(`${g.type ?? ""} ${g.subcategory} ${g.name}`) ? 44 : Math.max(32, real * 1.12);
  if (g.category === "accessory" && real < 30) return 30 * (real / 30) ** 0.4;
  return real;
}
/** How much of its square each piece fills where pieces are shown side by side. Clothes fill it; shoes, bags
 * and jewelry are smaller, in the right order but not to scale, or an earring would be a dot. The largest
 * piece shown always fills its square, so jewelry on its own is still easy to see. */
export function tileScales(items: Garment[]): (g: Garment) => number {
  const size = (g: Garment) => (g.category === "shoes" || isExtra(g) ? Math.min(100, longestOf(g, 1.5)) : 100); // 1.5: as most are photographed
  const largest = Math.max(1, ...items.map(size));
  return (g) => Math.min(1, (size(g) / largest) ** 0.3);
}
const LEAD_Z = 30;
const TRIES = 3; // arrangements tried per look; the one that fills the frame best is used
const NUDGES = 200; // small moves tried on each, to close gaps
/** Real width of the body without sleeves, laid flat; null for pieces sized by length alone. */
function bodyOf(g: Garment): number | null {
  if (g.category === "top") return has(g, /tank|cami/) ? 44 : has(g, /cardigan|sweater|hoodie|sweatshirt/) ? 52 : 49;
  if (g.category === "outerwear") return 54;
  if (g.category === "dress" && has(g, /t-shirt/)) return 50; // cut straight, like a long tee
  return null;
}
const MAX_WIDTH = 150; // very wide sleeves or hems
const MARGIN = 0.05; // of the frame, on each side
const COLUMN = 0.24; // of the frame's width, on the right, for accessories when a look has any
const GUTTER = 0.03; // between the clothes and that column
/** Kept out of the clothes, in the column. Tights are laid out with the clothes: they are as long as trousers. */
const inColumn = (g: Garment) => isExtra(g) && !/tights|stockings|pantyhose/.test(`${g.type ?? ""} ${g.subcategory} ${g.name}`.toLowerCase());

/** What a cut-out looks like: width / height, and how much of its width is the body (1: no sleeves). */
interface Shape { aspect: number; body: number }
const PLAIN: Shape = { aspect: 1, body: 1 };

/** The body's share of the width, read from the cut-out: the widest unbroken stretch in the rows
 * below the armpits, where sleeves are apart from the body. */
function measureBody(img: HTMLImageElement): number {
  const W = 96, H = Math.max(24, Math.round((W * img.naturalHeight) / img.naturalWidth));
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return 1;
  ctx.drawImage(img, 0, 0, W, H);
  const px = ctx.getImageData(0, 0, W, H).data;
  const solid = (x: number, y: number) => px[(y * W + x) * 4 + 3] > 100;
  let left = W, right = -1, top = H, low = -1;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (solid(x, y)) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); low = Math.max(low, y); }
  if (right < left) return 1;
  const runs: number[] = [];
  for (let y = Math.round(top + (low - top) * 0.6); y <= top + (low - top) * 0.92; y++) {
    let run = 0, longest = 0;
    for (let x = left; x <= right; x++) { run = solid(x, y) ? run + 1 : 0; longest = Math.max(longest, run); }
    runs.push(longest);
  }
  runs.sort((a, b) => a - b);
  const share = runs[Math.floor(runs.length * 0.4)] / W;
  return share > 0.2 ? share : 1; // less than that isn't a body
}

// Learned once per image and shared.
const shapes = new Map<string, Shape>();
const waiting = new Map<string, Promise<void>>();
function loadShape(src: string): Promise<void> {
  if (shapes.has(src)) return Promise.resolve();
  if (!waiting.has(src))
    waiting.set(src, new Promise((done) => {
      const img = new Image();
      img.onload = () => {
        let body = 1;
        try {
          body = measureBody(img);
        } catch {
          /* pixels can't be read: size it by length alone */
        }
        shapes.set(src, { aspect: img.naturalWidth / img.naturalHeight || 1, body });
        done();
      };
      img.onerror = () => { shapes.set(src, PLAIN); done(); };
      img.src = src;
    }));
  return waiting.get(src)!;
}

const NONE: string[] = [];

/** True once the element is on or close to the screen: a long lookbook lays out only what is seen. */
function useNear() {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const seen = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        setNear(true);
        seen.disconnect();
      }
    }, { rootMargin: "800px" });
    seen.observe(ref.current);
    return () => seen.disconnect();
  }, []);
  return [ref, near] as const;
}

function useShapes(srcs: string[]): boolean {
  const key = srcs.join("|");
  const ready = srcs.every((s) => shapes.has(s));
  const [, bump] = useState(0);
  useEffect(() => {
    if (ready) return;
    let live = true;
    Promise.all(srcs.map(loadShape)).then(() => live && bump((n) => n + 1));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready]);
  return ready;
}

/** A piece: centre, size before turning, the body's share of the width, tilt in degrees and stacking order. */
interface Box { g: Garment; x: number; y: number; w: number; h: number; body: number; tilt: number; z: number }
interface Rect { x0: number; y0: number; x1: number; y1: number }

const LAYER: Record<string, number> = { base: 0, mid: 1, outer: 2 };
/** Clothes for the upper body, from the innermost to the outermost: tee, cardigan, coat. */
function layersOf(items: Garment[]): Garment[] {
  const depth = (g: Garment) =>
    g.category === "dress" ? -1 : g.category === "outerwear" ? 3 : LAYER[g.layer] ?? (/cardigan|sweater|hoodie/i.test(g.subcategory) ? 1 : 0);
  return items.filter((g) => ["dress", "top", "outerwear"].includes(g.category)).sort((a, b) => depth(a) - depth(b));
}

/** Repeatable numbers from 0 to 1 for one look. */
function dice(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507) + 0x9e3779b9;
    return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
  };
}

/** The space a tilted piece takes up. */
function rect(b: Box): Rect {
  const r = (Math.abs(b.tilt) * Math.PI) / 180;
  const w = (b.w * Math.cos(r) + b.h * Math.sin(r)) / 2, h = (b.w * Math.sin(r) + b.h * Math.cos(r)) / 2;
  return { x0: b.x - w, x1: b.x + w, y0: b.y - h, y1: b.y + h };
}
/** The body, without the sleeves. Sleeves may cross other pieces. */
const core = (b: Box) => rect({ ...b, w: b.w * Math.min(1, b.body * 1.1) });
/** Where the sleeves are: the upper part, over the full width. */
function sleeves(b: Box): Rect {
  const r = (b.tilt * Math.PI) / 180, up = b.h * 0.2;
  return rect({ ...b, x: b.x + up * Math.sin(r), y: b.y - up * Math.cos(r), h: b.h * 0.6 });
}
function bounds(boxes: Box[]): Rect {
  const rs = boxes.map(rect);
  return {
    x0: Math.min(...rs.map((r) => r.x0)), x1: Math.max(...rs.map((r) => r.x1)),
    y0: Math.min(...rs.map((r) => r.y0)), y1: Math.max(...rs.map((r) => r.y1)),
  };
}
/** Side of the square frame a group needs when it may use `wide` of the frame's width and all of its height. */
const sideOf = (r: Rect, wide = 1) => Math.max((r.x1 - r.x0) / wide, r.y1 - r.y0);
const shared = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

/** Put a small piece where there is room: little overlap, without making the group bigger, near (x, y). */
function settle(b: Box, x: number, y: number, placed: Box[]): Box {
  const all = bounds(placed), rects = placed.map(rect), size = sideOf(all);
  let best = b, least = Infinity;
  for (let i = 0; i <= 8; i++)
    for (let j = 0; j <= 8; j++) {
      const c = { ...b, x: all.x0 + ((all.x1 - all.x0) * i) / 8, y: all.y0 + ((all.y1 - all.y0) * 1.15 * j) / 8 };
      const r = rect(c);
      const covered = rects.reduce((n, o) => n + shared(r, o), 0) / (b.w * b.h);
      const cost = covered * 3 + (sideOf(bounds([...placed, c])) / size - 1) * 6 + Math.hypot(c.x - x, c.y - y) / size;
      if (cost < least) { least = cost; best = c; }
    }
  return best;
}

/** How well the pieces fill their part of the frame: lower is better. Counts the frame they need, empty areas inside
 * it, and pieces hidden too much by those in front. */
function looseness(boxes: Box[], wide: number): number {
  const rects = boxes.map(core), arms = boxes.filter((b) => b.body < 1).map(sleeves), all = bounds(boxes), size = sideOf(all, wide);
  const area = boxes.reduce((n, b) => n + b.w * b.h * (1 + b.body) / 2, 0);
  const x0 = (all.x0 + all.x1 - size * wide) / 2, y0 = (all.y0 + all.y1 - size) / 2;
  let gaps = 0;
  const N = 8;
  for (let i = 0; i < N; i++)
    for (let j = 0; j < N; j++) {
      const x = x0 + (size * wide * (i + 0.5)) / N, y = y0 + (size * (j + 0.5)) / N;
      let d = Infinity;
      for (const r of [...rects, ...arms]) d = Math.min(d, Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.y0 - y, 0, y - r.y1)));
      gaps += (d / size) ** 2;
    }
  let hidden = 0;
  boxes.forEach((b, k) => {
    const own = b.w * b.body * b.h;
    const small = b.g.category === "shoes" || isExtra(b.g);
    boxes.forEach((o, j) => {
      if (o.z <= b.z) return;
      // Shoes and accessories stay clear of the clothes; clothes may overlap by about a third.
      const over = o.z >= 40 && b.body < 1 ? Math.max(shared(rects[k], rects[j]), shared(sleeves(b), rects[j]) * 0.6) : shared(rects[k], rects[j]);
      const part = over / (o.z >= 40 ? Math.min(own, o.w * o.h) : own);
      hidden += Math.max(0, part - (o.z >= 40 || small ? 0.1 : 0.34)) * (o.z >= 40 || small ? 3 : 2.5);
    });
  });
  // Read from top to bottom: trousers stay lower than the top, shoes near the ground.
  const lead = boxes.find((b) => b.z === LEAD_Z);
  let order = 0;
  for (const b of boxes) {
    if (lead && b.g.category === "bottom") order += Math.max(0, lead.y + lead.h * 0.15 - b.y) / size;
    if (b.g.category === "shoes") order += Math.max(0, y0 + size * 0.7 - b.y) / size;
  }
  return size / Math.sqrt(area) + (gaps / (N * N)) * 40 + hidden + order * 6;
}

/** Nudge pieces one at a time, keeping every move that fills the frame better. */
function tighten(boxes: Box[], roll: () => number, wide: number): { boxes: Box[]; cost: number } {
  let now = boxes, cost = looseness(now, wide);
  const size = sideOf(bounds(boxes), wide);
  for (let i = 0; i < NUDGES; i++) {
    const k = Math.floor(roll() * now.length), step = size * 0.16 * (1 - i / NUDGES) + 1;
    const next = now.map((b, j) => (j === k ? { ...b, x: b.x + (roll() - 0.5) * 2 * step, y: b.y + (roll() - 0.5) * 2 * step } : b));
    const c = looseness(next, wide);
    if (c < cost) { now = next; cost = c; }
  }
  return { boxes: now, cost };
}

/** Lean each accessory away from the pieces nearest to it, or a look with a few of them all tips over to one
 * side. Turning a piece the other way takes up the same space, so nothing has to move. */
function counterLean(boxes: Box[]): Box[] {
  const free = (b: Box) => isExtra(b.g);
  const done = boxes.filter((b) => !free(b));
  for (const b of boxes.filter(free).sort((a, c) => c.w * c.h - a.w * a.h)) {
    const pull = done.reduce((n, o) => n + Math.sign(o.tilt) / (Math.hypot(o.x - b.x, o.y - b.y) + 1) ** 2, 0);
    done.push({ ...b, tilt: pull > 0 ? -Math.abs(b.tilt) : Math.abs(b.tilt) });
  }
  return done;
}

/** Accessories one above the other in their column, always in the same order, each made to fit its width. */
function stack(items: Garment[], shapeOf: (g: Garment) => Shape, roll: () => number, column: Rect): Box[] {
  const order = ["jewelry", "accessory", "bag", "umbrella"];
  const wide = column.x1 - column.x0, high = column.y1 - column.y0, gap = high * 0.05;
  const boxes = [...items].sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category)).map((g, i): Box => {
    const a = shapeOf(g).aspect, long = drawnSize(g, a);
    const b: Box = { g, x: 0, y: 0, w: a >= 1 ? long : long * a, h: a >= 1 ? long / a : long, body: 1, tilt: 4 + roll() * 6, z: 60 + i };
    const r = rect(b), fit = Math.min(1, wide / (r.x1 - r.x0));
    return { ...b, w: b.w * fit, h: b.h * fit };
  });
  const tall = (b: Box) => rect(b).y1 - rect(b).y0;
  const fit = Math.min(1, (high - gap * (boxes.length - 1)) / boxes.reduce((n, b) => n + tall(b), 0));
  const all = boxes.map((b) => ({ ...b, w: b.w * fit, h: b.h * fit }));
  let y = (column.y0 + column.y1 - all.reduce((n, b) => n + tall(b) + gap, -gap)) / 2;
  return all.map((b) => {
    const h = tall(b), at = { ...b, x: (column.x0 + column.x1) / 2, y: y + h / 2 };
    y += h + gap;
    return at;
  });
}

interface Layout { boxes: Box[]; frame: Rect }
const composed = new Map<string, Layout>(); // the same look is drawn on several pages

function compose(items: Garment[], shapeOf: (g: Garment) => Shape): Layout {
  const ids = items.map((g) => g.id).sort().join("|");
  const key = items.map((g) => [g.id, g.category, g.layer, g.subcategory, g.name, shapeOf(g).aspect.toFixed(2), shapeOf(g).body.toFixed(2)].join(":")).join("|");
  const known = composed.get(key);
  if (known) return { ...known, boxes: known.boxes.map((b) => ({ ...b, g: items.find((g) => g.id === b.g.id) ?? b.g })) }; // with its current picture
  const roll = dice(ids);
  roll();
  const extras = items.filter(inColumn), main = items.filter((g) => !inColumn(g));
  const wide = !extras.length ? 1 : main.length ? 1 - COLUMN - GUTTER : 0; // of the frame, for the clothes and shoes
  let best: Box[] = [], least = Infinity;
  for (let i = 0; main.length && i < TRIES; i++) {
    const t = tighten(arrange(main, shapeOf, roll), roll, wide);
    if (t.cost < least) { least = t.cost; best = t.boxes; }
  }
  // The clothes in the middle of their part, the column to the right of it.
  const all = main.length ? bounds(best) : { x0: 0, x1: 0, y0: 0, y1: 100 };
  const size = main.length ? sideOf(all, wide) : 100;
  const x0 = (all.x0 + all.x1 - size * wide) / 2, y0 = (all.y0 + all.y1 - size) / 2;
  const frame = { x0, x1: x0 + size, y0, y1: y0 + size };
  const column = main.length ? { ...frame, x0: frame.x1 - size * COLUMN } : frame;
  const layout = { boxes: counterLean([...best, ...stack(extras, shapeOf, roll, column)]), frame };
  composed.set(key, layout);
  return layout;
}

function arrange(items: Garment[], shapeOf: (g: Garment) => Shape, roll: () => number): Box[] {
  const side = roll() < 0.5 ? 1 : -1; // the bottom goes right (1) or left (-1)
  const tucked = roll() < 0.5;
  const tilt = (from: number, to: number) => from + roll() * (to - from);

  const box = (g: Garment, z: number, angle: number): Box => {
    const { aspect: a, body } = shapeOf(g), long = drawnSize(g, a), wide = bodyOf(g);
    let h = lengthOf(g) || (a >= 1 ? long / a : long);
    // Mostly by the body's width: a hood or a photo from an angle throws the length off.
    if (wide && body < 1) h *= Math.min(1.4, Math.max(0.85, (wide / (h * a * body)) ** 0.7));
    if (h * a > MAX_WIDTH) h = MAX_WIDTH / a;
    return { g, x: 0, y: 0, w: h * a, h, body: wide ? body : 1, tilt: angle, z };
  };
  const [inner, ...over] = layersOf(items);
  const bottom = items.find((g) => g.category === "bottom");
  const out: Box[] = [];

  // The innermost piece is the lead: in front and never covered.
  const lead = inner && box(inner, LEAD_Z, side * tilt(3, 9));
  if (lead) {
    out.push(lead);
  }

  // Layers sit behind it on the other side from the bottom, each leaning its own way.
  let prev = lead;
  over.forEach((g, i) => {
    const b = box(g, 20 - i * 5, -side * (i ? tilt(-4, 5) : tilt(5, 12)));
    if (!prev || !lead) return;
    if (i === 0) {
      b.x = prev.x - side * (prev.w * 0.22 + b.w * tilt(0.2, 0.3));
      b.y = lead.g.category === "dress" ? lead.y - lead.h / 2 + b.h * 0.52 : prev.y - prev.h * tilt(0.3, 0.42);
    } else if (bottom) { // a coat under two layers rises behind both
      b.x = lead.x + side * lead.w * 0.12;
      b.y = lead.y - lead.h * 0.42 - b.h * 0.1;
    } else {
      b.x = lead.x + side * (lead.w * 0.3 + b.w * 0.3);
      b.y = lead.y - lead.h * 0.12;
    }
    out.push(b);
    prev = b;
  });

  if (bottom) {
    const b = box(bottom, 10, -side * tilt(3, 10));
    if (lead && tucked) { // worn: the waist slips under the hem
      b.x = lead.x + side * (lead.w * tilt(0.12, 0.3) + b.w * 0.12);
      b.y = lead.y + lead.h / 2 + b.h * tilt(0.22, 0.32);
    } else if (lead) { // beside it, a little lower
      b.x = lead.x + side * (lead.w * tilt(0.24, 0.34) + b.w * 0.42);
      b.y = lead.y + (b.h - lead.h) / 2 + lead.h * tilt(0.12, 0.3);
    }
    out.push(b);
  }

  // Shoes and tights take the room that is left, on the side away from the bottom.
  const small = items.filter((g) => g.category === "shoes" || isExtra(g) || (g.category === "bottom" && g !== bottom))
    .sort((a, b) => Number(b.category === "shoes") - Number(a.category === "shoes"));
  small.forEach((g, i) => {
    const b = box(g, 40 + i, side * (g.category === "shoes" ? tilt(-16, -6) : tilt(6, 16))); // counterLean picks the accessories' side
    if (isExtra(g) && b.h > 60) b.tilt *= 0.5; // long pieces, such as tights, look like they fall over sooner
    if (!out.length) return void out.push(b);
    const all = bounds(out);
    const shoes = g.category === "shoes";
    const away = side > 0 ? all.x0 + (all.x1 - all.x0) * 0.25 : all.x1 - (all.x1 - all.x0) * 0.25;
    const near = side > 0 ? all.x1 - b.w / 2 : all.x0 + b.w / 2;
    out.push(settle(b, shoes ? away : near, shoes ? all.y1 - b.h / 2 : all.y0 + b.h / 2, out));
  });
  return out;
}

/** Where each piece of a look goes, as shares of a square frame, from back to front. Not only for the
 * screen: the magazine draws its looks from this. */
export interface Placed { g: Garment; left: number; top: number; width: number; height: number; tilt: number; z: number }
function place(items: Garment[]): Placed[] {
  const { boxes, frame } = compose(items, (g) => shapes.get(garmentImage(g, true) ?? "") ?? PLAIN);
  const scale = (1 - 2 * MARGIN) / Math.max(sideOf(frame), 1);
  const midX = (frame.x0 + frame.x1) / 2, midY = (frame.y0 + frame.y1) / 2;
  return boxes.map((b) => ({
    g: b.g, tilt: b.tilt, z: b.z, width: b.w * scale, height: b.h * scale,
    left: 0.5 + (b.x - b.w / 2 - midX) * scale, top: 0.5 + (b.y - b.h / 2 - midY) * scale,
  }));
}
const drawn = (garments: Garment[]) => garments.slice(0, 10);
// Measured on the small pictures, which load fast; both sizes have the same proportions.
const measured = (items: Garment[]) => items.map((g) => garmentImage(g, true)).filter((s): s is string => !!s);

export async function placeLook(garments: Garment[]): Promise<Placed[]> {
  const items = drawn(garments);
  await Promise.all(measured(items).map(loadShape));
  return place(items).sort((a, b) => a.z - b.z);
}

export function FlatLay({ garments, small = false, label }: { garments: Garment[]; small?: boolean; label: string }) {
  const items = drawn(garments);
  const srcs = measured(items);
  const [frame, near] = useNear();
  const ready = useShapes(near ? srcs : NONE) && near;
  const placed = ready ? place(items) : [];

  return (
    <div ref={frame} className="flatlay" role="img" aria-label={label}>
      {placed.map((b) => {
        const style: CSSProperties = {
          left: `${b.left * 100}%`,
          top: `${b.top * 100}%`,
          width: `${b.width * 100}%`,
          transform: `rotate(${b.tilt.toFixed(1)}deg)`,
          zIndex: b.z,
        };
        return (
          <div key={b.g.id} className="flatlay-piece" style={style}>
            <GarmentArt g={b.g} small={small} />
          </div>
        );
      })}
    </div>
  );
}

export function Swatches({ colors, size = 18 }: { colors: string[]; size?: number }) {
  return (
    <span className="swatches" aria-hidden="true">
      {colors.map((c, i) => (
        <span key={i} className="swatch" style={{ background: c, width: size, height: size }} />
      ))}
    </span>
  );
}

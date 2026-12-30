import { placeLook, silhouette } from "../components/FlatLay";
import { garmentImage } from "../data/WardrobeProvider";
import type { Garment } from "../data/types";

// Pictures for the magazine, drawn once each as a JPEG on the colour of the page they are on. Browsers
// put JPEGs in a PDF as they are, but store transparent pictures and CSS shadows uncompressed: a PDF
// made straight from the cut-outs is about ten times as large.

const QUALITY = 0.88;
const SHARP = 480; // px: from here on, the full-size cut-outs are used

const loading = new Map<string, Promise<HTMLImageElement | null>>();
function load(src: string): Promise<HTMLImageElement | null> {
  if (!loading.has(src)) loading.set(src, new Promise((done) => {
    const img = new Image();
    img.onload = () => done(img);
    img.onerror = () => { loading.delete(src); done(null); };
    img.src = src;
  }));
  return loading.get(src)!;
}

/** Draws a piece inside the box around (0, 0), keeping its proportions; a silhouette without a photo. */
async function painter(g: Garment, sharp: boolean) {
  const src = garmentImage(g, !sharp);
  const img = src ? await load(src) : null;
  return (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    if (img) {
      const s = Math.min(w / img.naturalWidth, h / img.naturalHeight);
      ctx.drawImage(img, (-img.naturalWidth * s) / 2, (-img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s);
      return;
    }
    const { path, color } = silhouette(g), s = Math.min(w, h) / 100;
    ctx.scale(s, s);
    ctx.translate(-50, -50);
    ctx.fillStyle = color;
    ctx.fill(new Path2D(path));
  };
}

async function picture(px: number, background: string, paint: (ctx: CanvasRenderingContext2D) => void): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = px;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, px, px);
  ctx.imageSmoothingQuality = "high";
  paint(ctx);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", QUALITY));
  if (!blob) throw new Error("no picture");
  return URL.createObjectURL(blob);
}

const made = new Map<string, Promise<string>>(); // kept, so changing an option draws only what is new
function once(key: string, make: () => Promise<string>): Promise<string> {
  if (!made.has(key)) made.set(key, make().catch((e) => { made.delete(key); throw e; }));
  return made.get(key)!;
}
const keyOf = (g: Garment) => `${g.id} ${g.image ?? silhouette(g).color} ${g.name} ${g.subcategory} ${g.layer}`;

/** A look as on its card, with soft shadows. */
export function drawLook(garments: Garment[], px: number, background: string): Promise<string> {
  return once(["look", px, background, ...garments.map(keyOf)].join("|"), async () => {
    const placed = await placeLook(garments);
    const paints = await Promise.all(placed.map((p) => painter(p.g, px > SHARP * 1.5)));
    return picture(px, background, (ctx) => placed.forEach((p, i) => {
      ctx.save();
      ctx.shadowColor = "rgba(30, 25, 20, 0.28)";
      ctx.shadowBlur = px * 0.035;
      ctx.shadowOffsetY = px * 0.012;
      ctx.translate((p.left + p.width / 2) * px, (p.top + p.height / 2) * px);
      ctx.rotate((p.tilt * Math.PI) / 180);
      paints[i](ctx, p.width * px, p.height * px);
      ctx.restore();
    }));
  });
}

/** scale: how much of the square it fills, from tileScales. */
export function drawPiece(g: Garment, px: number, background: string, scale = 1): Promise<string> {
  return once(["piece", px, scale.toFixed(2), background, keyOf(g)].join("|"), async () => {
    const paint = await painter(g, px > SHARP);
    return picture(px, background, (ctx) => {
      ctx.translate(px / 2, px / 2);
      paint(ctx, px * scale, px * scale);
    });
  });
}

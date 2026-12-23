# Design

A quiet fashion magazine about clothes you already own.

**Zero decisions required, unlimited decisions allowed.** Every page opens with a good answer, and every answer can be changed.

## Principles

- Clothes bring the colour; the interface stays neutral.
- Say why when nothing fits.
- Ask before anything that costs money or can't be undone.
- Plain words, never a prompt to write.

## Pictures

Cut-outs on warm white with soft shadows, at real-life proportions. Tops are sized by the body, not the sleeves.
Arrangements vary from look to look but stay the same for each look. A piece without a photo is a simple silhouette.

## Type and colour

Cormorant Garamond for headings, Inter for everything else. Colours are variables at the top of `web/src/index.css`.

| | Light | Dark |
|---|---|---|
| Background | `#f7f4ee` | `#1d1b18` |
| Surface | `#fffdf9` | `#262420` |
| Text | `#302d28` | `#eee9e0` |
| Accent | `#5b6650` | `#9aa88a` |

## Layout

Phone first: bottom tabs, one column, 44 px touch targets. On a desktop: top navigation, one column per day, filters at the side.

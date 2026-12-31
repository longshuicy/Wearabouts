# Design

A quiet fashion magazine about clothes you already own.

**Zero decisions required, unlimited decisions allowed.** Every page opens with a good answer, and every answer can be changed.

## Principles

- Clothes bring the colour; the interface stays neutral.
- Say why when nothing fits.
- Ask before anything that costs money or can't be undone.
- Plain words, never a prompt to write.
- Common actions (swap, lock, remove) and kinds of clothes are icons. Each has a tooltip (`data-tip`) and a name for screen readers; a chosen kind of clothes also shows its name.

## Pictures

Cut-outs on warm white with soft shadows, at real-life proportions, except that in looks bags and small accessories are drawn a little larger, and jewelry much larger, to be seen. Tops are sized by the body, not the sleeves. Clothes, shoes and tights fill the main part of a look; its other accessories, jewelry and bags stand in a narrow column on the right. In the Wardrobe grid, shoes, bags and jewelry are smaller than clothes, but not to scale, so an earring can still be seen.
Arrangements vary from look to look but stay the same for each look. A piece without a photo is a simple silhouette.

## Type and colour

Cormorant Garamond for headings, Inter for everything else. Colours are variables at the top of `web/src/index.css`.

| | Light | Dark |
|---|---|---|
| Background | `#f7f4ee` | `#1d1b18` |
| Surface | `#fffdf9` | `#262420` |
| Text | `#302d28` | `#eee9e0` |
| Accent | `#5b6650` | `#9aa88a` |

## Pages

- **Week, Day, Lookbook**: what to wear, and every look to choose from.
- **Wardrobe**, in four tabs. Collection opens with every piece as a small picture, sized to fit the screen, with search, sort and category filters; "Large" shows names. "Select" picks several pieces and opens Build a look with them. Analysis answers one question at a time: your style, inspiration, how you use it, what's missing. Laundry opens with the hamper, a basket filled with the pieces that need a wash, and its loads; below, in short, how long your clothes last in each kind of weather, with rules you can change. New looks is where looks are built.
- **Magazine**, opened from the Wardrobe page: the wardrobe on paper, shown as spreads. The cover is one look, picked at random from those that suit today's weather, large on soft green. Each section opens with a full page; favorite looks get a page each. Always light, whatever the theme.
- **Settings**, in three tabs: AI models, Your style, Photos. Written rules stay folded until opened.

A running or paused build shows on every Wardrobe tab. Otherwise the panel is only on the New looks tab, and a failed build leaves a dot there.

On a wide screen the Week page fills the window without scrolling; a long description scrolls inside its card.

The top bar stays slim. Page headers have room around them, but the title, its summary and its buttons still share one line on a desktop.

## Layout

Phone first: bottom tabs, one column, 44 px touch targets. On a desktop: top navigation, one column per day, filters at the side.

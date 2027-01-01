# Architecture

```text
web/ (React, Vite)     pages, weekly planner, weather
      │  /api  /media
backend/ (FastAPI)     SQLite, job worker, encrypted keys
      │
pipeline/              image processing, AI calls, look rules
      │
AI providers           chosen per task in Settings
```

| Folder | Holds |
|---|---|
| `backend/` | API routes (`api/`), tables, migrations, jobs, storage |
| `pipeline/` | Code the jobs call; knows nothing about the database |
| `prompts/` | Instructions for each AI step |
| `config/` | Occasions, facets, wear rules, default routine and location |
| `web/src/` | The website |
| `data/` | Your wardrobe (not in git) |

The API is documented at `/api/docs` while the backend runs.

## From photo to piece

1. **Process**: fix orientation and white balance, remove the background (rembg, local), crop, clean up. Saved as 1200 px and 480 px WebP.
2. **Label**: turn the piece upright, then a vision model fills in the labels. Corrections are stored separately and always win.
3. **Enhance** (optional): an image model tidies the cut-out. Colours are pulled back to the original, and both versions are kept.

Jobs are stored in the database, so they survive a restart. AI answers are cached in `data/cache/`.

## Looks

Looks are built only when you ask, or after an upload if one-stop upload is on.

| Action | Builds around | Old looks |
|---|---|---|
| Build new looks | New and corrected pieces | Kept if still valid |
| Build from everything | Every piece | Kept if still valid |
| Start over | Every piece | Replaced, except favourites, planned days and looks made by hand. Unchanged if the build fails |

A build can be paused or stopped. Looks change only when it finishes, and finished AI answers are reused.

The model proposes; code decides:

- `validate_outfits.py`: complete, no duplicates, known tags, sensible layers.
- `warmth.py`: a look's temperature range reaches as high as its pieces allow (a tee with shorts: warm and hot; with tights: mild at most).
- `types.py`: the specific type of a piece (jeans, midi skirt, tote), from its name and type label and the word lists in `config/types.yaml`. No AI, so editing that file regroups the wardrobe at once. A type the user picked always wins.
- Categories: top, bottom, dress, outerwear and shoes make a look; accessory, jewelry, bag and umbrella (`EXTRAS` in `common.py`) only finish one. Looks are never built around those, and two looks that differ only in them count as duplicates. Umbrellas aren't sent to the looks model.
- `length` (cropped, regular, long) is a label for tops, used by the leggings rule. It is left out of what counts as a changed piece, so filling it in never asks for a rebuild.
- `pairing.py`: leggings only for workouts, sporty bottoms only with sporty shoes, no cropped top with leggings, no sneakers, hiking boots or puffer vest with a dress, no cardigan over wide sleeves, one sweater or hoodie at a time, nothing but a cardigan or outerwear with a dress. Tights are an accessory, so they may go under a dress or skirt; athletic tights are leggings. Looks made before a rule are hidden, and dropped by the next build.

The rules depend on the labels, so a label that contradicts a piece's name (a "sweater" in the base layer) is flagged for you to change or keep. A label you set yourself is never questioned.

Each batch of a build is one AI request that features up to 8 pieces, and the analysis comes after the last batch. While it runs, pieces can't be edited or deleted (the API answers 409); pausing or stopping unlocks them. Week and Lookbook stay usable.

Correcting a piece re-checks its looks. Deleting one swaps in a recorded substitute, or removes the look.

Any look can be deleted from its page. For an AI look, a running build has to finish, or be paused or stopped, first. The AI isn't told what you deleted, so a later build may suggest something similar.

### Looks made by hand

You can build a look yourself, or swap, add and remove pieces in one (`LookEditor.tsx`). It is saved with `handmade: true`. Changing an AI look saves your own version and leaves the original, unless you tick "Replace the original look" (then your version takes over its days and favourite mark; not possible during a build); from a day's page, your version goes on that day.

- The rules above only warn (`pipeline/handmade.py`, `POST /api/outfits/check`). The editor also warns when another look has the same clothes and shoes; accessories, jewelry, bags and umbrellas don't count, as when the AI builds looks. The picker lists good matches first, then everything else with what is odd about it, and has the same search as the Wardrobe.
- Builds, Start over and label corrections never change, hide or drop these looks, and you can save or delete them while a build runs. If you delete a piece, the look stays without it, unless it was the only piece.
- Temperature, style and other tags are worked out from the pieces' labels each time. You set the name, occasions and note.
- The week can suggest a handmade look like any other, but not while something is missing (such as shoes) or without an occasion.

### Analysis

The analysis combines statistics with text from the model. Each purchase idea is tested by building looks with it, and dropped if it adds fewer than three. The model also writes a style profile (color, shape, fabric, dressiness and layering notes, plus combinations of pieces that work) and inspiration: styles to try with pieces you own, brands with a price level, and picture searches. Brands come from what the model knows and are not checked. Garment ids that don't exist are removed. If the model fails, the previous notes are kept.

On the Wardrobe page, counts such as colors, styles and dressiness are worked out in the browser from the current labels, so they are right even when the notes are older. So are the lists of most and rarely used pieces and the gaps (`web/src/lib/usage.ts`, also used by the magazine): a new look counts at once, without AI. A piece is rarely used when it is in one look at most; an occasion, temperature or weather is a gap with fewer than three looks or 5% of them. The AI's note is shown when it has one for a listed piece or gap, without the sentences about the number of outfits if that number has changed. The style profile, inspiration and "Worth adding" change only when the analysis is updated.

## Magazine

`/magazine` (`web/src/pages/Magazine.tsx`, `web/src/magazine/`) lays the wardrobe out in pages the size of the paper, and the browser's print dialog saves them as a PDF. It needs no AI and nothing from the backend beyond the usual data.

- `sections.tsx` says what goes in. A section without data is left out. All text comes from the pieces, looks and analysis; the analysis carries its date, and says so when it is out of date.
- The cover is a random look that suits today's weather, whatever the occasion (`randomLook` in `planner.ts`). When none does, it is the nearest there is. It changes each time the page is opened.
- `usePages.ts` measures the rows off screen and splits them over as few pages as they need, all about equally full, so nothing is cut in two and the contents page knows the page numbers.
- `draw.ts` draws each look and piece as a JPEG on the page's own colour. Browsers store transparent pictures and CSS shadows uncompressed, which made the PDF several times larger.
- The weekly plan, location and forecast are left out on purpose, because a PDF is easily passed on. The cover look is chosen by the forecast, but doesn't state it.

## Weekly plan

Built in the browser (`planner.ts`) for this week and the next, Monday first, weekdays only unless the weekend is included. Days that have passed keep the look they had (remembered per browser).

- Each day needs a look for its occasion and its "feels like" temperature between 8:00 and 20:00.
- It only uses clean clothes, and repeats a piece at most `weekly_limit` times a week; see below.
- Locked and picked days are fixed; the rest are planned around them.
- A skipped day gets no look and uses up no piece, and nothing goes in the hamper. A look locked or picked there comes back when the day is planned again; choosing a look or an occasion for it also plans it again.
- Clicking a day opens one editor (`DaySheet.tsx`): skip it, or change its occasion for that date or for that weekday every week.
- "Special date" is a calendar (`SpecialDates.tsx`) to mark any day to come. Marked days are highlighted on the Week page and listed in the routine editor. They keep their occasion when the routine changes, until they are removed. A look chosen for the day before it was special is set aside (`setAside`) and comes back then.
- If nothing fits, the temperature or occasion is relaxed and the day says so. Otherwise it stays open, with the reason.

### What a piece can be planned for

Two rules, explained in [laundry.md](laundry.md). Each piece belongs to a wear group (tops, jeans, shoes, ...) in `config/wear_rules.yaml`.

- **Laundry:** it has wears left before its next wash (`wears_before_wash`).
- **Variety:** it is planned at most `weekly_limit` times from Monday to Sunday.

| | Follows both |
|---|---|
| Weekly plan, Swap, Shuffle, "Something else" | Always |
| "Wear today", "Add to a day", changing a look by hand for a planned day | Asks first if a piece needs a wash or would repeat too often; the week then shows a warning |

`laundry_weekdays` doesn't affect the plan. The analysis gives it to the model, with both numbers, as a weekly check of whether there are enough clean clothes.

### Laundry

The hamper (`Hamper.tsx`, `hamper()` in `web/src/lib/laundry.ts`) shows what needs washing now. The planned look counts as worn from the day after. A piece goes in once it has been worn `wears_before_wash` times since its last wash; before that it is listed as still good to wear.

- What was worn comes from locked and picked days, then from the looks this browser noted (`wearabouts:worn`, 60 days). Days when the app wasn't opened in this browser can be missing.
- Any piece of clothing can be put in by hand: drag a worn one to the basket, or "Add clothes" (`ToHamper.tsx`). After a confirmation that lists the days it changes, locks and picks of looks with it are dropped from that day on (`toHamper` in the store) and it counts as dirty until it is washed (`wash.added`). Today's look can be kept, for a piece that is being worn.
- A piece can be dragged back out. One that was worn out gets one wear back; one that is washed after every wear goes back to the closet. Unlocked days stay unlocked, but Undo brings them back.
- Dragging (`useDrag.ts`) works with the mouse, and with a finger after a short hold.
- Washes, "Didn't wear it" and "Sort by colour" are saved with the plan (`wash`), so every device sees them.
- Sorted by colour, a pile is ready at half a load, since each one fills slowly.

Below it, "How long your clothes last" uses `wears_before_wash` to estimate, for each kind of weather, how many days in a row the current looks last and how often to wash: when a load is full, at most every 14 days, and with a third of the stretch left. The user can change the wears per wash, load, longest wait and how much to keep clean on the tab; the numbers follow at once. Changes are saved with the plan (`laundry`), and the hamper and the next analysis use the changed wears too. None of this needs AI. Jeans use the `jeans` group when the AI labelled them `bottoms`.

### Saving and weather

The plan is saved to the backend with a revision number, so devices don't overwrite each other.
Weather comes from Open-Meteo, for your location, a city you pick, or the default in `config/preferences.yaml`.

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
| `config/` | Occasions, facets, wear limits, default routine and location |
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
| Start over | Every piece | Replaced, except favourites and planned days. Unchanged if the build fails |

A build can be paused or stopped. Looks change only when it finishes, and finished AI answers are reused.

The model proposes; code decides:

- `validate_outfits.py`: complete, no duplicates, known tags, sensible layers.
- `pairing.py`: leggings only for workouts, gym bottoms only with sporty shoes, no puffer vest with a dress, no cardigan over wide sleeves.

Correcting a piece re-checks its looks. Deleting one swaps in a recorded substitute, or removes the look.

The analysis combines statistics with text from the model. Each purchase idea is tested by building looks with it, and dropped if it adds fewer than three.

## Weekly plan

Built in the browser (`planner.ts`) for this week and the next, Monday first, weekdays only unless the weekend is included. Days that have passed keep the look they had (remembered per browser).

- Each day needs a look for its occasion and its "feels like" temperature between 8:00 and 20:00.
- A piece appears at most `weekly_limit` times a week (`config/wear_rules.yaml`).
- Locked and picked days are fixed; the rest are planned around them.
- If nothing fits, the temperature or occasion is relaxed and the day says so. Otherwise it stays open, with the reason.

The plan is saved to the backend with a revision number, so devices don't overwrite each other.
Weather comes from Open-Meteo, for your location, a city you pick, or the default in `config/preferences.yaml`.

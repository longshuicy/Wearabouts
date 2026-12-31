# Skipped days and special dates

Some days don't follow the weekly routine. On a day at home no outfit is needed; on another there is a dinner or a trip. This page sums up how the weekly plan handles both.

## Goals

- Skip a day or change it in a couple of clicks, without crowding the day cards.
- Mark days well ahead, not only in the week on show.
- Changing the routine never changes a special day.
- Undoing gives back what was there before.

## Using it

| Where | What it does |
|---|---|
| Click a day in the routine strip, or the occasion on its card | Skip it, or change the occasion for just this day or for that weekday every week |
| "Special date" | A month calendar: pick any day to come, then an occasion or Skip. It stays open to mark several |
| "Edit" / "Edit routine" | The usual occasion of each weekday, with its exceptions below ("Except 1 Jan: Date night"). Tap one to remove it |

Special days are green on the Week page and in the calendar. Skipped days are outlined there and say "No outfit needed". A special day has to be removed before it can get another occasion from its day editor; the calendar can change it directly.

## Rules

- **Which occasion counts:** the special date, then the routine.
- **Skipped day:** gets no look, uses up no piece, and adds nothing to the hamper. Shuffle leaves it alone.
- **Special day:** the look is picked again to suit the occasion, and the other unlocked days adjust around it.
- **Choosing a look or an occasion** for a skipped day plans it again.
- **Past days** can't be skipped or marked.

| Action | A look locked or picked on that day |
|---|---|
| Skip, then plan again | Comes back |
| Mark as special, then remove | Comes back |
| Lock a look on a special day | Stays until the occasion changes or the date is removed |
| Change the weekday in the routine editor | Stays |
| Change "every Friday" from that day's editor | Taken off |

## How it is stored

Three fields in the planner state, saved with the plan so every device sees them. There is no database migration; older states get empty defaults.

| Field | Holds |
|---|---|
| `skipped` | Dates that need no outfit |
| `special` | Date → occasion |
| `setAside` | Date → the look chosen before the day was special, and whether it was locked |

The reducer in `store.tsx` keeps them consistent, and `planner.ts` reads them. The editors are `DaySheet.tsx`, `SpecialDates.tsx` and the routine sheet in `Week.tsx`. On the backend, "Start over" keeps looks that are set aside (`kept_by_user` in `looks.py`).

## Limits

- Skip works on one date at a time, not on a weekday every week.
- Giving a Saturday or Sunday an occasion turns on "Include weekend" for every week.
- Special dates don't repeat each year and have no name of their own.
- The website has no automated tests, so these flows were checked by hand in the browser.

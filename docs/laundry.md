# Laundry and the weekly plan

Decided on 1 January 2027: the plan only uses clothes that are clean.

## Why

Two systems didn't know about each other. The plan followed a weekly limit that started again every Monday, as if everything had been washed by then. The hamper counted wears since the last wash. So a sweater worn on Thursday and still in the hamper could be planned again on Monday.

## Decision

Each number has one job.

| Setting | Decides | Example |
|---|---|---|
| `wears_before_wash` (Laundry rules) | Whether a piece **can** be worn | Jeans: 3 wears, then the hamper |
| `weekly_limit` ("How often to repeat") | Variety only | The same jeans at most twice a week |

A piece is **clean**, **worn** (some wears left) or **in the hamper** (none left, or put there by hand). The plan needs at least one wear left. Days planned from today on use wears up too, and next week carries on from this one. How a piece got in the hamper makes no difference.

## What changes the state

| Event | Result |
|---|---|
| A planned day passes | One wear used |
| Skipped day, or "Didn't wear it" | Not counted |
| Dragged to the basket, or "Add clothes" | In the hamper, after a confirmation |
| Dragged out | Has a wear left again |
| "I did laundry" | What is in the hamper is clean |

## When things clash

- **Locked and picked looks stay** when wear makes a piece dirty; the week says what to wash and by when. Choosing a look with a dirty piece asks first.
- **Putting a piece in by hand unlocks** its days, because the confirmation lists them. A look already being worn today can be kept.
- **Nothing clean fits:** the day stays open and names what to wash.
- **A forgotten "I did laundry":** once something has waited the longest wait, the Week page asks. "Not yet" asks again after as long. A wash is never assumed.

## Not chosen

- **Assume a wash every Monday:** works without noting washes, but plans dirty clothes.
- **Block only what was added by hand:** two pieces in the same hamper would behave differently.
- **Plan dirty clothes when nothing else fits:** the plan could no longer be trusted.

## Where it lives

`wearsLeft()` in `web/src/lib/laundry.ts` is the one source of what is clean. `planner.ts` applies both rules, and `usePlan.ts` works out what was worn. Washes are saved with the plan in `wash`.

## Limits

- The plan depends on noting washes, and days that aren't locked can change when you do.
- Looks that were only planned, not locked or picked, are remembered per browser (60 days). Another device may not know they were worn, and can plan differently.
- Planned looks count as worn unless you say otherwise.

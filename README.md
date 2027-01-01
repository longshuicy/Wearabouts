# Wearabouts

Plan outfits from the clothes you already own. Add phone photos of your clothes and get a lookbook, a
weekly plan that follows the weather, and an analysis of your wardrobe.

It runs on your own computer, for one user. Photos are cut out locally; AI steps use your own API keys.

## Features

- **Wardrobe**: one photo per piece. The background is removed and AI fills in the labels; your corrections always win. Search, sort, or see everything at once.
- **Looks**: AI composes outfits, and fixed rules check them (complete, right for the temperature, no odd pairings). Swap, add or remove pieces, or build a look yourself.
- **Week and Day**: a plan for this week and the next from your routine and the forecast. Lock, swap or shuffle, or skip a day that needs no outfit. Mark [special dates](docs/special-dates.md) on a calendar. Only [clean clothes](docs/laundry.md) are planned, and no piece repeats too often.
- **Lookbook**: filter looks by occasion, palette, temperature, style and more, or search for a piece. A piece links to its looks wherever it is listed.
- **Analysis**: your style in detail, styles and brands for inspiration, what you use most and least, gaps, and what would be worth adding.
- **Laundry**: a hamper that fills with what you wore or add yourself, loads (sorted by colour if you like), and how long your clothes last in each kind of weather.
- **Magazine**: save everything as a PDF laid out like a fashion magazine, with a cover, your looks, every piece and the analysis. Open it with "Export as PDF" on the Wardrobe page.
- **Your stylist**: add your own taste and rules in Settings.
- **AI enhancement** (optional, paid): tidies wrinkles and lighting. The original cut-out is kept.

## Quick start

Needs Python 3.12+ and Node 20+.

```bash
make setup
make dev
```

Open http://localhost:5173, add an AI key under Settings (gear icon), then add photos on the Wardrobe page.
The first photo downloads the background-removal model (about 1 GB).

With Docker instead: `make up`, then open http://localhost:8000.

| Command | Does |
|---|---|
| `make dev` | Backend on :8000 and website on :5173, both reloading |
| `make serve` | Builds the website and serves everything on :8000 |
| `make up` / `make down` | Starts / stops Docker Compose |
| `make test` | Runs the backend tests |

## AI providers

Anthropic, OpenAI, Google Gemini, NCSA Lumen, models on your own computer through Ollama, or any other OpenAI-compatible URL. Pick a
model for labelling, for looks and for enhancement (OpenAI or Gemini only). Without a labelling model you can
fill in labels by hand; looks need a model.

To label photos for free on your own computer, install [Ollama](https://ollama.com/download), run
`ollama pull qwen3-vl:8b` (about 6 GB), add "On this computer (Ollama)" in Settings, and choose the model for
Labelling. The menu lists the installed models that can see images.

Keys can also come from `.env` (see [.env.example](.env.example)); they are copied into Settings once, on first start.

## Your data

Everything is stored in `data/`, which git ignores: database, photos, images, caches and the encryption key.
Back up that folder to keep your wardrobe.

- API keys are encrypted, and the browser only sees their last four characters.
- Labelling and enhancement send the cut-out picture to the provider you chose (with Ollama it stays on this computer); looks and analysis send text only.
- The website asks Open-Meteo for the forecast at your location, and loads its fonts from Google Fonts.
- There is no login. The server listens on this computer only, so don't expose it to a network.

`make setup` also turns on a [pre-commit hook](.githooks/pre-commit) that blocks keys, `.env` files, photos and databases.

## More

- [Architecture](docs/architecture.md)
- [Design](docs/design.md)
- [Skipped days and special dates](docs/special-dates.md)
- [Laundry and the weekly plan](docs/laundry.md)

## License

[MIT](LICENSE)

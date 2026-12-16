# Overseer

A Windows app for live dashboards built from websites and free APIs. Pick any value on a website (or drag a box around part of a page) and Overseer keeps reading it live, in a card. Cards auto-fit into dashboards, group inside each other, and can sit on a world map with radio, news and browser cards.

## Install

Download **`Overseer-Setup-0.1.0.exe`** from [Releases](../../releases) and run it. It installs per user (no admin), with Start menu and desktop shortcuts.
It isn't code-signed, so Windows SmartScreen may say "unknown publisher": choose **More info → Run anyway**.

## What it does

- **+ Website**: open a site, click a value or select an area; the site keeps running hidden and is read every second. Optional live picture of the area.
- **+ API**: paste a JSON URL, click the values you want. Keys are stored encrypted (Windows DPAPI).
- **Ready-made cards**: verified free APIs (weather for any place, currency, crypto pairs, GitHub repos…) and pre-scanned popular sites.
- **Auto-fit layout**: cards resize on a grid, group into cards-inside-cards, and show less detail as they get smaller.
- **World map**: pins, offices, sea pins, news reel, radio towers with a player.
- **Optional AI assistant** (your own Claude or OpenAI key) to build cards for you. Everything else runs locally with no AI.
- **Save / share**: save any dashboard as a desktop launcher, export it as a `.rdash` file (keys and logins left out), import someone else's.

## Build from source

```
cd app
npm install
npm start            # run
npm run dist         # → app\dist\Overseer-Setup-<version>.exe
```

More detail on every feature: [`app/README.md`](app/README.md). Design notes: [`prep.md`](prep.md).

## License

MIT, © 2026 Tomoroga Cezar-Severus. See [LICENSE](LICENSE).

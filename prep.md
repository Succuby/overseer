# Live API Dashboard: Windows 11 App (Prep Notes)

_Discussion notes, 2026-11-17. No code yet._

## Goal

A Windows 11 desktop app that:
- Pulls data from websites by capturing their APIs (optionally using [reverse-api-engineer](https://github.com/kalil0321/reverse-api-engineer), "rae" below).
- Shows that data as live, stock-exchange-style graphs in **cards**.
- Arranges the cards into **dashboards** that auto-scale and auto-position for any number of cards without losing visual quality or information.
- Offers an optional **pie chart card** measuring site data, traffic, or totals across all cards.
- Can **save, export and import** dashboard setups so another user can load them.

## Decisions so far

| Question | Answer |
|---|---|
| Data type | Any data (numbers, lists, text/status) |
| Update speed | Real time by default; periodic optional per card |
| Logins | Some sites may need one, so it must be supported |
| What exports include | Setup only (no history, no credentials) |
| LLM dependency | **Must not depend on Claude**; self-sufficient |
| Stack | Whatever works best (see recommendation below) |

## What rae is (and isn't)

- rae is a **code generator**, not a data fetcher. A browser (driven by you or an AI agent) visits a site, the traffic is captured to a HAR file, and an LLM writes a typed API client (Python, JS, TS, Go, and others).
- CLI only: `manual`, `agent` and `engineer` modes, plus `list`, `show`, `run` and `--json` output. Python 3.11+; Node 20.19+ for agent mode. MIT license.
- The LLM backend is configurable: `claude` (default), `opencode`, `codex`, `cursor`, `copilot`, `hermes`, and local models via `ollama_base_url`.
- Config lives in `~/.reverse-api/config.json`. Outputs go to `~/.reverse-api/runs/scripts/{run_id}/`.
- **So rae only covers discovery.** Collecting and displaying the data is the app's own job.

## Architecture

```
1. DISCOVER (once per source)   capture traffic → pick endpoint / generate client
2. COLLECT  (continuous)        replay / subscribe / poll → time-series store
3. DISPLAY  (live)              cards → auto-fit dashboard grid
```

### Self-sufficient discovery: three ways to add a source

1. **Main path: capture and pick (no AI)**
   - Built-in browser; the user browses the site normally.
   - The app records all requests: JSON/XHR, **WebSocket**, **SSE**.
   - It lists the requests that returned data, with previews (e.g. `/api/v2/ticker → 42 fields, updates every 2s`).
   - The user clicks an endpoint, then clicks the fields to use. It's saved as a replayable **request template**.
   - Covers most cases. Fast, free, offline.
2. **Advanced path: rae with a local LLM (optional)**
   - For signed requests, multi-step flows, or tokens hidden in the page.
   - rae runs against **Ollama** (e.g. a Qwen coder model) or a backend that needs no key. Needs a decent GPU; weaker results than cloud models.
   - Users may plug in their own cloud key in settings if they want. Never required.
3. **Last resort: read from the page**
   - A hidden, logged-in browser tab stays open; values are read from the page or its network traffic. Slower, but works on almost any site.

### Collection (real time)

- WebSocket/SSE found during capture → subscribe (true live data).
- Otherwise fast polling, 1–5 s by default, with automatic **backoff** on errors or rate limits.
- Periodic mode per card: 1 min, 1 h, daily, and so on.
- The collector also records **traffic stats** per request (count, bytes, response time, errors) for the pie card.
- Card status indicator: live / delayed / stale / broken / re-login needed.
- When a source breaks, offer regenerate or re-capture (rae `engineer` mode for generated clients).

### Card types (suggested automatically from the data's shape)

| Data shape | Card |
|---|---|
| A number that changes over time | **Stock-style chart**: line, area or candlestick (open/high/low/close per time bucket), volume bar, 1H/1D/1W/All switch, value plus ▲/▼ % change |
| A single current value | **Big-number card**: value, change, sparkline |
| A list of items (posts, listings, orders) | **Live feed or table card**: new rows highlighted, sortable |
| Categories with counts | **Pie or bar card** |
| Text or status | **Status card**: colored badge plus change history |

### Auto-scaling layout ("never lose information")

Cards change what they show at each size instead of just shrinking:

| Card size | Shows |
|---|---|
| Large | Full chart, axes, volume, range switch, tooltip |
| Medium | Chart plus value and change, simplified axes |
| Small | Sparkline plus big number and change arrow |
| Tiny | Number and colored arrow only |

- The auto-fit grid works out columns and rows from the window size and card count. The user can pin, resize or drag cards (react-grid-layout).
- Below a minimum size, the dashboard scrolls or pages instead of shrinking cards further.
- Clicking a card opens it full-screen.
- Canvas rendering keeps text and lines sharp on high-DPI/4K and stays smooth with 50+ cards.

### Pie chart card (optional, 3 modes)

1. **Site data:** splits one source's values.
2. **Traffic:** requests, bandwidth, response time or errors per source.
3. **Global:** all cards combined (e.g. each source's share of total traffic or of total value).

### Logins

- Each source gets its own saved browser profile; the user logs in once inside the app.
- Cookies and tokens are encrypted with Windows DPAPI / Credential Manager.
- When a session expires, the card shows "re-login needed"; one click opens the login page.

### Save, export and import (setup only)

- `.rdash` file (zip) containing the layout, card settings, source templates (request plus field mapping), and any rae-generated code.
- **Never included:** history, cookies, tokens, keys.
- The import screen lists the sources and flags which need a login. Any included code is shown and must be approved before it runs (ideally run in a sandbox).

## Recommended stack

- **Tauri 2 + React + TypeScript** for the app. Small installer, uses the WebView2 built into Windows 11, Mica/Fluent styling.
- A bundled **Python worker** (via `uv`) for Playwright capture, replay/polling and the optional rae. Bundle Node too if rae's agent mode is used.
- **SQLite** for time-series data, with a retention setting per card.
- **TradingView Lightweight Charts** for the stock-style cards; **ECharts** for pies and bars.
- **Ollama** is detected if installed, never required.

## Risks

- Sites change and replays or generated clients break → health checks plus a re-capture/regenerate button.
- Bot detection may block some sites.
- Some sites' terms of service may forbid polling → add a disclaimer.
- Imported code is a security risk → review and sandbox it.
- Local-LLM quality depends on the user's GPU.

## Build order

1. Basic app: grid, card size rules, card types, fake data.
2. Capture and pick: built-in browser, request list, field picker, live replay (first point where the app is useful).
3. Logins and WebSocket/SSE live mode.
4. Save, export and import (`.rdash`).
5. Advanced path: rae with local Ollama, plus the read-from-page fallback.
6. Pie card (all 3 modes).

## Stage 1 prototype: built 2026-11-17 (`app/`)

- **Electron** for the prototype instead of Tauri: hidden BrowserWindows and `<webview>` come built in, and there's no Python or Rust to set up. Revisit for the final build if installer size matters.
- No AI. Each source runs in a hidden window with its own persistent login profile. Picked elements are read every 1 s. Optional hard reload (off by default).
- The click-to-pick panel inside the site generates a CSS selector, shows a live preview, and guesses the card name and type.
- Cards: stock chart (line/candlestick, 1m–All ranges), big number + sparkline, text/status with change history.
- Auto-fit grid with card sizes from 1×1 to 3×2 and detail levels picked from card size (large/medium/small/tiny). Big cards compact before scrolling. Drag to reorder.
- Browser card (YouTube by default) with back/forward/reload/home.
- Verified by `npm run smoke` against a local fake exchange page.

## Next steps when we resume

- Design the **capture-and-pick UX** in detail (the most important screen).
- Write the full spec: data model, `.rdash` format, card size rules, screen-by-screen flow.
- Pick an app name.

## Stage 2: built 2026-11-17

- **YouTube login:** Google sign-in inside the card (the sign-in page sees Firefox; the post-password crash is fixed) plus cookie import from Edge/Chrome.
- **Inventory (▦ Saved APIs):** Saved · Ready-made · APIs · Sites tabs; drag tiles onto the dashboard or into groups.
- **Region / choice templates:** weather, forecast, air quality, sea and nearby quakes for any place (city search); Coinbase / Binance / CoinGecko pairs, exchange-rate currencies, GitHub repo, npm package. One card per choice.
- **Layout:** corner drag-resize (snaps to cells, up to 6 × 6), group cards (cards inside cards), auto-fit with compacting.
- **Multi-dashboard:** 💾 Save ▾ → launcher shortcut (opens that dashboard in its own window, as saved), export `.rdash` (no keys or logins), import, rename.
- **Picker:** drag a box to get every value in an area, plus an optional live picture (snapshot card) of exactly that box.
- **Automatic "default template" (no AI):** `autocheck.js` verified 416 of 1,172 free public APIs ready to use (`npm run check-apis`); `scanner.js` scans the 48 popular sites in `data/sites.json` (`npm run prescan`), ranking live-changing values and the site's most-polled JSON feeds.
- Tests: `npm run smoke` (24 checks) and `npm run repro:signin`.

### Ideas for next time
- "Is it down?" card from downforeveryoneorjustme's data file (needs SvelteKit decoding + fetch through the hidden page)
- Pie chart card (site data / traffic / all cards)
- History saved to disk (survives restarts)
- Per-site templates for the most popular sites (fixed selectors instead of scanning)

## Stage 3: built 2026-11-17

- **✦ Assistant:** the user types what they want and the AI builds the cards through dashboard tools (search ready cards, probe API, add API card, scan site, create/pin/link/nest cards, switch theme). Claude Haiku 5.5 by default (cheapest); OpenAI or any OpenAI-compatible server (incl. local Ollama) optional. Keys encrypted on the PC.
- **Card kinds:** office and client (logo → map pin, details, place, links), project (status, notes), note; containers nest (office ⊃ project ⊃ notes/API cards).
- **📍 on every card**; region presets pin themselves automatically.
- **Messaging cards:** WhatsApp Web (green terminal skin), Messenger, Teams, each with its own login.
- **World map theme:** green battle-center map, pins open into windows and minimise back, office/client link arcs, unpinned dock, drag-to-pin. Classic stays the default.
- Tests: `npm run smoke` (38 checks), `npm run repro:signin`.

## Stage 3b: 2026-11-17
- AI: "Sign in with …" list (Claude, ChatGPT, Gemini, OpenRouter OAuth, Groq) replaces manual API keys; keys are captured from the service's key page or the clipboard, checked, and stored encrypted. Paste/Ollama moved to Advanced.
- Map: zoom buttons, click a country to zoom, focus and list its pinned cards (Esc / ⌂ WORLD to go back).
- Saved → Suggested: fuel prices (OpenVan.camp) and public holidays (Nager.Date) per country.
- Tests: `npm run smoke` (57 checks).

## Stage 3c: 2026-11-17
- Admin cards: Server (container), Device (TCP reachability check, SSH session in the card via Windows OpenSSH), Terminal (PowerShell / pwsh / cmd / WSL via node-pty + xterm.js), and a general Web browser card with an address bar.
- Packaging unpacks node-pty from the asar (`--asar.unpack=**/node_modules/node-pty/**`).

## Stage 3d: 2026-11-17
- World-map news bar (config.ticker: on, speed, items); drag chips/pins/Saved tiles onto it, quick-view toggle, speed slider. Moves with transform only (no repaint), so video cards stay smooth.
- YouTube stutter root cause: animated SVG links + blend-mode radar on the map forced full repaints; fixed. Diagnostic: SMOKE_TEST=yt (scripts/yt-check.js).

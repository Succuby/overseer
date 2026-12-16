# Live Dashboard

A Windows app for live dashboards built from websites and free APIs. It runs locally with no AI.

## Run

```
npm install
npm start
npm run package        # → release\Live Dashboard-win32-x64\Live Dashboard.exe
```

Tests and data jobs:

| Command | What it does |
|---|---|
| `npm run smoke` | End-to-end test of every feature (61 checks, screenshots) |
| `npm run check:map-radio` | Flat map, 🌊 sea pins, 📰 news reel drops, radio towers and player (21 checks, screenshots) |
| `npm run repro:signin` | Local sign-in → password → redirect hand-off test (the old crash path) |
| `npm run check-apis` | Checks every free API in the catalog and writes `data/auto-presets.json` |
| `npm run prescan` | Scans every site in `data/sites.json` and writes `data/site-scans.json` |

## Dashboards, save, export, launchers

- Each dashboard is a file and opens in its own window. The main one lives in `%APPDATA%\live-dashboard\dashboard.json`.
- **💾 Save ▾**
  - **Save as launcher…**: creates a Windows shortcut (Desktop by default). It opens that dashboard in its own window, exactly as it was: cards, groups, layout, window size. The dashboard file goes to `Documents\Live Dashboard\`, and changes made in that window are saved there.
  - **Export to file…**: a `.rdash` file to share. API keys and logins are left out; sources that need a key are flagged, and the other person adds their own.
  - **Import from file…**: opens a `.rdash` in a new window, as an editable copy in `Documents\Live Dashboard\`.
  - **Rename / Show file.**
- Only one copy of the app runs at a time. Starting a launcher while the app is open just opens another window.

## Layout

- **Resize**: drag a card's bottom-right corner. It snaps to grid cells (up to 6 × 6) with a live "3 × 2" badge, and the rest of the grid stays still until you let go. Double-click the corner to reset.
- **Group cards** (cards inside cards): **+ Group**, then drag cards into it. A group has its own auto-fitting grid and can be resized and renamed (double-click the title). Removing a group moves its cards back out.
- **Auto-fit**: the dashboard and every group pick the column count that gives the largest readable cards. If the cards don't fit, big ones are compacted first, then the grid scrolls. Each card shows less detail as it gets smaller (large → medium → small → tiny).
- Drag a card's header to reorder it or move it into or out of a group.

## Adding data

| Way | What it does |
|---|---|
| **+ Website** | Opens the site in its own window. Click one value, or **⬚ Select area** and drag a box: everything readable inside is listed (numbers pre-ticked), plus an optional **live picture** of exactly that box, refreshed every 5 s. Afterwards the site keeps running hidden and is read every second. |
| **+ API** | Paste a URL, Fetch, click values in the JSON tree. API keys are stored encrypted (Windows DPAPI). |
| **▦ Saved APIs → Ready-made** | Verified free API cards. 📍 cards ask for a **place** (city search via Open-Meteo geocoding), **pair**, **currency** or **repo**. Each choice becomes its own card, so you can add weather for as many regions as you like. Recent places are remembered. |
| **▦ Saved APIs → APIs** | All public-apis entries. **Ready to use** shows the free ones the automatic checker verified, with their best fields as draggable cards. **Check** searches for a working data URL in the docs, examples or OpenAPI spec for any other free API. **Set up card** opens the API dialog with the docs link. |
| **▦ Saved APIs → Sites** | Popular sites suited to dashboards, pre-scanned so their best values are ready as cards. **Scan / Results** scans again. |
| **▦ Saved APIs → Saved** | Every card you've made. ✕ on a dashboard card puts it back here; 🗑 deletes it for good. |

### The automatic "default template" (no AI)

- **APIs** (`autocheck.js`): finds a working JSON URL, then ranks the values in it. Numbers and keys like price, rate, count, temperature, status and title rank up; ids, URLs, timestamps and metadata rank down. Specs, API index pages and CMS pages are rejected.
- **Websites** (`scanner.js`): opens the site hidden for about 12 s and watches it.
  - Page values are ranked by how often they **change live**, how prominent they are (font size and weight, above the fold) and whether they're numbers.
  - The JSON feeds the page polls are ranked by **how often they're requested** (the site's own live data traffic), then their best fields.
  - Consent banners, dialogs, ads, navigation, list positions, error pages and bot checks are skipped.

## ✦ Assistant (AI builds cards for you)

Type what you want ("Bitcoin and the weather in Bucharest", "track the S&P 500 from Yahoo", "an office in Berlin with a project"). The model works only through dashboard tools:
1. search the ready-made cards and add them (place-based ones get the place);
2. probe a free API to see its real response, then add cards with the exact key paths;
3. scan a website and add the matching suggestions.

It can also pin cards, create office/client/project/note/messaging cards, nest, link, resize and switch theme.

- **Sign in, no API keys:** ⚙ → *Connect an AI* lists five services, Claude first: **Anthropic Claude**, **ChatGPT (OpenAI)**, **Google Gemini** (free tier), **OpenRouter** (one login for many models, some free) and **Groq** (free tier). Press *Sign in*: the service's own page opens in an app window. OpenRouter connects with its OAuth login. For the others, sign in and press "Create key": the app picks the key up from the page (or the clipboard when you press Copy), checks it, stores it encrypted and closes the window. A cheap, tool-capable model is chosen automatically.
- Note: Claude Pro and ChatGPT Plus subscriptions can't be used by other apps. Claude and ChatGPT sign-in use the pay-as-you-go developer account (a request costs a fraction of a cent). Gemini, Groq and OpenRouter's free models cost nothing.
- **Claude Haiku 5.5** is the default for Claude ($0.10 / $0.50 per million tokens). Requests use the official Anthropic SDK with a manual tool loop, effort `low`, and prompt caching.
- **Advanced:** paste a key by hand, or use any OpenAI-compatible server such as **Ollama on this PC** (free, no key).
- Logins are stored encrypted (Windows DPAPI) in `%APPDATA%\live-dashboard\ai-settings.json`; *Sign out* removes one.
- The panel shows each tool step and the running cost.

## Offices, clients, projects, notes (+ Card ▾)

- **Office / Client**: name, **logo** (uploaded image, shrunk to 128 px, becomes the map pin), details, place, **links** to other offices, clients or projects (drawn as arcs on the map). Offices and clients hold project cards, notes and API cards; they stay top-level and link instead of nesting.
- **Project**: status + notes; holds notes and API cards. It can be pinned to another country, and a dotted line then joins it to its office.
- **Note**: editable text, saved as you type.
- **📍 on every card** pins it to a place (city search). Region presets (weather, air, sea, quakes nearby) pin themselves automatically.

## Messaging cards (+ Card ▾)

WhatsApp Web, Facebook Messenger and Microsoft Teams (web), each with its **own saved login**. WhatsApp starts with the **green terminal look** (green-on-black, monospace, scanlines); ▣ toggles it on any browser card.

## World map theme (Theme: World map)

- A green, layered "battle center" on a **flat** (equirectangular) map: glowing Natural Earth countries, grid and graticule, radar sweep, scanlines, HUD with UTC clock and cursor coordinates, and layer toggles (GRID / LINKS / LABELS / RADAR / FIT). Mouse wheel zooms (1–24×), drag pans; the view is remembered.
- **Every card can live on the map.** Located cards are **pins**: office/client pins show their logo, data pins show their live value, and pins turn red on errors. **Click a pin to open the card as a window**, drag its header to move it and its corner to resize it, and **▾ minimises it back into the pin**. Drag a pin to move it to another place.
- Cards without a place wait in the **dock** at the bottom: click to open, or drag onto the map to pin them where you drop.
- Crowded pins show only the most important label (offices first); the others appear on hover.
- **Embed any card on the map** (e.g. YouTube in a corner, still playing): ◰ snaps a window to a corner (it stays glued there when the window is resized) or makes it free; ▁ minimises it into its pin, or for cards without a place into a **logo icon** right where it was (drag the icon to move it). Window states are saved, so the map comes back exactly as you left it.
- **Hover quick views** on pins, icons and dock chips show live values, office details, the cards inside, links, and buttons (Open / Minimise / Edit / Unpin / To dock).
- Two looks: **World map (green)** and **World map (true black)**. In both, every card, panel and chart uses the map's colours.

## YouTube login (👤 on the browser card)

- **Sign in with Google**: Google's sign-in page sees Firefox; the card itself never switches identity mid-navigation (that used to crash the app).
- **Import cookies…**: your youtube.com cookies from Edge or Chrome (cookies.txt or JSON). Only YouTube/Google cookies are imported.
- **Sign out / clear login.**

## Files

| File | Role |
|---|---|
| `main.js` | Dashboards and windows, hidden sources, 1 s loop, API fetching, export/import/launchers, sign-in helpers |
| `scanner.js`, `autocheck.js` | The automatic site scanner and API checker |
| `picker-preload.js` | Click / drag-area picker inside source sites |
| `renderer/app.js` | Cards, charts, groups, resize, layout, drag & drop, Save menu |
| `renderer/inventory.js`, `api-dialog.js`, `params.js` | Drawer tabs, API dialog, place/pair choices |
| `data/presets.json` | Ready-made cards (with {place}/{pair}/… templates) |
| `data/auto-presets.json`, `data/site-scans.json` | Output of `check-apis` / `prescan` |
| `data/public-apis.json`, `data/sites.json` | API catalog (public-apis, MIT) and the popular sites list |

If the app ever crashes, the reason is logged to `%APPDATA%\live-dashboard\crash.log`.

Charts: TradingView Lightweight Charts™ (Apache-2.0). API list: public-apis/public-apis (MIT). Geocoding: Open-Meteo.

## World map: zoom and country focus

＋ / － zoom, ⌂ WORLD (or Esc) goes back. **Click a country**: the map zooms so it fills the middle, highlights it and opens a side panel listing every card pinned there (with nested cards and live values). Click a row to open the card. Inside the focused country, every pin shows its label and value.

## Fuel prices & public holidays

In **Saved APIs → Saved → Suggested**: *Fuel prices* (petrol, diesel, premium, LPG and weekly change for 175 countries, from OpenVan.camp, CC BY 4.0) and *Public holidays* (next and following holiday, from Nager.Date). Both ask for a country (or a town in it), and you can add one per country.

## Servers, devices, terminals (+ Card ▾)

- **🖥 Server**: a container card (name, logo, details, place) that holds device cards, terminals and notes. ＋ adds a device, ⌨ opens a PowerShell terminal inside it. The header shows how many devices are online.
- **📟 Device (SSH)**: name, address, port, user, system, optional SSH key file, notes. It checks every 30 s whether the SSH port answers (green or red dot). **⌨ Connect (SSH)** opens an SSH session in the card using Windows' own OpenSSH. Passwords are typed in the session and never saved; keys in `%USERPROFILE%\.ssh` work automatically. ⧉ copies the `ssh` command. Key file paths are left out of exports.
- **⌨ Terminal**: Windows PowerShell, PowerShell 7, Command Prompt or WSL on this PC, in a real console (node-pty / ConPTY, xterm.js). Ctrl+C copies a selection (otherwise interrupts), Ctrl+V pastes, right-click copies or pastes. ⌄ changes the shell, ⟳ restarts. Sessions keep running when a card is moved, and end when the card is removed or the window closes. The AI assistant can create these cards but never types into them.
- **🌐 Web browser**: a general browser card with an address bar (type an address or search words), back / forward / reload.

## Every card: 🌊 sea pin and 📰 news reel

- **🌊** (in each card's header, also in map quick views and the ◰ menu) puts the card on the world map in a **random empty spot at sea**: no land, pins or other windows under it. The card takes the biggest size of its shape that fits the gap, and stays anchored to that patch of sea, so it moves and scales as you pan and zoom. Drag its header to move it; it re-anchors where you drop it. From the Classic theme it switches to the map first.
- **📰** adds the card to the news reel (turns the reel on); it lights up while the card is on it, and clicking again takes it off.
- Drags now show a small chip with the card's icon and name instead of a picture of the whole card header. Map windows move with the pointer only, and **dropping a window on the news bar** adds it there (the window goes back to where it was).

## World map: free radio

Radio towers stand wherever free internet radio is broadcast from (about 2,000 of the most-played stations with a location, from [radio-browser.info](https://www.radio-browser.info/), HTTPS streams only). Nearby towers merge when zoomed out and split as you zoom in; hover one to see its stations.
- **Click a tower** to tune in to its most popular station; click it again to stop. The playing tower pulses.
- **Player** (bottom middle of the map): ⏮ / ▶⏸ / ⏭ and volume. ⏮ ⏭ step through every station, tower by tower from west to east. Stations that don't answer are skipped automatically.
- **RADIO** (top right) hides the towers. Leaving the map theme stops playback.
- The station list is fetched once and cached for 6 hours; if radio-browser is unreachable it retries every 20 s (or press ▶).

## World map: news bar

**NEWS** (top right of the map) shows a bar above the dock where cards' live info streams from right to left: name, value and change for data cards, online/offline for devices, page titles for browsers, the first line of notes, and place / card count for offices.
- **Add cards:** drag a dock chip, a pin or a Saved APIs tile onto the bar, use **📰 To news bar** in a card's quick view, or press **＋**.
- **Speed:** the 🐢–🐇 slider, or ⚙ → Slow / Normal / Fast. It is saved with the dashboard.
- **Using it:** hovering pauses the bar, and clicking an item opens its card. ⚙ also lists the cards on the bar (✕ to remove), clears it, or hides the bar.

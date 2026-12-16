// AI assistant: the user says what they want from a site / API, the model builds the cards.
// Claude first (Claude Haiku 5.5 by default, the cheapest current model); OpenAI or any
// OpenAI-compatible endpoint (OpenRouter, Groq, local Ollama…) optional.
// The model only acts through the dashboard tools below; main.js executes them.

const AnthropicMod = require('@anthropic-ai/sdk');
const OpenAIMod = require('openai');

const Anthropic = AnthropicMod.default || AnthropicMod;
const OpenAI = OpenAIMod.default || OpenAIMod;

// "Sign in with …" services, in the order the settings dialog lists them (Claude first).
// Each one runs the same dashboard tools; all but Claude speak the OpenAI chat API.
const PROVIDERS = {
  anthropic: { label: 'Anthropic Claude', note: 'Pay as you go. Claude Haiku 5.5 costs a fraction of a cent per request.', loginUrl: 'https://console.anthropic.com/settings/keys', keyRe: /sk-ant-api\d\d-[A-Za-z0-9_-]{80,140}/ },
  openai: { label: 'ChatGPT (OpenAI)', note: 'Pay as you go. Small “mini” models cost a fraction of a cent per request.', loginUrl: 'https://platform.openai.com/api-keys', keyRe: /\bsk-(?!ant-)(?:proj-|svcacct-)?[A-Za-z0-9_-]{40,220}/ },
  gemini: { label: 'Google Gemini', note: 'Free tier with a Google account (daily limits).', loginUrl: 'https://aistudio.google.com/apikey', keyRe: /\bAIza[0-9A-Za-z_-]{35}\b/, baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/' },
  openrouter: { label: 'OpenRouter', note: 'One login for Claude, GPT, Gemini, Llama and more. Some models are free.', oauth: true, baseURL: 'https://openrouter.ai/api/v1' },
  groq: { label: 'Groq', note: 'Free tier, very fast open models (Llama, Qwen, GPT-OSS).', loginUrl: 'https://console.groq.com/keys', keyRe: /\bgsk_[A-Za-z0-9]{40,80}\b/, baseURL: 'https://api.groq.com/openai/v1' },
  compatible: { label: 'Advanced: any OpenAI-compatible server (Ollama…)' },
};
const PROVIDER_IDS = Object.keys(PROVIDERS);

const DEFAULT_MODELS = { anthropic: 'claude-haiku-5-5', openai: '', gemini: '', openrouter: '', groq: '', compatible: '' };

// The cheap, tool-capable model to start with once signed in (the user can change it).
function pickDefaultModel(provider, ids) {
  const prefs = {
    anthropic: [/^claude-haiku-5-5$/, /haiku/],
    openai: [/^gpt-5(\.\d+)?-mini$/, /^gpt-4\.1-mini$/, /^gpt-4o-mini$/, /^gpt-[\d.]+-mini$/],
    gemini: [/^gemini-[\d.]+-flash$/, /^gemini-[\d.]+-flash-lite$/, /flash(?!.*(preview|image|tts|live|audio|exp))/],
    openrouter: [/^anthropic\/claude-haiku/, /^anthropic\/claude-[\d.]+-haiku/, /^google\/gemini-[\d.]+-flash$/, /^openai\/gpt-[\d.]+-mini$/],
    groq: [/^openai\/gpt-oss-120b$/, /^llama-3\.3-70b-versatile$/, /qwen/, /llama/],
  }[provider] || [];
  const sorted = [...ids].sort().reverse(); // newest version first for families like claude-haiku-*
  for (const re of prefs) { const hit = sorted.find((m) => re.test(m)); if (hit) return hit; }
  return ids[0] || '';
}

// Gemini's OpenAI endpoint rejects some JSON-schema keywords.
const stripSchema = (o) => (Array.isArray(o) ? o.map(stripSchema) : o && typeof o === 'object'
  ? Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'additionalProperties').map(([k, v]) => [k, stripSchema(v)])) : o);

const providerOpts = (provider, s) => (provider === 'compatible'
  ? { apiKey: s.keys.compatible || 'none', baseURL: s.baseUrl }
  : { apiKey: s.keys[provider], ...(PROVIDERS[provider].baseURL ? { baseURL: PROVIDERS[provider].baseURL } : {}) });
// $ per million tokens, for the running cost shown in the chat (Claude Haiku 5.5, prompts ≤100K).
const PRICES = { 'claude-haiku-5-5': { in: 0.10, out: 0.50, cacheRead: 0.01 } };
const MAX_STEPS = 14;

const SYSTEM = `You are the assistant inside "Live Dashboard", a Windows app that shows live data from websites and APIs as cards (stock-style charts, big numbers, text/status, live pictures), arranged in a grid or on a world map.

Your job: turn what the user asks for into cards on their dashboard, using the tools. Work in this order:
1. search_ready_cards first: verified ready-made cards (weather/air/sea per place, crypto pairs, currencies, GitHub, 400+ checked free APIs, pre-scanned popular sites). If one fits, add it with add_ready_card (pass "place" for location cards).
2. If the user names a public API or you know a free no-key JSON endpoint for the data, call probe_api to see the real response, then add_api_card with the exact key paths from that response. Never guess paths you have not seen.
3. For a website, call scan_website and add the suggestions that match (add_ready_card with the returned handles). If none match, ask the user to use "+ Website" and click the value, or try add_website_value only with a selector a scan returned.
Pin cards to places with set_card_location when the user mentions a city/country, or when the data is about a place. Office, client, project and note cards are made with create_card; offices/clients/projects can hold other cards (parent_id) and offices link to offices/clients with link_cards.

Rules: keep replies short (1-3 sentences) and say what you added. Ask one short question when the request is ambiguous instead of guessing. Never ask for or handle passwords; logins happen in the card itself. Prefer refresh intervals that respect free-API limits (30-300 s; 1-5 s only for exchanges). Card ids come from tool results; use list_dashboard to see what exists.`;

const TOOLS = [
  { name: 'list_dashboard', description: 'List the cards on the current dashboard (id, kind, name, source, location, parent) and the current theme.', input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'search_ready_cards', description: 'Search the verified ready-made cards: curated presets (some need a place or a choice like a crypto pair), auto-checked free APIs, and pre-scanned popular sites. Returns handles to pass to add_ready_card.', input_schema: { type: 'object', properties: { query: { type: 'string', description: 'What to look for, e.g. "bitcoin price", "weather", "earthquakes", "S&P 500"' } }, required: ['query'], additionalProperties: false } },
  { name: 'add_ready_card', description: 'Add a ready-made card by its handle from search_ready_cards or scan_website. For cards that need a place, give "place" (a city or country name). For cards with choices (pair, coin, currency, repo…), give them in "params".', input_schema: { type: 'object', properties: { handle: { type: 'string' }, place: { type: 'string', description: 'City or country for place-based cards' }, params: { type: 'object', description: 'Choices, e.g. {"pair":"ETH-USD"} or {"coin":"solana","vs":"eur"}', additionalProperties: { type: 'string' } }, parent_id: { type: 'string', description: 'Optional group/office/project card to put it in' } }, required: ['handle'], additionalProperties: false } },
  { name: 'probe_api', description: 'Fetch a URL that returns JSON or text and show the (shortened) response plus the most relevant values with their key paths.', input_schema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false } },
  { name: 'add_api_card', description: 'Create cards from a JSON/text endpoint, one per field. Each field needs the exact key path seen in probe_api (array indexes as strings, [] for the whole response).', input_schema: { type: 'object', properties: { url: { type: 'string' }, name: { type: 'string', description: 'Short source name' }, interval_sec: { type: 'integer', minimum: 1, maximum: 86400 }, fields: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'object', properties: { name: { type: 'string' }, path: { type: 'array', items: { type: 'string' } }, type: { type: 'string', enum: ['chart', 'number', 'text'] } }, required: ['name', 'path', 'type'], additionalProperties: false } }, place: { type: 'string', description: 'Optional place to pin the new cards to' }, parent_id: { type: 'string' } }, required: ['url', 'name', 'interval_sec', 'fields'], additionalProperties: false } },
  { name: 'scan_website', description: 'Open a website hidden for ~12 s and find its most relevant data (live-changing values, prominent numbers, the JSON feeds it polls). Returns suggestion handles for add_ready_card.', input_schema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false } },
  { name: 'add_website_value', description: 'Track one element of a website (read every second in a hidden browser) using a CSS selector returned by scan_website.', input_schema: { type: 'object', properties: { url: { type: 'string' }, selector: { type: 'string' }, name: { type: 'string' }, type: { type: 'string', enum: ['chart', 'number', 'text'] } }, required: ['url', 'selector', 'name', 'type'], additionalProperties: false } },
  { name: 'create_card', description: 'Create a non-data card: office, client, project, note, group, browser (fixed URL), web (general browser with address bar), whatsapp, messenger, teams, server (holds device and terminal cards), device (an SSH-able machine: host, user, port) or terminal (PowerShell/cmd/WSL on this PC). Never type commands into terminals; the user does that.', input_schema: { type: 'object', properties: { kind: { type: 'string', enum: ['office', 'client', 'project', 'note', 'group', 'browser', 'web', 'whatsapp', 'messenger', 'teams', 'server', 'device', 'terminal'] }, host: { type: 'string', description: 'Device address (IP or hostname)' }, user: { type: 'string', description: 'Device SSH user name' }, port: { type: 'integer', minimum: 1, maximum: 65535 }, shell: { type: 'string', enum: ['powershell', 'pwsh', 'cmd', 'wsl'] }, title: { type: 'string' }, details: { type: 'string', description: 'Address/contacts/description for office/client, notes for project/note' }, place: { type: 'string', description: 'Where to pin it (city/country)' }, url: { type: 'string', description: 'For browser cards' }, parent_id: { type: 'string' } }, required: ['kind'], additionalProperties: false } },
  { name: 'set_card_location', description: 'Pin a card to a place on the world map (or clear it with place "").', input_schema: { type: 'object', properties: { card_id: { type: 'string' }, place: { type: 'string' } }, required: ['card_id', 'place'], additionalProperties: false } },
  { name: 'move_card', description: 'Put a card inside a group/office/client/project card, or back on the dashboard (parent_id "").', input_schema: { type: 'object', properties: { card_id: { type: 'string' }, parent_id: { type: 'string' } }, required: ['card_id', 'parent_id'], additionalProperties: false } },
  { name: 'link_cards', description: 'Link an office to another office or to a client (drawn as a line on the map). Set unlink true to remove the link.', input_schema: { type: 'object', properties: { from_id: { type: 'string' }, to_id: { type: 'string' }, unlink: { type: 'boolean' } }, required: ['from_id', 'to_id'], additionalProperties: false } },
  { name: 'resize_card', description: 'Set a card size in grid cells.', input_schema: { type: 'object', properties: { card_id: { type: 'string' }, width: { type: 'integer', minimum: 1, maximum: 6 }, height: { type: 'integer', minimum: 1, maximum: 6 } }, required: ['card_id', 'width', 'height'], additionalProperties: false } },
  { name: 'remove_card', description: 'Remove a card from the dashboard (its definition stays in Saved).', input_schema: { type: 'object', properties: { card_id: { type: 'string' } }, required: ['card_id'], additionalProperties: false } },
  { name: 'embed_on_map', description: 'In the world-map theme, embed a card as a window on the map: snapped to a corner (tl, tr, bl, br) or free, or minimised to an icon, or back to the dock.', input_schema: { type: 'object', properties: { card_id: { type: 'string' }, corner: { type: 'string', enum: ['tl', 'tr', 'bl', 'br', 'free'] }, state: { type: 'string', enum: ['open', 'min', 'closed'] } }, required: ['card_id'], additionalProperties: false } },
  { name: 'set_theme', description: 'Switch the dashboard theme.', input_schema: { type: 'object', properties: { theme: { type: 'string', enum: ['classic', 'map', 'map-black'], description: 'map = green world map, map-black = true-black world map' } }, required: ['theme'], additionalProperties: false } },
];

const short = (v, n = 6000) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > n ? s.slice(0, n) + ' …(truncated)' : s; };

class Assistant {
  constructor({ getSettings, execTool }) {
    this.getSettings = getSettings;
    this.execTool = execTool;
    this.histories = new Map(); // dashboard -> { provider, messages }
  }

  reset(dash) { this.histories.delete(dash); }

  history(dash, provider) {
    let h = this.histories.get(dash);
    if (!h || h.provider !== provider) { h = { provider, messages: [] }; this.histories.set(dash, h); }
    return h;
  }

  async send(dash, text, emit) {
    const s = this.getSettings();
    const provider = PROVIDERS[s.provider] ? s.provider : 'anthropic';
    const key = s.keys[provider];
    if (!key && provider !== 'compatible') throw new Error(`Sign in with ${PROVIDERS[provider].label} in ⚙ AI settings first.`);
    const model = (s.models && s.models[provider]) || DEFAULT_MODELS[provider];
    if (!model) throw new Error('Choose a model in ⚙ AI settings first.');
    const h = this.history(dash, provider);
    return provider === 'anthropic'
      ? this.runAnthropic(dash, h, key, model, text, emit)
      : this.runOpenAI(dash, h, { ...providerOpts(provider, s), provider }, model, text, emit);
  }

  async runTool(dash, name, input, emit) {
    emit({ type: 'tool', name, input });
    try {
      const out = await this.execTool(dash, name, input || {});
      emit({ type: 'tool-done', name, ok: true });
      return { content: short(out), isError: false };
    } catch (err) {
      emit({ type: 'tool-done', name, ok: false, error: err.message });
      return { content: `Error: ${err.message}`, isError: true };
    }
  }

  // ---------------------------------------------------------------- Claude (manual tool loop)
  async runAnthropic(dash, h, apiKey, model, text, emit) {
    const client = new Anthropic({ apiKey, maxRetries: 2 });
    h.messages.push({ role: 'user', content: text });
    const usage = { input: 0, output: 0, cacheRead: 0 };
    const tools = TOOLS.map((t, i) => (i === TOOLS.length - 1 ? { ...t, cache_control: { type: 'ephemeral' } } : t));
    for (let step = 0; step < MAX_STEPS; step++) {
      let response;
      try {
        response = await client.messages.create({
          model,
          max_tokens: 4096,
          system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
          tools,
          output_config: { effort: 'low' }, // cheapest setting; tool choice stays automatic
          messages: h.messages,
        });
      } catch (err) {
        h.messages.pop(); // keep history valid for the next attempt
        if (err instanceof Anthropic.AuthenticationError) throw new Error('The Anthropic API key was rejected. Check it in ⚙ AI settings.');
        if (err instanceof Anthropic.RateLimitError) throw new Error('Rate limited by Anthropic. Try again in a moment.');
        if (err instanceof Anthropic.APIError) throw new Error(`Anthropic API error ${err.status}: ${err.message}`);
        throw err;
      }
      usage.input += response.usage.input_tokens || 0;
      usage.output += response.usage.output_tokens || 0;
      usage.cacheRead += response.usage.cache_read_input_tokens || 0;
      h.messages.push({ role: 'assistant', content: response.content }); // full content, thinking blocks included

      for (const b of response.content) if (b.type === 'text' && b.text.trim()) emit({ type: 'text', text: b.text });

      if (response.stop_reason === 'refusal') { emit({ type: 'text', text: 'The model declined that request.' }); break; }
      if (response.stop_reason === 'pause_turn') continue;
      if (response.stop_reason !== 'tool_use') break; // end_turn, max_tokens, stop_sequence

      const results = [];
      for (const b of response.content) {
        if (b.type !== 'tool_use') continue;
        const r = await this.runTool(dash, b.name, b.input, emit);
        results.push({ type: 'tool_result', tool_use_id: b.id, content: r.content, is_error: r.isError });
      }
      h.messages.push({ role: 'user', content: results }); // all results in one message
    }
    const p = PRICES[model];
    const cost = p ? ((usage.input * p.in) + (usage.output * p.out) + (usage.cacheRead * p.cacheRead)) / 1e6 : null;
    emit({ type: 'done', usage, cost, model });
  }

  // ---------------------------------------------------------------- OpenAI / compatible (function calling)
  async runOpenAI(dash, h, opts, model, text, emit) {
    const { provider, ...clientOpts } = opts;
    const client = new OpenAI(provider === 'openrouter' ? { ...clientOpts, defaultHeaders: { 'X-Title': 'Live Dashboard' } } : clientOpts);
    if (!h.messages.length) h.messages.push({ role: 'system', content: SYSTEM });
    h.messages.push({ role: 'user', content: text });
    const tools = TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: provider === 'gemini' ? stripSchema(t.input_schema) : t.input_schema } }));
    const usage = { input: 0, output: 0, cacheRead: 0 };
    for (let step = 0; step < MAX_STEPS; step++) {
      let res;
      try {
        res = await client.chat.completions.create({ model, messages: h.messages, tools });
      } catch (err) {
        h.messages.pop();
        throw new Error(`${(PROVIDERS[provider] || {}).label || 'Provider'} error: ${err.message}`);
      }
      usage.input += (res.usage && res.usage.prompt_tokens) || 0;
      usage.output += (res.usage && res.usage.completion_tokens) || 0;
      const msg = res.choices[0].message;
      h.messages.push(msg);
      if (msg.content && msg.content.trim()) emit({ type: 'text', text: msg.content });
      if (!msg.tool_calls || !msg.tool_calls.length) break;
      for (const call of msg.tool_calls) {
        let input = {};
        try { input = JSON.parse(call.function.arguments || '{}'); } catch { /* bad JSON → error result */ }
        const r = await this.runTool(dash, call.function.name, input, emit);
        h.messages.push({ role: 'tool', tool_call_id: call.id, content: r.content });
      }
    }
    emit({ type: 'done', usage, cost: null, model });
  }

  async listModels(provider, s) {
    if (provider === 'anthropic') return ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'];
    const client = new OpenAI(providerOpts(provider, s));
    const ids = [];
    for await (const m of client.models.list()) ids.push(String(m.id).replace(/^models\//, ''));
    return ids.filter((m) => provider !== 'openai' || /^(gpt|o\d|chatgpt)/.test(m)).sort();
  }

  // Checks a key captured from a sign-in page. Returns false only when the service rejects it.
  static async checkKey(provider, key) {
    try {
      if (provider === 'anthropic') await new Anthropic({ apiKey: key, maxRetries: 0, timeout: 15000 }).models.list();
      else await new OpenAI({ apiKey: key, baseURL: PROVIDERS[provider].baseURL, maxRetries: 0, timeout: 15000 }).models.list();
      return true;
    } catch (err) {
      return !(err && (err.status === 401 || err.status === 403 || err.status === 400));
    }
  }
}

module.exports = { Assistant, TOOLS, DEFAULT_MODELS, PROVIDERS, PROVIDER_IDS, pickDefaultModel };

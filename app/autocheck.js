// The "default template": automatic, no-AI selection of the most relevant data.
//  • scoreLeaves(json)  → ranks the values in an API response (numbers, prices, counts… first)
//  • checkApi(entry)    → finds a working JSON endpoint for a catalog entry (docs URL itself,
//                         example URLs in the docs, or an OpenAPI spec) and picks its best fields
// Used by scripts/check-catalog.js (build time, all free APIs) and by the app ("Check" button,
// site scanner). Pure JS: pass any fetch implementation.

const GOOD_KEY = /(price|last|close|open|high|low|value|rate|count|total|temp|temperature|humidity|wind|volume|change|percent|pct|usd|eur|amount|score|status|online|players|viewers|population|cases|speed|altitude|level|index|aqi|pm2|fact|joke|quote|advice|title|name|text|message|description|summary|result|answer)/i;
const BAD_KEY = /(openapi|swagger|licen[cs]e|ping status|comment status|^status$|^reason$|^name$|^id$|_id$|Id$|uuid|guid|hash|token|key$|url|uri|href|link|image|img|icon|avatar|thumb|logo|width|height|lang|locale|timezone|offset|version|^type$|code$|slug|etag|cursor|page|limit|sort|signature|^z$)/i;
const DATEISH = /^\d{4}-\d{2}-\d{2}|^\d{10,13}$/;

function leaves(body, maxDepth = 6) {
  const out = [];
  const walk = (v, path, depth) => {
    if (out.length > 400 || depth > maxDepth) return;
    if (Array.isArray(v)) { v.slice(0, 3).forEach((x, i) => walk(x, path.concat(String(i)), depth + 1)); return; }
    if (v && typeof v === 'object') { for (const k of Object.keys(v).slice(0, 80)) walk(v[k], path.concat(k), depth + 1); return; }
    out.push({ path, value: v });
  };
  walk(body, [], 0);
  return out;
}

function isNumeric(v) {
  if (typeof v === 'number') return Number.isFinite(v);
  return typeof v === 'string' && v.length < 30 && /^[-+]?[$€£]?\s?\d[\d,]*(\.\d+)?\s?%?$/.test(v.trim());
}

function scoreLeaf({ path, value }) {
  const key = path.filter((k) => !/^\d+$/.test(k)).slice(-1)[0] || '';
  let s = 0;
  if (value === null || value === undefined || value === '') return -100;
  if (typeof value === 'boolean') s += 2;
  else if (isNumeric(value)) s += 22;
  else if (typeof value === 'string') {
    if (DATEISH.test(value) || /^https?:/.test(value) || /^\/|\{[a-z_]+\}/i.test(value)) s -= 30;
    else if (value.length <= 80) s += 8;
    else if (value.length <= 280) s += 4;
    else s -= 10;
  }
  if (GOOD_KEY.test(key)) s += 25;
  if (BAD_KEY.test(key)) s -= 30;
  if (/^(lat|lon|lng|latitude|longitude)$/i.test(key)) s -= 12;
  if (/^(year|month|day|hour|minute|second|time|date|timestamp|created|updated)/i.test(key)) s -= 20;
  s -= Math.max(0, path.length - 3) * 3; // prefer shallow values
  if (path.some((k) => k === '0') && path.length > 2) s -= 4;
  return s;
}

function scoreLeaves(body, max = 4) {
  if (body === null || typeof body !== 'object') {
    const ok = body !== null && body !== undefined && String(body).length > 0 && String(body).length < 300;
    return ok ? [{ path: [], value: body, score: isNumeric(body) ? 40 : 10, type: isNumeric(body) ? 'number' : 'text' }] : [];
  }
  const seenKeys = new Set();
  return leaves(body)
    .map((l) => ({ ...l, score: scoreLeaf(l) }))
    .filter((l) => l.score > 5)
    .sort((a, b) => b.score - a.score)
    .filter((l) => { // avoid four copies of the same key from an array
      const k = l.path.filter((p) => !/^\d+$/.test(p)).join('.');
      if (seenKeys.has(k)) return false;
      seenKeys.add(k);
      return true;
    })
    .slice(0, max)
    .map((l) => ({ ...l, type: isNumeric(l.value) ? 'chart' : 'text' }));
}

function fieldName(path, apiName) {
  const keys = path.filter((k) => !/^\d+$/.test(k)).slice(-2);
  const n = keys.join(' ').replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
  return (n ? `${n.charAt(0).toUpperCase()}${n.slice(1)}` : apiName).slice(0, 50);
}

async function getText(fetchFn, url, ms = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetchFn(url, { signal: ctrl.signal, redirect: 'follow', headers: { Accept: 'application/json, text/plain;q=0.9, text/html;q=0.8, */*;q=0.5', 'User-Agent': 'Mozilla/5.0 LiveDashboard/0.2 (+catalog check)' } });
    const ct = res.headers.get('content-type') || '';
    // Read at most 1.5 MB: some "endpoints" are huge downloads that would starve every other check.
    let text = '';
    if (res.body && res.body.getReader) {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        text += dec.decode(value, { stream: true });
        if (size > 1_500_000) { reader.cancel().catch(() => {}); break; }
      }
    } else {
      text = await res.text();
    }
    return { ok: res.ok, status: res.status, ct, text: text.slice(0, 1_500_000), url: res.url || url };
  } catch (err) {
    return { ok: false, status: 0, ct: '', text: '', error: err.name === 'AbortError' ? 'timeout' : err.message };
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(r) {
  if (!r.ok || !r.text) return undefined;
  const t = r.text.trim();
  if (!/json/i.test(r.ct) && !/^[[{]/.test(t)) return undefined;
  try { return JSON.parse(t); } catch { return undefined; }
}

const SPEC_PATHS = ['/openapi.json', '/swagger.json', '/api/openapi.json', '/api/swagger.json', '/v1/openapi.json', '/v1/swagger.json', '/v2/swagger.json', '/api/v1/openapi.json', '/v3/api-docs', '/api-docs', '/swagger/v1/swagger.json', '/docs/openapi.json'];
const ASSET = /\.(js|mjs|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|pdf|zip|xml|html?|md|txt)(\?|$)/i;

// URLs in documentation that look like callable endpoints (examples, curl lines, links).
function exampleUrls(html, docsUrl) {
  const found = new Set();
  let docsHost = '';
  try { docsHost = new URL(docsUrl).hostname.replace(/^www\./, ''); } catch { /* ignore */ }
  const baseDomain = docsHost.split('.').slice(-2).join('.');
  for (const m of html.matchAll(/https?:\/\/[^\s"'<>`)\\]+/g)) {
    let u = m[0].replace(/&amp;/g, '&').replace(/[.,;:]+$/, '');
    if (ASSET.test(u) || /[{}<>[\]]|%7B|YOUR|your_|api_?key|token=|example\.com|localhost/i.test(u)) continue;
    let host;
    try { host = new URL(u).hostname; } catch { continue; }
    const related = host.endsWith(baseDomain) || /(^|\.)api\./.test(host);
    if (!related) continue;
    if (!/api|json|\/v\d|\.json|query|search|random|latest|current/i.test(u)) continue;
    if (/github\.com|twitter\.com|facebook|google|youtube|swagger\.io|postman|rapidapi/i.test(host)) continue;
    found.add(u);
    if (found.size >= 10) break;
  }
  return [...found];
}

function specEndpoints(spec, specUrl) {
  const out = [];
  let base = '';
  try {
    if (spec.servers && spec.servers[0] && spec.servers[0].url) base = new URL(spec.servers[0].url, specUrl).toString();
    else if (spec.host) base = `${(spec.schemes && spec.schemes[0]) || 'https'}://${spec.host}${spec.basePath || ''}`;
    else base = new URL('/', specUrl).toString();
  } catch { return out; }
  base = base.replace(/\/$/, '');
  for (const [p, ops] of Object.entries(spec.paths || {})) {
    const get = ops && ops.get;
    if (!get || p.includes('{')) continue;
    const params = [...(ops.parameters || []), ...(get.parameters || [])];
    if (params.some((x) => x && x.required && x.in !== 'header')) continue;
    if (get.security && get.security.length && get.security.some((s) => Object.keys(s).length)) continue;
    out.push(base + p);
    if (out.length >= 6) break;
  }
  return out;
}

// Specs, API index pages and CMS pages are not data.
function looksLikeData(body) {
  if (!body || typeof body !== 'object') return body !== undefined;
  if (body.openapi || body.swagger || body.paths) return false;
  if (body.endpoints || body.routes || body.namespaces || body._links && Object.keys(body).length < 4) return false;
  if (body.guid && body.guid.rendered) return false; // WordPress
  return true;
}

async function probe(fetchFn, url) {
  if (/wp-json/i.test(url)) return null;
  const r = await getText(fetchFn, url, 8000);
  const body = parseJson(r);
  if (body === undefined || !looksLikeData(body)) return null;
  const fields = scoreLeaves(body, 4);
  if (!fields.length || fields[0].score < 15) return null;
  return { url: r.url || url, fields, score: fields.reduce((a, f) => a + f.score, 0) };
}

async function checkApi(entry, fetchFn) {
  const results = [];
  const docs = await getText(fetchFn, entry.url, 10000);
  const docsJson = parseJson(docs);
  if (docsJson && (docsJson.openapi || docsJson.swagger)) {
    // The docs link is itself a spec: try its endpoints.
    for (const ep of specEndpoints(docsJson, docs.url || entry.url)) {
      const pr = await probe(fetchFn, ep);
      if (pr) results.push(pr);
      if (results.length >= 2) break;
    }
  } else if (docsJson !== undefined && looksLikeData(docsJson) && !/wp-json/i.test(entry.url)) {
    const fields = scoreLeaves(docsJson, 4);
    if (fields.length && fields[0].score >= 15) results.push({ url: docs.url || entry.url, fields, score: fields.reduce((a, f) => a + f.score, 0) + 10 });
  }
  if (!results.length && docs.text) {
    for (const u of exampleUrls(docs.text, entry.url).slice(0, 6)) {
      const r = await probe(fetchFn, u);
      if (r) results.push(r);
      if (results.length >= 2) break;
    }
  }
  if (!results.length) {
    const origins = new Set();
    try {
      const u = new URL(entry.url);
      origins.add(u.origin);
      const domain = u.hostname.replace(/^(www|docs|developer|developers|dev)\./, '');
      origins.add(`https://api.${domain}`);
    } catch { /* ignore */ }
    outer: for (const origin of origins) {
      for (const sp of SPEC_PATHS) {
        const r = await getText(fetchFn, origin + sp, 6000);
        const spec = parseJson(r);
        if (!spec || !(spec.openapi || spec.swagger)) continue;
        for (const ep of specEndpoints(spec, origin + sp)) {
          const pr = await probe(fetchFn, ep);
          if (pr) results.push(pr);
          if (results.length >= 2) break;
        }
        break outer;
      }
    }
  }
  if (!results.length) return null;
  results.sort((a, b) => b.score - a.score);
  const best = results[0];
  return {
    url: best.url,
    fields: best.fields.map((f) => ({ name: fieldName(f.path, entry.name), path: f.path, type: f.type, sample: String(f.value).slice(0, 80) })),
  };
}

module.exports = { scoreLeaves, checkApi, fieldName, leaves };

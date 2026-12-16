// Parses exported browser cookies (Netscape cookies.txt or Cookie-Editor / EditThisCookie JSON)
// into Electron cookies.set() details. Only Google/YouTube domains are kept.

const ALLOWED = /(^|\.)(youtube\.com|google\.com|googlevideo\.com|youtube-nocookie\.com|ytimg\.com|gstatic\.com|googleusercontent\.com)$/i;
const SAME_SITE = { no_restriction: 'no_restriction', none: 'no_restriction', lax: 'lax', strict: 'strict' };

function toDetails(c) {
  const domain = String(c.domain || '').trim();
  const host = domain.replace(/^\./, '');
  if (!host || !c.name) return null;
  const name = String(c.name);
  const secure = !!c.secure || name.startsWith('__Secure-') || name.startsWith('__Host-');
  const path = name.startsWith('__Host-') ? '/' : (c.path || '/');
  const d = {
    url: `${secure ? 'https' : 'http'}://${host}${path}`,
    name,
    value: String(c.value ?? ''),
    path,
    secure,
    httpOnly: !!c.httpOnly,
  };
  // __Host- cookies must not carry a Domain attribute; host-only cookies neither.
  if (!name.startsWith('__Host-') && !c.hostOnly) d.domain = domain.startsWith('.') ? domain : '.' + domain;
  const exp = Number(c.expirationDate ?? c.expires ?? 0);
  if (exp > 0) d.expirationDate = exp > 1e12 ? exp / 1000 : exp;
  const ss = SAME_SITE[String(c.sameSite || '').toLowerCase()];
  if (ss) d.sameSite = ss;
  return { details: d, host };
}

function parseCookieFile(text) {
  const src = String(text).replace(/^﻿/, '').trim();
  let raw = [];
  if (src.startsWith('[') || src.startsWith('{')) {
    const j = JSON.parse(src);
    raw = Array.isArray(j) ? j : Array.isArray(j.cookies) ? j.cookies : [];
  } else {
    for (let line of src.split(/\r?\n/)) {
      let httpOnly = false;
      if (line.startsWith('#HttpOnly_')) { httpOnly = true; line = line.slice('#HttpOnly_'.length); }
      if (!line.trim() || line.startsWith('#')) continue;
      const p = line.split('\t');
      if (p.length < 7) continue;
      raw.push({
        domain: p[0], hostOnly: p[1].toUpperCase() !== 'TRUE' && !p[0].startsWith('.'), path: p[2],
        secure: p[3].toUpperCase() === 'TRUE', expirationDate: Number(p[4]), name: p[5], value: p.slice(6).join('\t'), httpOnly,
      });
    }
  }
  const keep = [];
  let skipped = 0;
  for (const c of raw) {
    const r = toDetails(c);
    if (r && ALLOWED.test(r.host)) keep.push(r.details);
    else skipped += 1;
  }
  return { cookies: keep, skipped, total: raw.length };
}

module.exports = { parseCookieFile };

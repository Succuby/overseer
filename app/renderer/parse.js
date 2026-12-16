// Turns scraped text like "$1,234.56", "1.234,5 €", "-2.3%", "4.5K" into a number.
(function (global) {
  function parseNum(text) {
    if (text == null) return null;
    const s = String(text).replace(/[−–]/g, '-').replace(/[\s  ']/g, '');
    const m = s.match(/\d[\d.,]*(?:[eE][-+]?\d+)?(?:([kKmMbBtT])(?![A-Za-z]))?/);
    if (!m) return null;
    let num = m[0];
    const suffix = m[1];
    if (suffix) num = num.slice(0, -1);
    const before = s.slice(0, m.index);
    const negative = /-\D{0,3}$/.test(before) || /^\(.*\)$/.test(s);

    const lastDot = num.lastIndexOf('.');
    const lastComma = num.lastIndexOf(',');
    if (lastDot > -1 && lastComma > -1) {
      num = lastComma > lastDot ? num.replace(/\./g, '').replace(',', '.') : num.replace(/,/g, '');
    } else if (lastComma > -1) {
      num = /^\d{1,3}(,\d{3})+$/.test(num) ? num.replace(/,/g, '') : num.replace(/,/g, '.');
    } else if ((num.match(/\./g) || []).length > 1) {
      num = num.replace(/\./g, '');
    }
    num = num.replace(/[.,]$/, '');
    let v = parseFloat(num);
    if (!isFinite(v)) return null;
    const mult = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[suffix ? suffix.toLowerCase() : ''];
    if (mult) v *= mult;
    return negative ? -v : v;
  }
  global.parseNum = parseNum;
  if (typeof module !== 'undefined') module.exports = { parseNum };
})(typeof window !== 'undefined' ? window : globalThis);

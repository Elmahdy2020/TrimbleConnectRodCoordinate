/* The search box of the list. No Trimble calls, so it can be tested alone.
 *   F1 M30          every word must be there, in the name or in a coordinate, in any order
 *   2756184050      any coordinate, or a part of it. 2,756,184,050 and 2756184.050 (metres) work too
 *   z 150   z:150   only that coordinate, from its first digit
 *   ^dome  M(24|30)  F1-[1-3]  150$  W1|W2      regex symbols
 * A pattern that is not finished yet, such as "F1-[", is searched as plain text. */
(function (root) {
  "use strict";

  function pattern(text) {
    try { return new RegExp(text, "i"); }
    catch (e) { return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"); }
  }
  /* "a|b" at the top level: either side can match. Not inside ( ) or [ ], and not \| */
  function sides(q) {
    var out = [""], deep = 0, set = false;
    for (var i = 0; i < q.length; i++) {
      var c = q[i];
      if (c === "\\") { out[out.length - 1] += c + (q[++i] || ""); continue; }
      if (set) { if (c === "]") set = false; }
      else if (c === "[") set = true;
      else if (c === "(") deep++;
      else if (c === ")") deep--;
      if (c === "|" && !set && deep <= 0) out.push(""); else out[out.length - 1] += c;
    }
    return out.map(function (s) { return s.trim(); }).filter(Boolean);
  }
  function plainNumber(w) {                      // 2,756,184,050 and 2756184.050 as they stand in the list
    if (/^-?\d{1,3}(,\d{3})+$/.test(w)) return w.replace(/,/g, "");
    if (/^-?\d{4,}\.\d{1,3}$/.test(w)) return w.replace(".", "");
    return w;
  }
  function word(w) {                             // "not" patterns, (?!…), look at the name only: a number would always fit
    var axis = /^([enz])[:=](.+)$/i.exec(w);
    if (axis) { var k = axis[1].toLowerCase(), v = pattern("^(?:" + plainNumber(axis[2]) + ")"); return function (p) { return p[k] !== undefined && v.test(p[k]); }; }
    var plain = pattern(w), names = /\(\?!/.test(w), number = plainNumber(w), other = number === w ? null : pattern(number);
    return function (p) {
      return plain.test(p.name) || !names && ["e", "n", "z"].some(function (a) { return p[a] !== undefined && (plain.test(p[a]) || !!other && other.test(p[a])); });
    };
  }
  function side(q) {
    q = q.replace(/(^|\s)([enz])\s*[:=]\s*(?=\S)/gi, "$1$2:").replace(/(^|\s)([enz])\s+(?=-?\d)/gi, "$1$2:");   // "z 150" and "z = 150"
    q = q.replace(/(^|\s)-?\d{1,3}( \d{3}){2,}(?=\s|$)/g, function (m, a) { return a + m.trim().replace(/ /g, ""); });   // 2 756 184 050
    var words = q.split(/\s+/).map(word);
    return function (p) { return words.every(function (f) { return f(p); }); };
  }

  /* Gives a test for one point { name, e, n, z }, the numbers as they are shown. null: nothing to search. */
  function make(query) {
    var q = String(query || "").trim();
    var list = sides(q);
    if (!list.length) return null;
    var whole = pattern(list.join("|")), parts = list.map(side);
    return function (p) {
      var s = { name: String(p.name) };
      ["e", "n", "z"].forEach(function (a) { if (p[a] !== undefined && p[a] !== null) s[a] = String(p[a]); });
      return whole.test(s.name) || parts.some(function (f) { return f(s); });
    };
  }

  if (typeof module !== "undefined" && module.exports) module.exports = { make: make };
  else root.RodSearch = { make: make };
})(typeof window !== "undefined" ? window : globalThis);

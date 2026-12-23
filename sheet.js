/* Reads and writes point tables: CSV and Excel (.xlsx). No Trimble calls here.
 * An .xlsx file is a zip with XML inside. The browser can unpack it, so no library is needed. */
(function (root) {
  "use strict";

  // ---------- which column is what ----------

  /* "East (mm)", "EASTING", "X_Coord" and "Coordinate X" all become a short plain word. */
  function plain(h) {
    var t = String(h === undefined || h === null ? "" : h).toLowerCase().replace(/[(\[].*?[)\]]/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
    t = t.replace(/\b(coordinates?|coords?|co ord(inate)?s?|position|pos|value|mm|millimet(er|re)s?)\b/g, " ").replace(/\s+/g, "");
    return t.replace(/^(coordinate|coord|position|pos)(?=[a-z])/, "").replace(/(coordinates?|coords?|mm)$/, "");
  }
  var AXES = [
    { e: ["e", "east", "easting", "eastings"], n: ["n", "north", "northing", "northings"] },
    { e: ["x"], n: ["y"] }
  ];
  var LEVEL = ["z", "level", "elevation", "elev", "el", "rl", "height", "toplevel", "topz", "altitude"];
  var NAME = ["name", "rod", "rodname", "pointname", "partname", "mark", "tag", "label", "point", "part", "node", "pointid", "pointno", "pointnumber", "nodeno", "nodenumber", "nodeid", "id", "no", "number", "nr", "item", "description", "guid"];

  function columnsOf(row) {
    var words = (row || []).map(plain);
    function find(list) { for (var w of list) { var i = words.indexOf(w); if (i >= 0) return i; } return -1; }
    for (var a of AXES) {
      var e = find(a.e), n = find(a.n);
      if (e < 0 || n < 0) continue;
      var z = find(LEVEL), name = find(NAME);
      return { e: e, n: n, z: z, name: name };
    }
    return null;
  }
  /* The header is normally row 1. A title above it is allowed. */
  function findHeader(rows) {
    for (var i = 0; i < Math.min(rows.length, 15); i++) { var c = columnsOf(rows[i]); if (c) return Object.assign(c, { row: i }); }
    return null;
  }

  /* 512344975 | 512,344,975 | 512 344 975 | 512344,5 */
  function number(v) {
    if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
    var t = String(v === undefined || v === null ? "" : v).replace(/[\s\u00a0\u202f'’]/g, "").replace(/mm$/i, "");
    if (!t) return NaN;
    if (t.indexOf(",") >= 0 && t.indexOf(".") >= 0) t = t.lastIndexOf(",") > t.lastIndexOf(".") ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, "");
    else if (/^[-+]?\d{1,3}(,\d{3})+$/.test(t)) t = t.replace(/,/g, "");
    else if (/^[-+]?\d{1,3}(\.\d{3}){2,}$/.test(t)) t = t.replace(/\./g, "");
    else t = t.replace(",", ".");
    return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? Number(t) : NaN;
  }

  /* Rows to points in mm. bad: row numbers, as in the file, that could not be read. */
  function points(rows) {
    var h = findHeader(rows);
    if (!h) return null;
    var out = [], bad = [];
    for (var i = h.row + 1; i < rows.length; i++) {
      var r = rows[i] || [];
      if (!r.some(function (v) { return v !== undefined && v !== null && String(v).trim() !== ""; })) continue;
      var e = number(r[h.e]), n = number(r[h.n]), raw = h.z < 0 ? "" : r[h.z], z = number(raw), empty = raw === undefined || raw === null || String(raw).trim() === "";
      if (!Number.isFinite(e) || !Number.isFinite(n) || (!empty && !Number.isFinite(z))) { bad.push(i + 1); continue; }
      var name = h.name < 0 || r[h.name] === undefined || r[h.name] === null ? "" : String(r[h.name]).trim();
      out.push({ name: name, e: e, n: n, z: empty ? null : z });
    }
    function title(k) { return k < 0 ? "" : String(rows[h.row][k]).trim(); }
    return { points: out, bad: bad, titles: { e: title(h.e), n: title(h.n), z: title(h.z), name: title(h.name) } };
  }

  // ---------- CSV ----------

  function decode(buf) {
    var b = new Uint8Array(buf);
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b);
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch (e) { return new TextDecoder("windows-1252").decode(b); }
  }
  function parseCsv(text) {
    text = text.replace(/^\ufeff/, "");
    var told = /^sep=(.)\r?\n/i.exec(text), cut = told ? told[1] : null;
    if (told) text = text.slice(told[0].length);
    if (!cut) {                                    // the separator that finds the header, else the most common one
      var head = text.split(/\r?\n/).slice(0, 15), all = [",", ";", "\t", "|"];
      cut = all.find(function (s) { return head.some(function (l) { return columnsOf(l.split(s).map(function (v) { return v.replace(/^\s*"|"\s*$/g, ""); })); }); }) ||
        all.sort(function (a, b) { return (head.join("").split(b).length) - (head.join("").split(a).length); })[0];
    }
    var rows = [], row = [], v = "", q = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) { if (c !== '"') v += c; else if (text[i + 1] === '"') { v += c; i++; } else q = false; }
      else if (c === '"' && v.trim() === "") { q = true; v = ""; }
      else if (c === cut) { row.push(v); v = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(v); rows.push(row); row = []; v = ""; }
      else v += c;
    }
    if (v !== "" || row.length) { row.push(v); rows.push(row); }
    return rows;
  }
  /* A name that starts like a formula must stay text when Excel opens the file. */
  function safe(v) { return typeof v === "string" && /^[=+@\-\t\r]/.test(v) ? "'" + v : v; }
  function writeCsv(rows) {
    return "\ufeff" + rows.map(function (r) {
      return r.map(function (v) { v = String(v === null || v === undefined ? "" : safe(v)); return /[",\r\n;]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(",");
    }).join("\r\n") + "\r\n";
  }

  // ---------- Excel ----------

  async function unzip(buf) {
    var b = new Uint8Array(buf), d = new DataView(b.buffer, b.byteOffset, b.byteLength), i = b.length - 22, files = {};
    while (i >= 0 && d.getUint32(i, true) !== 0x06054b50) i--;
    if (i < 0) throw new Error("not a zip");
    var n = d.getUint16(i + 10, true), at = d.getUint32(i + 16, true);
    for (var k = 0; k < n; k++) {
      var nameLen = d.getUint16(at + 28, true), name = new TextDecoder().decode(b.subarray(at + 46, at + 46 + nameLen));
      files[name.replace(/\\/g, "/")] = { how: d.getUint16(at + 10, true), size: d.getUint32(at + 20, true), head: d.getUint32(at + 42, true) };
      at += 46 + nameLen + d.getUint16(at + 30, true) + d.getUint16(at + 32, true);
    }
    return async function (name) {
      var f = files[name]; if (!f) return null;
      var from = f.head + 30 + d.getUint16(f.head + 26, true) + d.getUint16(f.head + 28, true), raw = b.subarray(from, from + f.size);
      if (f.how === 0) return new TextDecoder().decode(raw);
      return new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
    };
  }
  function attr(tag, name) { var m = new RegExp("(?:^|\\s)" + name + '\\s*=\\s*"([^"]*)"').exec(tag); return m ? unescape(m[1]) : ""; }
  function unescape(t) {
    return t.replace(/&(#x?[0-9a-f]+|lt|gt|amp|quot|apos);/gi, function (_, c) {
      if (c[0] === "#") return String.fromCodePoint(/^#x/i.test(c) ? parseInt(c.slice(2), 16) : Number(c.slice(1)));
      return { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }[c.toLowerCase()];
    });
  }
  function bare(xml) { return (xml || "").replace(/<(\/?)[A-Za-z0-9]+:/g, "<$1"); }     // some programs write <x:row>
  function texts(xml) { var t = "", re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g, m; xml = xml.replace(/<rPh[\s\S]*?<\/rPh>/g, ""); while ((m = re.exec(xml))) t += unescape(m[1]); return t; }
  async function readXlsx(buf) {
    var read = await unzip(buf), book = bare(await read("xl/workbook.xml"));
    if (!book) throw new Error("no workbook");
    var links = {}, m, re = /<Relationship\s([^>]*)>/g, rel = bare(await read("xl/_rels/workbook.xml.rels"));
    while ((m = re.exec(rel))) { var to = attr(m[1], "Target"); links[attr(m[1], "Id")] = to[0] === "/" ? to.slice(1) : "xl/" + to.replace(/^\.\//, ""); }
    var strings = (bare(await read("xl/sharedStrings.xml")).match(/<si(?:\s[^>]*)?>[\s\S]*?<\/si>|<si\s*\/>/g) || []).map(texts);
    var sheets = [], rs = /<sheet\s([^>]*)>/g;
    while ((m = rs.exec(book))) sheets.push({ name: attr(m[1], "name"), path: links[attr(m[1].replace(/\s\w+:id=/, " id="), "id")] });
    for (var s of sheets) {
      var xml = bare(await read(s.path)), rows = [], r = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
      while ((m = r.exec(xml))) {
        var row = [], c = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, k, no = Number(attr(m[1], "r")) || rows.length + 1;
        while ((k = c.exec(m[2] || ""))) {
          var ref = /^[A-Z]+/.exec(attr(k[1], "r")), col = ref ? ref[0].split("").reduce(function (t, l) { return t * 26 + l.charCodeAt(0) - 64; }, 0) - 1 : row.length;
          var type = attr(k[1], "t"), v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(k[2] || ""), raw = v ? unescape(v[1]) : "";
          row[col] = type === "s" ? strings[Number(raw)] : type === "inlineStr" ? texts(k[2] || "") : type === "str" ? raw : type === "e" ? "?" : raw === "" ? "" : Number(raw);
        }
        rows[no - 1] = row;
      }
      s.rows = Array.from(rows, function (x) { return Array.from(x || []); });
    }
    return sheets;
  }

  var CRC = null;
  function crc(b) {
    if (!CRC) CRC = Array.from({ length: 256 }, function (_, n) { for (var k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
    var c = 0xffffffff;
    for (var i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function zip(files) {
    var out = [], list = [], at = 0;
    files.forEach(function (f) {
      var name = new TextEncoder().encode(f[0]), data = new TextEncoder().encode(f[1]), sum = crc(data);
      function head(central) {
        var h = new DataView(new ArrayBuffer(central ? 46 : 30)), o = central ? 2 : 0;
        h.setUint32(0, central ? 0x02014b50 : 0x04034b50, true); if (central) h.setUint16(4, 20, true);
        h.setUint16(4 + o, 20, true); h.setUint16(6 + o, 0x0800, true); h.setUint16(12 + o, 0x21, true);      // utf-8 names, 1 January 1980
        h.setUint32(14 + o, sum, true); h.setUint32(18 + o, data.length, true); h.setUint32(22 + o, data.length, true); h.setUint16(26 + o, name.length, true);
        if (central) h.setUint32(42, at, true);
        return new Uint8Array(h.buffer);
      }
      list.push(head(true), name); var h = head(false); out.push(h, name, data); at += h.length + name.length + data.length;
    });
    var size = list.reduce(function (t, p) { return t + p.length; }, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
    var parts = out.concat(list, [new Uint8Array(end.buffer)]), all = new Uint8Array(at + size + 22), p = 0;
    parts.forEach(function (x) { all.set(x, p); p += x.length; });
    return all;
  }
  function writeXlsx(rows) {
    var X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', M = "http://schemas.openxmlformats.org/", main = M + "spreadsheetml/2006/main", doc = M + "officeDocument/2006/relationships", pack = M + "package/2006/";
    function esc(t) { return String(t).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
    var body = rows.map(function (r, i) {
      return '<row r="' + (i + 1) + '">' + r.map(function (v, c) {
        var ref = ' r="' + String.fromCharCode(65 + c) + (i + 1) + '"' + (i ? "" : ' s="1"');
        return v === null || v === undefined || v === "" ? "" : typeof v === "number" ? "<c" + ref + "><v>" + v + "</v></c>" : "<c" + ref + ' t="inlineStr"><is><t xml:space="preserve">' + esc(v) + "</t></is></c>";
      }).join("") + "</row>";
    }).join("");
    return zip([
      ["[Content_Types].xml", X + '<Types xmlns="' + pack + 'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
      ["_rels/.rels", X + '<Relationships xmlns="' + pack + 'relationships"><Relationship Id="rId1" Type="' + doc + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
      ["xl/workbook.xml", X + '<workbook xmlns="' + main + '" xmlns:r="' + doc + '"><sheets><sheet name="Points (mm)" sheetId="1" r:id="rId1"/></sheets></workbook>'],
      ["xl/_rels/workbook.xml.rels", X + '<Relationships xmlns="' + pack + 'relationships"><Relationship Id="rId1" Type="' + doc + '/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="' + doc + '/styles" Target="styles.xml"/></Relationships>'],
      ["xl/styles.xml", X + '<styleSheet xmlns="' + main + '"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>'],
      ["xl/worksheets/sheet1.xml", X + '<worksheet xmlns="' + main + '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="34" customWidth="1"/><col min="2" max="4" width="16" customWidth="1"/></cols><sheetData>' + body + "</sheetData></worksheet>"]
    ]);
  }

  /* Any of the two kinds, told by what is inside and not by the file name. */
  async function read(buf) {
    var b = new Uint8Array(buf);
    if (b[0] === 0xd0 && b[1] === 0xcf) throw new Error("old-excel");
    if (b[0] !== 0x50 || b[1] !== 0x4b) return points(parseCsv(decode(buf)));
    for (var s of await readXlsx(buf)) { var p = points(s.rows); if (p && (p.points.length || p.bad.length)) return p; }
    return null;
  }

  var api = { read: read, points: points, parseCsv: parseCsv, columnsOf: columnsOf, number: number, writeCsv: writeCsv, writeXlsx: writeXlsx, readXlsx: readXlsx };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RodSheet = api;
})(typeof window !== "undefined" ? window : globalThis);

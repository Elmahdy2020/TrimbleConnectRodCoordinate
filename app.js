/* Rod Coordinates - Trimble Connect 3D Viewer extension.
 * Reads ONLY the objects the user selected or clicked. Never asks for the whole model. */
(function () {
  "use strict";

  var G = window.RodGeometry, B = window.RodBrep, S = window.RodSearch, T = window.RodSheet, CFG = window.ROD_CONFIG;
  var BATCH = 200;
  var ASSEMBLY = 4;                              // HierarchyType.ElementAssembly
  var CHECK = { r: 205, g: 65, b: 0, a: 255 };   // uncertain points are always orange
  var COLORS = { blue: { r: 0, g: 70, b: 190, a: 255 }, red: { r: 205, g: 10, b: 35, a: 255 }, green: { r: 5, g: 125, b: 60, a: 255 }, pink: { r: 236, g: 0, b: 182, a: 255 }, black: { r: 25, g: 30, b: 35, a: 255 } };
  var ACTIVE = { r: 240, g: 115, b: 0, a: 255 }; // the mark that was pressed in the list. Trimble has no call to select a markup
  var OLD_PINK = { r: 205, g: 5, b: 130 };       // up to version 2.1.0. Pink is now Trimble's own markup color
  var FIELDS = ["color", "pointColor", "showText", "showPoint", "keep", "showLevel", "labelDistance", "shiftE", "shiftN", "rotation"];

  var api = null, projectId = "default", settings = pick(CFG);
  var marks = new Map();                         // key -> mark, what this panel lists
  var notices = [];
  var most = 300, typing = 0;                    // rows shown at once; the timer of the search box
  var active = "";                               // key of that mark
  var aim = false;                               // a row was pressed and its mark is about to turn orange
  var ownWork = 0, lastSelection = "";           // when this plugin last touched the view; the selection Trimble told last
  var asleep = new Map();                        // kept points that are not in the view: key -> saved record
  var lost = new Map(), viewerAct = 0, syncTimer = 0, lostTimer = 0;     // marks that left the view; when Trimble itself last reset it
  var mine = new Set(), chosen = new Set();      // markups this plugin takes away itself; markups the user clicked last
  var undo = [];                                 // points just deleted: "Reset model" says only later that it was the one
  var onActive = 0, escTimer = 0;                // when the orange mark itself was clicked last
  var hidden = false;                            // our marks are taken out of the view, the list stays
  var clicking = "";                             // click mode: "rod" or "face". Every click in the model gives a mark
  var picked = [];                               // current selection
  var taps = new Map();                          // the clicks on each object, newest first: selecting a rod already tells its angle
  var trueLength = new Map();                    // per model: is the length in its properties the real one? proven on rods that are certain
  var shapes = new Map();                        // angled rods whose end is known, by size and box size
  var families = [];                             // solved rods: the next one with the same box and angle needs only one click
  var lengths = [];                              // rod lengths proven by the model's own start points
  var fine = new Set();                          // models that gave at least one position finer than a rounded one can be
  var readers = new Map();                       // per model: the file Trimble has open, read in small pieces
  var waiting = new Map(), alike = [], model = null;   // selected rods that still need a click; those like the last one
  var busy = false, queue = Promise.resolve(), selTimer = 0;

  var $ = function (id) { return document.getElementById(id); };
  var ui = { mark: $("mark"), pick: $("pick"), clear: $("clear"), hide: $("hide"), msg: $("message"), notices: $("notices"), list: $("list"), search: $("search"), found: $("found"), more: $("more"), points: $("points"), title: $("pointsTitle"), same: $("same"), face: $("face"), showText: $("showText"), showPoint: $("showPoint"), keep: $("keep"), file: $("file"), csv: $("csv"), xlsx: $("xlsx"), import: $("import"), form: $("form"), formError: $("formError") };

  function pick(o) {
    var r = {};
    FIELDS.forEach(function (f) { if (o && o[f] !== undefined) r[f] = o[f]; });
    return r;
  }
  function say(text, isError) { ui.msg.textContent = text; ui.msg.className = isError ? "error" : ""; }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many || one + "s"); }

  /* One job at a time, so quick taps can never mix two runs. */
  function job(fn) {
    queue = queue.then(function () { busy = true; buttons(); return fn(); })
      .catch(function (e) {
        console.error(e);
        say("Trimble Connect did not finish that. Try again. (" + (e && e.message || e) + ")", true);
      })
      .then(function () { busy = false; ownWork = Date.now(); buttons(); });
    return queue;
  }

  function buttons() {
    if (!api) return;
    var n = countOf(picked);
    ui.mark.disabled = busy || !n;
    ui.mark.textContent = n ? "Mark " + n + " selected" : "Mark selected";
    ui.pick.disabled = busy && clicking !== "rod";
    ui.pick.textContent = clicking === "rod" ? "Stop picking" : "Pick";
    ui.pick.setAttribute("aria-pressed", String(clicking === "rod"));
    ui.face.disabled = busy && clicking !== "face";
    ui.face.textContent = clicking === "face" ? "Stop face" : "Pick face";
    ui.face.setAttribute("aria-pressed", String(clicking === "face"));
    ui.hide.disabled = ui.csv.disabled = ui.xlsx.disabled = busy || !marks.size;
    ui.clear.disabled = busy || !(marks.size || asleep.size);
    ui.showText.disabled = ui.showPoint.disabled = ui.keep.disabled = ui.import.disabled = busy;
    ui.hide.textContent = hidden ? "Show marks" : "Hide marks";
    ui.hide.setAttribute("aria-pressed", String(hidden));
  }

  // ---------- reading the selection ----------

  async function readSelection() {
    var sel = await api.viewer.getSelection();
    return (sel || []).map(function (s) {
      return { modelId: s.modelId, ids: Array.from(new Set(s.objectRuntimeIds || [])) };
    }).filter(function (s) { return s.modelId && s.ids.length; });
  }
  function countOf(sel) { return sel.reduce(function (n, s) { return n + s.ids.length; }, 0); }

  function selectionChanged() {
    clearTimeout(selTimer);
    selTimer = setTimeout(async function () {
      try {
        picked = await readSelection();
        buttons();
      } catch (e) { console.warn(e); }
    }, 120);
  }

  async function setClicking(on) {
    // Trimble's normal mode reports the exact point and face of every tap. Its "picking"
    // tool does not: that one needs a mouse to hover first, so a finger tap gives nothing.
    await api.viewer.activateTool("reset");
    clicking = on;
    say(on === "face" ? "Click a flat face. You get the centre of that face." : on ? "Click a rod or any part. Each click gives its mark." : "Picking is off.");
  }

  function chunks(list, size) {
    var out = [];
    for (var i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
  }

  async function boxesOf(modelId, ids) {
    var parts = await Promise.all(chunks(ids, BATCH).map(function (c) {
      return api.viewer.getObjectBoundingBoxes(modelId, c);
    }));
    var out = new Map();
    parts.forEach(function (p) {
      (p || []).forEach(function (b) { if (b && G.validBox(b.boundingBox)) out.set(b.id, b.boundingBox); });
    });
    if (!fine.has(modelId)) out.forEach(function (b) { if (G.isFine(b)) fine.add(modelId); });
    return out;
  }

  async function childrenOf(modelId, ids) {
    try {
      var kids = await api.viewer.getHierarchyChildren(modelId, ids, ASSEMBLY, true);
      return (kids || []).filter(function (k) { return ids.indexOf(k.id) < 0; });
    } catch (e) { return []; }                   // no assembly data in this model
  }

  /* Name and diameter. Helpful, never required. */
  async function detailsOf(modelId, ids) {
    var out = new Map();
    try {
      (await Promise.all(chunks(ids, BATCH).map(function (c) { return api.viewer.getObjectProperties(modelId, c); }))).forEach(function (list) {
        (list || []).forEach(function (p) { if (p) out.set(p.id, { name: p.product && p.product.name || p.class || "", cls: p.class || "", dia: G.diameterOf(p), len: G.lengthOf(p), pos: p.position }); });
      });
    } catch (e) { console.warn(e); }
    return out;
  }
  function item(modelId, id, box, info) {
    var name = info && info.name || "", dia = info && info.dia || 0, rod = info ? G.isRod(name, info.cls, dia) : undefined;
    return { key: modelId + ":" + id, modelId: modelId, id: id, box: box, name: name, rod: rod, pos: info && info.pos, len: info && info.len || 0, dia: dia };
  }

  /* Normally the user selects single rods. If assembly selection is on in the
   * viewer, one tap selects the whole anchor assembly: then use the rods inside. */
  async function collect(modelId, ids) {
    var wanted = new Map(), missing = 0;
    var found = await Promise.all([boxesOf(modelId, ids), childrenOf(modelId, ids)]);
    var boxes = found[0], opened = new Set();
    if (found[1].length) {
      for (var group of chunks(ids, 20)) {
        await Promise.all(group.map(async function (id) {
          var kids = (await childrenOf(modelId, [id])).filter(function (k) { return !/plate|nut|washer|template/i.test(k.name || ""); });
          if (!kids.length) return;
          (await boxesOf(modelId, kids.map(function (k) { return k.id; }))).forEach(function (box, kid) { wanted.set(kid, box); opened.add(id); });
        }));
      }
    }
    ids.forEach(function (id) {
      if (opened.has(id)) return;
      if (boxes.has(id)) wanted.set(id, boxes.get(id)); else missing++;
    });
    var info = await detailsOf(modelId, Array.from(wanted.keys()));
    return { missing: missing, items: Array.from(wanted, function (w) { return item(modelId, w[0], w[1], info.get(w[0])); }) };
  }

  /* Far from 0,0 a badly stored model has every position rounded, by up to 250 mm at site coordinates. A part
   * drawn on round numbers looks the same. So look for proof: another part near it with a finer position, or
   * the model file that puts this part at exactly this place. True: no proof, and then no number is written. */
  async function isRough(it) {
    if (!it.box || it.exact || fine.has(it.modelId) || !G.roundingStep([it.box])) return false;
    var near = [], got = null;
    for (var k = 1; k <= 60; k++) { near.push(it.id + k); if (it.id > k) near.push(it.id - k); }
    try { await boxesOf(it.modelId, near); } catch (e) { console.warn(e); }
    if (fine.has(it.modelId)) return false;
    try {
      var file = await readerOf(it.modelId);
      if (file) got = await B.placed(file, it, null);
      if (file && !got) {
        var spec = (await api.viewer.getModels("loaded") || []).find(function (m) { return m.id === it.modelId; }), move = B.moveOf(spec && spec.placement);
        if (move) got = await B.placed(file, it, move);
      }
    } catch (e) { console.warn(e); }
    return !got;
  }
  var ROUGH = "Trimble Connect gives only a rounded position for that part, so no number was written.";

  // ---------- the real shape ----------

  function readerOf(modelId) {
    if (!readers.has(modelId)) readers.set(modelId, (async function () {
      try {
        var late = new Promise(function (_, no) { setTimeout(function () { no(new Error("no answer")); }, 20000); });
        var got = await Promise.race([api.viewer.getLoadedModel(modelId), late]);
        return await B.open(got && got.blob);
      } catch (e) {
        console.warn("Rod Coordinates: the shape of this model is not available.", e);
        setTimeout(function () { readers.delete(modelId); }, 15000);          // try again later
        return null;
      }
    })());
    return readers.get(modelId);
  }

  /* The real rods in these objects, and only these: object key -> list of rods. An object is left
   * out when its shape cannot be read or does not fill its box exactly. */
  async function shapesOf(items) {
    var out = new Map(), models = new Map();
    items.forEach(function (it) { if (it.rod !== false) { if (!models.has(it.modelId)) models.set(it.modelId, []); models.get(it.modelId).push(it); } });
    for (var pair of models) {
      var file = await readerOf(pair[0]), list = pair[1];
      if (!file) { out.failed = true; continue; }
      var got = await B.rods(file, list, null), moved = list.filter(function (it, i) { return got[i].error === "box differs"; });
      if (moved.length) try {                    // the model may have been moved in the project
        var spec = (await api.viewer.getModels("loaded") || []).find(function (m) { return m.id === pair[0]; }), move = B.moveOf(spec && spec.placement);
        if (move) (await B.rods(file, moved, move)).forEach(function (g, i) { got[list.indexOf(moved[i])] = g; });
      } catch (e) { console.warn(e); }
      list.forEach(function (it, i) {
        var rods = got[i].rods;
        if (!rods) { console.info("Rod Coordinates: " + (it.name || it.id) + ": " + got[i].error); return; }
        if (it.rod || rods.every(function (r) { return r.ends.every(function (e) { return e.r <= 0.075 && r.size >= 8 * e.r; }); })) out.set(it.key, rods);
      });
    }
    return out;
  }
  function markAtEnd(it, rods, k, end, chosen) {
    var rod = rods[k], u = B.isU(rod), second = u && rod.ends.indexOf(end) === 1;
    return Object.assign({}, it, {
      key: it.key + (rods.length > 1 ? "#" + (k + 1) : "") + (second ? "#b" : ""),
      name: (it.name || "Object " + it.id) + (rods.length > 1 ? " (" + (k + 1) + ")" : "") + (u ? second ? " end 2" : " end 1" : ""),
      tip: end.tip, dir: end.dir, wide: 2 * end.r, axis: null, exact: true, ends: rod.ends.length === 2 && !u ? rod.ends : null,
      straight: rods.length === 1 && B.straight(rod), status: "ok", face: "", chosen: chosen,
      reason: !chosen && Math.abs(end.dir.z) < 0.2 && B.straight(rod) ? "Marked the end nearest to you." : ""
    });
  }
  /* The marks for one selected object. A rod whose shape does not say which end is outside waits for a click. */
  function marksFrom(it, rods, eye) {
    var out = [];
    rods.forEach(function (rod, k) {
      var ends = B.outer(rod, eye, null);
      if (!ends && taps.has(it.key)) ends = rod.ends.filter(function (e) { return e === B.clickedEnd(rod, taps.get(it.key)[0]); });
      if (ends && ends.length) ends.forEach(function (e) { out.push(markAtEnd(it, rods, k, e, false)); });
      else out.push(Object.assign(markAtEnd(it, rods, k, rod.ends[0], false), { status: "hold", reason: "" }));
    });
    return out;
  }
  /* The mark for one click, or null: then the click has to be on the end face. */
  function markFromClick(it, rods, d) {
    var p = d.position, big = { x: p.x / 1000, y: p.y / 1000, z: p.z / 1000 };
    if (B.distance(big, rods[0]) < B.distance(p, rods[0]) && B.distance(big, rods[0]) < 1) p = big;           // a click given in mm
    var hit = { position: p, normal: d.normal }, end = null, k = rods.findIndex(function (r) { return end = B.clickedEnd(r, hit); });
    if (k < 0) {
      k = rods.reduce(function (a, r, i) { return B.distance(p, r) < B.distance(p, rods[a]) ? i : a; }, 0);
      end = (B.outer(rods[k], null, hit) || []).slice().sort(function (a, b) { return G.distance(a.tip, p) - G.distance(b.tip, p); })[0];
    }
    return end ? markAtEnd(it, rods, k, end, true) : null;
  }

  /* The view the user has now. The panel is as high as the 3D view beside it. */
  async function viewNow(list) {
    var v = { high: window.innerHeight, rows: (settings.showLevel ? 3 : 2) + (list.some(function (m) { return m.status !== "ok"; }) ? 1 : 0) };
    try { v.cam = await api.viewer.getCamera(); } catch (e) { console.warn(e); }
    return v;
  }
  /* Where the user looks from, to know which end of a wall rod is outside. */
  async function eyePoint() {
    try {
      var c = await api.viewer.getCamera(), p = c && c.position;
      return p && [p.x, p.y, p.z].every(Number.isFinite) ? p : null;
    } catch (e) { return null; }
  }

  // ---------- writing marks ----------

  function point(p) { return { positionX: p.x * 1000, positionY: p.y * 1000, positionZ: p.z * 1000 }; }  // markups use mm

  async function removeIds(ids) {
    ids = ids.filter(function (id) { return id !== undefined && id !== null; });
    if (!ids.length) return;
    ids.forEach(function (id) { mine.add(id); });
    try { await api.markup.removeMarkups(ids); }
    catch (e) {                                  // one was already deleted by hand: remove the rest singly
      for (var id of ids) { try { await api.markup.removeMarkups([id]); } catch (e2) { console.warn(e2); } }
    }
  }

  function place(p) { return { positionX: p.positionX, positionY: p.positionY, positionZ: p.positionZ }; }
  /* The text may have been moved by hand. Keep it there when a mark is drawn again. */
  async function readEnds() {
    try {
      var at = new Map((await api.markup.getTextMarkups() || []).map(function (t) { return [t.id, t.end]; }));
      marks.forEach(function (m) { var e = at.get(m.text); if (e) m.end = place(e); });
    } catch (e) { console.warn(e); }
  }
  function idsOf(m) { return [m.text, m.dot]; }      // ids of the text and of the point in the view
  function keepText(m, before) {                 // same point as before: the text stays where it is
    if (before && before.end && ["x", "y", "z"].every(function (a) { return Math.abs(before.tip[a] - m.tip[a]) < 0.0005; })) { m.end = before.end; m.auto = before.auto; }
  }

  /* Texts stand left and right of their group, so they do not cover each other. A rod picked later
   * joins the group of the marks near it, and those are laid out again with it. Texts the
   * user moved by hand stay. Returns the older marks whose text has to move. */
  async function layOut(list) {
    var free = list.filter(function (m) { return !m.end; }), near = [];
    if (!free.length) return near;
    var mine = new Set(list.map(function (m) { return m.key; }));
    for (var i = 0, from = free.slice(); i < from.length; i++) marks.forEach(function (o) {
      if (near.length >= 40 || mine.has(o.key) || o.text == null || G.distance(o.tip, from[i].tip) > 1.5) return;   // 40 keeps every click quick
      mine.add(o.key); near.push(o); from.push(o);
    });
    if (near.length) await readEnds();
    var all = free.concat(near);
    var labels = G.labelPoints(all.map(function (m) { return m.tip; }), settings.labelDistance, all.map(function (m) { return m.dir; }), await viewNow(all));
    return all.filter(function (m, i) {
      var to = point(labels[i]), byHand = m.end && (!m.auto || far(m.end, m.auto) > 1);
      if (byHand || (m.end && far(m.end, to) < 1)) return false;
      m.end = m.auto = to;
      return i >= free.length;
    });
  }
  function far(a, b) { return Math.hypot(a.positionX - b.positionX, a.positionY - b.positionY, a.positionZ - b.positionZ); }

  async function add(call, list, make) {         // in batches, so a big list never blocks the viewer
    var out = [];
    for (var part of chunks(list, BATCH)) {
      out = out.concat(await api.markup[call](part.map(make)) || []);
      if (list.length > BATCH) say("Placing… " + Math.min(out.length, list.length) + " of " + list.length);
    }
    return out.map(function (a) { return a && a.id; });
  }
  function colorOf(m, field) { return m.key === active ? ACTIVE : m.status === "ok" ? COLORS[settings[field]] : CHECK; }

  async function draw(list) {
    if (!list.length) return;
    var old = [], loose = Array.from(marks.values()).filter(function (o) { return /^(in|old):/.test(o.key); });
    // An imported point at the same place as a marked rod: one mark is enough, with the rod's name.
    if (loose.length) list.forEach(function (m) {
      if (!/^(in|old):/.test(m.key)) loose.forEach(function (o) {
        if (!marks.has(o.key) || !samePlace(o.tip, m.tip)) return;
        marks.delete(o.key); old.push(o.text, o.dot);
        if (!m.end) { m.end = o.end; m.auto = o.auto; }
      });
    });
    var near = settings.showText ? await layOut(list) : [], both = list.concat(near);
    // One text markup per rod: its own line runs from the rod point (start) to the text (end).
    var texts = settings.showText ? await add("addTextMarkup", both, function (m) {
      return { text: G.markText(m, settings), start: point(m.tip), end: m.end, color: colorOf(m, "color") };
    }) : [];
    var dots = settings.showPoint ? await add("addSinglePointMarkups", list, function (m) { return { start: point(m.tip), color: colorOf(m, "pointColor") }; }) : [];
    // New marks are in. Now take away earlier marks of the same rods.
    both.forEach(function (m, i) { old.push(m.text); m.text = texts[i]; });
    list.forEach(function (m, i) { old.push(m.dot); m.dot = dots[i]; });
    await removeIds(old);
    save();                                      // the marks have new numbers: adopt() knows ours by them
  }

  function faceKey(m) { return m.modelId + ":" + m.id + ":" + ["x", "y", "z"].map(function (a) { return Math.round(m.dir[a] * 50); }).join(); }

  async function markSelection() {
    await activate(null);
    picked = await readSelection();
    var sel = picked, count = countOf(sel);
    if (!count) { say("Select parts and press Mark selected, or press Pick and click them."); return; }
    if (count > CFG.maxObjects) {
      say(plural(count, "object") + " selected. Select " + CFG.maxObjects + " or fewer and try again.", true);
      return;
    }
    say("Reading " + plural(count, "object") + "…");
    var got = await Promise.all([eyePoint(), Promise.all(sel.map(function (s) { return collect(s.modelId, s.ids); }))]);
    var eye = got[0], parts = got[1];
    var items = [], missing = 0;
    parts.forEach(function (p) { items = items.concat(p.items); missing += p.missing; });
    if (!CFG.allParts) {
      var others = items.length;
      items = items.filter(function (it) { return it.rod !== false; });
      if (others && !items.length) { say("No rods in this selection."); return; }
    }
    if (!items.length) { say("Trimble Connect gave no position for this selection. Select the part itself and try again.", true); return; }

    // First the real shape of each selected rod. Only what is left goes by its box.
    var real = await shapesOf(items), exact = [];
    items.forEach(function (it) { if (real.has(it.key)) exact = exact.concat(marksFrom(it, real.get(it.key), eye)); });
    var res = G.analyse(items, eye, lengths), dropped = new Set(real.keys());
    res.marks.forEach(function (m) { dropped.delete(m.key); });
    res.joined -= dropped.size;                  // a real rod is never part of another one
    var list = res.marks.filter(function (m) { return !real.has(m.key); }).map(function (m) {
      if (m.rod && m.axis && m.status === "ok") learnLength(m, m.box.max[m.axis] - m.box.min[m.axis]);
      return m;
    }).map(function (m) {
      var tap = (taps.get(m.key) || [])[0], hit = tap && m.rod !== false && m.status !== "ok" ? hitOf(m, tap) : null;
      if (hit && hit.tip && hit.status === "ok") m = markOf(m, hit);
      if (m.status !== "ok" || (m.top && !CFG.allParts)) { m.top = false; m.status = "hold"; }    // not proven: no number
      if (m.top && !m.chosen) { m.key = faceKey(m); m.face = "top"; }   // one object can have a mark on each face
      return m;
    }).concat(exact), rough = 0;
    for (var i = 0; i < list.length; i++) if (list[i].status !== "hold" && await isRough(list[i])) { list[i].status = "rough"; rough++; }
    list = list.filter(function (m) { return m.status !== "rough"; }).map(function (m) {
      var before = marks.get(m.key);
      if (!before) return m;
      if (before.chosen && before.box && G.sameShape(before.box, m.box)) return before;   // keep the end the user picked
      m.text = before.text; m.dot = before.dot; keepText(m, before);
      return m;
    });
    var good = list.filter(function (m) { return m.status !== "hold"; });
    var held = list.filter(function (m) { return m.status === "hold"; });
    if (good.length) await setHidden(false);
    await draw(good);
    var stale = [];
    held.forEach(function (m) { if (marks.delete(m.key)) stale = stale.concat(idsOf(m)); m.text = m.dot = null; });
    await removeIds(stale);

    front(good);
    save();
    waiting = new Map(held.map(function (m) { return [m.key, m]; }));
    offerSame(null);
    setNotices(list);
    render();
    var bits = good.length ? [plural(good.length, "mark") + " placed."] : [];
    if (held.length) bits.push(plural(held.length, "rod") + (held.length === 1 ? " needs" : " need") + " a click: press Pick and click the round end." + (real.failed ? " Trimble Connect did not give the shape of this model." : ""));
    if (res.joined) bits.push(plural(res.joined, "nut or plate", "nuts or plates") + " joined to the rod.");
    if (missing) bits.push(plural(missing, "object") + " had no position.");
    if (rough) bits.push(rough === 1 ? ROUGH : "Trimble Connect gives only rounded positions for " + rough + " parts, so no numbers were written for them.");
    say(bits.join(" "), missing + rough > 0);
  }

  function setNotices(list) {
    notices = [];
    var shifted = settings.shiftE || settings.shiftN || settings.rotation;
    var far = Math.max.apply(null, list.map(function (m) { return Math.max(Math.abs(m.tip.x), Math.abs(m.tip.y)); }));
    if (!shifted && far < 10000) notices.push("These are small numbers. Check one known point: the model may use local coordinates, not the site grid.");
    if (shifted) notices.push("Site grid shift is on for this project. See Settings." + (settings.showPoint ? " Trimble's own points show the numbers without the shift." : ""));
  }

  // ---------- click anything: exact at any angle ----------

  async function clicked(data) {
    var d = Array.isArray(data) ? data[0] : data;
    if (!clicking || !d) return;
    await activate(null);
    if (!d.modelId || !(d.objectRuntimeId >= 0)) { say("Nothing there. Click a rod or a part."); return; }
    var modelId = d.modelId, it = null, hit = null;
    async function load(ids) {
      var got = await Promise.all([boxesOf(modelId, ids).catch(function () { return new Map(); }), detailsOf(modelId, ids)]);
      return Array.from(got[0], function (b) { return item(modelId, b[0], b[1], got[1].get(b[0])); });
    }
    it = (await load([d.objectRuntimeId]))[0];
    if (!it || !it.rod) {                        // the viewer may name the assembly, not the rod in it
      var kids = (await childrenOf(modelId, [d.objectRuntimeId])).map(function (k) { return k.id; });
      var best = Infinity, room = Infinity, part = null;
      if (kids.length) (await load(kids)).forEach(function (k) {
        var h = k.rod ? G.tapEnd(k.box, d.position, d.normal, k.dia) : { error: true }, r = G.roomAt(k.box, d.position);
        if (!h.error && h.miss < best) { best = h.miss; it = k; }
        if (r < room) { room = r; part = k; }
      });
      if (best === Infinity && part) it = part;  // the smallest part of the assembly at that point
    }
    if (!it) { say("Nothing to mark there. Click a rod or a part."); return; }
    if (!it.rod && /nut|washer/i.test(it.name)) { say("That is the nut. Click the rod."); return; }
    if (!CFG.allParts && it.rod === false) { say("That is not a rod. Click a rod."); return; }
    var rods = (await shapesOf([it])).get(it.key);
    if (clicking === "face") return faceClicked(it, d, rods);
    var m = rods ? markFromClick(it, rods, d) : null;
    if (rods && !m) { say("Click the flat end of this rod that you want."); return; }
    if (!m) hit = hitOf(it, d);
    if (hit && (!hit.tip || hit.status !== "ok")) { say(hit.ask || "Click the round end of this rod. Its side is not enough here."); return; }   // not proven: no number
    if (!m && await isRough(it)) { say(ROUGH, true); return; }
    await setHidden(false);                      // a new mark shows all marks again
    if (hit) m = markOf(it, hit);
    if (hit && hit.face) m.key = faceKey(m);
    await placeOne(m);
    waiting.delete(m.key);
    offerSame(m);
    say(waiting.size ? "Marked. " + waiting.size + " still to click." : "Marked. Click the next one.");
  }
  async function placeOne(m) {
    var before = marks.get(m.key);
    if (before) { m.text = before.text; m.dot = before.dot; keepText(m, before); }
    await draw([m]);
    front([m]);
    save();
    setNotices([m]);
    render();
  }

  /* The user's own way out when a rod is missed or its point is wrong: the centre of the clicked
   * face. For a rod it takes the place of the rod's mark. The list says so when it is not proven. */
  async function faceClicked(it, d, rods) {
    if (!d.normal) { say("Trimble Connect did not say which face that is. Click it again."); return; }
    if (rods && rods.some(function (r) { return B.clickedEnd(r, d); })) {
      var real = markFromClick(it, rods, d);
      await setHidden(false);
      await placeOne(real);
      waiting.delete(real.key);
      say("Marked. Click the next face.");
      return;
    }
    var end = it.rod !== false && G.clickPoint(it.box, d.position, d.normal, true, it.dia, it.len), hit = null, sure = false;
    if (end && end.tip) { hit = hitOf(it, d); sure = hit.status === "ok"; if (!sure) hit = end; }
    else if (it.rod) { say("That is the side of the rod. Click its flat end."); return; }
    else { hit = G.faceCentre(it.box, d.position, d.normal, false); sure = hit.status === "ok"; }
    var m = markOf(it, { tip: hit.tip, dir: hit.dir, straight: false, face: sure ? (it.rod ? "" : hit.face) : "face centre", status: "ok",
      reason: sure ? "" : "You picked this face yourself. It is its exact centre only if the part is a plain rod, box or plate. Measure it once to be sure." });
    if (!it.rod) m.key = faceKey(m);
    if (await isRough(m)) { say(ROUGH, true); return; }
    await setHidden(false);
    await placeOne(m);
    waiting.delete(it.key);
    say(sure ? "Marked. Click the next face." : "Marked the centre of that face. The plugin cannot prove this one, so measure it once.");
  }

  /* What one click on this rod tells: its end if the end was clicked, or worked out from the side. */
  function hitOf(it, d) {
    if (it.rod === false || (!it.rod && !G.maybeRod(it.box, d.position, d.normal))) {
      return Object.assign(G.topOf(it.box), { face: "top", status: "ok", reason: "" });
    }
    var hit = G.clickPoint(it.box, d.position, d.normal, true, it.dia, it.len);
    var shape = it.dia + ["x", "y", "z"].map(function (a) { return "|" + Math.round((it.box.max[a] - it.box.min[a]) * 1000); }).join("");
    if (hit.tip) {
      if (hit.straight && hit.status === "ok" && !hit.face) {
        shapes.set(shape, { box: it.box, tip: hit.tip, dia: it.dia });
        lengths.push({ length: 2 * G.halfOf(it.box, hit.tip), dia: it.dia });
        learnLength(it, 2 * G.halfOf(it.box, hit.tip));
        families.unshift(G.learn(it.box, hit.tip, hit.dir, it.dia));
      }
      if (hit.status === "ok") return hit;
      var like = G.byFamily(it.box, d.position, d.normal, it.dia, families);     // same rod, same angle, solved before
      if (like) return { tip: like.tip, dir: like.dir, straight: false, status: "ok", reason: "" };
    }
    // The end is clicked but its centre is not proven: clicks around the side give the axis itself.
    var all = taps.get(it.key) || [], end = hit.tip && d.normal ? d : all.filter(function (t) {
      return G.clickPoint(it.box, t.position, t.normal, true, it.dia, it.len).tip && Math.abs(t.normal.x * d.normal.x + t.normal.y * d.normal.y + t.normal.z * d.normal.z) < 0.0005;
    })[0];
    if (end) {
      var made = G.fromTaps(end, all.concat(d), it.dia);
      if (made.tip) {
        families.unshift(G.learn(it.box, made.tip, made.dir, it.dia));
        return { tip: made.tip, dir: made.dir, straight: false, status: "ok", reason: "" };
      }
      return { status: "check", ask: made.wrong ? "Those clicks do not fit one rod. Click the round end again, then its bare side, not the nut." :
        "This rod has a nut or no size. Click " + made.need + " more " + (made.need === 1 ? "spot" : "different spots") + " around its side." };
    }
    if (hit.tip) return hit;
    var ax = G.axisFrom(it.box, it.pos, it.dia, lengths, it.len);
    var side = ax ? G.nearEnd(it.box, ax, d.position) :
      G.likeKnown(it.box, d.position, d.normal, it.dia, shapes.get(shape)) || trueLength.get(it.modelId) && G.solveSide(it.box, d.position, d.normal, it.dia, it.len, it.name);
    if (!side || side.off) return { status: "check" };
    return { tip: side.tip, dir: side.dir, straight: !side.bent, status: "ok", reason: "" };
  }
  function learnLength(it, real) {
    if (!it.len) return;
    if (Math.abs(it.len - real) > 0.0005) trueLength.set(it.modelId, false);
    else if (!trueLength.has(it.modelId)) trueLength.set(it.modelId, true);
  }
  function markOf(it, hit) {
    return G.setEnd(Object.assign(it, { status: hit.status, reason: hit.reason, straight: hit.straight, face: hit.face, chosen: true }), hit);
  }

  /* One click can serve all waiting rods that point the same way. The user decides. */
  function offerSame(m) {
    model = m;
    alike = m && m.straight && m.status === "ok" ? G.sameWay(m, Array.from(waiting.values()).filter(function (o) { return !o.exact; })) : [];
    ui.same.hidden = !alike.length;
    ui.same.textContent = "Mark " + alike.length + " more at this angle";
  }
  async function markSame() {
    var list = alike.map(function (o) { return G.setEnd(Object.assign({}, o, { status: "ok", reason: "", straight: true, chosen: true }), G.moveEnd(model, o)); });
    await setHidden(false);
    await draw(list);
    list.forEach(function (m) { waiting.delete(m.key); });
    front(list);
    save();
    offerSame(null);
    render();
    say(plural(list.length, "mark") + " placed." + (waiting.size ? " " + waiting.size + " still to click." : ""));
  }

  async function switchEnd(m) {
    if (marks.get(m.key) !== m || !(m.straight || m.ends)) return;
    await setHidden(false);
    var n = G.setEnd(Object.assign({}, m, { chosen: true, reason: "", end: null }), m.ends ? m.ends.find(function (e) { return e.tip !== m.tip; }) : G.otherEnd(m));
    await draw([n]);
    marks.set(n.key, n);
    save();
    render();
    say("Moved to the other end.");
  }

  function front(list) {                         // newest on top
    var next = new Map(list.map(function (m) { return [m.key, m]; }));
    marks.forEach(function (m, k) { if (!next.has(k)) next.set(k, m); });
    marks = next;
  }

  // ---------- list ----------

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function nameOf(m) { return (m.name || "Object " + m.id) + (m.face ? ", " + m.face : ""); }

  /* What the list shows of a point: whole mm in site coordinates. */
  function shown(m) {
    var c = G.toSite(m.tip, settings), p = { name: nameOf(m), e: G.whole(c.e), n: G.whole(c.n) };
    if (settings.showLevel && !m.noLevel) p.z = G.whole(c.z);
    return p;
  }

  function render() {
    ui.notices.replaceChildren.apply(ui.notices, notices.concat(sleepers()).map(function (t) { return el("p", "notice", t); }));
    ui.points.hidden = !marks.size;
    ui.title.textContent = "Points (" + marks.size + ")";
    rows();
    buttons();
  }

  /* Rows are built only while the list is open, and a part at a time: a site can have thousands. */
  function rows() {
    if (!ui.points.open) { ui.list.replaceChildren(); ui.more.hidden = true; return; }
    var fits = S.make(ui.search.value), all = Array.from(marks.values(), function (m) { return { m: m, p: shown(m) }; });
    var list = fits ? all.filter(function (r) { return fits(r.p); }) : all;
    ui.found.textContent = !fits ? "" : list.length ? list.length + " of " + all.length + " found" : "Nothing found. Try a part of the name or of a number.";
    ui.list.replaceChildren.apply(ui.list, list.slice(0, most).map(function (r) { return rowOf(r.m, r.p); }));
    ui.more.hidden = list.length <= most;
    ui.more.textContent = "Show more (" + (list.length - most) + " left)";
  }
  function rowOf(m, p) {
    var li = el("li", m.status + (m.key === active ? " active" : "")), row = el("button", "row");
    li.dataset.key = m.key;
    row.type = "button";
    row.title = "Zoom to this point";
    row.append(el("span", "name", p.name));
    ["e", "n", "z"].forEach(function (a) {
      if (p[a] === undefined) return;
      var line = el("span", "coord");
      line.append(el("span", "", a.toUpperCase()), document.createTextNode(p[a]));
      row.append(line);
    });
    row.addEventListener("click", function () { zoomTo(m); });
    li.append(row);
    if (m.reason) li.append(el("p", "why", m.reason));
    if ((m.ends || (m.straight && m.box)) && Math.abs(m.dir.z) < 0.7) {
      var b = el("button", "switch", "Switch end");
      b.type = "button";
      b.addEventListener("click", function () { job(function () { return switchEnd(m); }); });
      li.append(b);
    }
    return li;
  }

  async function setView(cam, now) {             // move the camera, keep its projection
    var c = now || await api.viewer.getCamera();
    if (c && c.projectionType) cam.projectionType = c.projectionType;
    if (c && c.fieldOfView) cam.fieldOfView = c.fieldOfView;
    await api.viewer.setCamera(cam);
  }

  /* Fitting the object would centre on the middle of the rod, which is buried in the
   * concrete. So aim the camera at the marked point itself. */
  async function zoomTo(m) {
    aim = true;
    try {
      var c = null;
      try { c = await api.viewer.getCamera(); } catch (e) { console.warn(e); }
      var wide = m.wide || m.dia, near = wide ? Math.max(0.3, Math.min(0.9, 14 * wide)) : m.face ? 1.2 : 0.6;     // a rod end fills a good part of the view
      await setView(G.viewOf(m.tip, m.dir, c, near), c);
      ownWork = Date.now();
    } catch (e) { console.warn(e); say("Could not zoom to that point. Try again.", true); }
    job(function () { return activate(m); });
  }

  /* Shows which mark was pressed: its text and point turn orange and come to the front, and the
   * one before gets its own color back. Nothing moves, and hidden marks stay hidden. */
  function release() { if (active || aim) job(function () { return activate(null); }); }     // clicked elsewhere, or Esc
  async function activate(m) {
    aim = false;
    var before = marks.get(active), key = m && marks.has(m.key) ? m.key : "";
    if (key === active) return;
    active = key;
    Array.from(ui.list.children).forEach(function (li) { li.classList.toggle("active", li.dataset.key === active); });
    if (hidden || !(settings.showText || settings.showPoint)) return;
    var list = [before, marks.get(key)].filter(Boolean);
    if (!list.length) return;
    await readEnds();                            // a text moved by hand stays there
    await draw(list);
    save();
  }

  /* Trimble has no "invisible" for markups, so hiding takes ours out of the view and
   * showing draws them again at the same points. Other people's markups are not touched. */
  async function setHidden(on) {
    if (on === hidden) return;
    if (on) {
      await readEnds();
      var ids = [];
      marks.forEach(function (m) { ids = ids.concat(idsOf(m)); m.text = m.dot = null; });
      hidden = true;
      await removeIds(ids);
    } else {
      await draw(Array.from(marks.values()));
      hidden = false;
    }
    save();
    render();
    say(on ? "Marks hidden. The list stays here." : "Marks shown.");
  }

  async function clearAll() {
    if (!marks.size && asleep.size) {            // only kept points are left that cannot be shown now
      var n = asleep.size;
      asleep.clear(); save(); render();
      say(plural(n, "kept point") + " deleted.");
      return;
    }
    var ids = [];
    marks.forEach(function (m) { ids = ids.concat(idsOf(m)); });
    await removeIds(ids);
    hidden = false;
    active = "";
    marks.clear(); waiting.clear(); offerSame(null); notices = [];
    save();
    render();
    say("Marks cleared." + (asleep.size ? " Press Clear marks again to delete the kept points that are not shown." : ""));
  }

  /* Marks survive in the view when the panel is closed, but not a page refresh or "Reset model".
   * So every point is kept on this device, and comes back until the user deletes it. */
  function pointsKey() { return "rod-points:" + projectId; }
  function hiddenKey() { return "rod-hidden:" + projectId; }
  function xyz(p) { return [p.x, p.y, p.z]; }
  function vec(a) { return { x: a[0], y: a[1], z: a[2] }; }
  function record(m) {
    var e = m.end;
    return { k: m.key, n: m.name || "", f: m.face || "", w: m.reason || "", t: xyz(m.tip), d: xyz(m.dir), l: m.noLevel ? 1 : 0, i: m.id, p: m.dot == null ? -1 : m.dot, s: m.wide || m.dia || 0,
      o: m.modelId || "", b: m.box ? xyz(m.box.min).concat(xyz(m.box.max)) : 0, x: e ? [e.positionX, e.positionY, e.positionZ] : 0, a: e && m.auto && far(e, m.auto) <= 1 ? 1 : 0,
      c: m.chosen ? 1 : 0, y: m.straight ? 1 : 0, e: m.ends ? m.ends.map(function (q) { return [xyz(q.tip), xyz(q.dir)]; }) : 0, u: m.status === "ok" ? 0 : 1 };
  }
  function records() {
    marks.forEach(function (m, k) { asleep.delete(k); });      // marked again: the new one counts
    return Array.from(marks.values(), record).concat(settings.keep ? Array.from(asleep.values()) : []);
  }
  function save() {
    try {
      localStorage.setItem(pointsKey(), JSON.stringify(records()));
      if (hidden && settings.keep && marks.size) localStorage.setItem(hiddenKey(), "1"); else localStorage.removeItem(hiddenKey());
    } catch (e) { console.warn(e); }             // storage blocked: nothing is kept
  }
  function fromRecord(r) {
    var tip = vec(r.t), dir = vec(r.d), ends = r.e ? r.e.map(function (q) { return { tip: vec(q[0]), dir: vec(q[1]) }; }) : null;
    var here = ends && ends.find(function (q) { return samePlace(q.tip, tip); });
    if (here) tip = here.tip; else ends = null;
    var end = r.x ? { positionX: r.x[0], positionY: r.x[1], positionZ: r.x[2] } : null;
    return { key: r.k, modelId: r.o || (/^(in|old):/.test(r.k) ? "" : r.k.split(":")[0]), id: r.i, name: r.n, face: r.f, reason: r.w, noLevel: !!r.l, wide: r.s || 0, tip: tip, dir: dir,
      box: r.b ? { min: vec(r.b.slice(0, 3)), max: vec(r.b.slice(3)) } : undefined, end: end, auto: r.a ? end : null, chosen: !!r.c, straight: !!r.y, ends: ends, status: "ok" };
  }
  function sameBox(a, b) { return samePlace(a.min, b.min) && samePlace(a.max, b.max); }

  /* Brings kept points back into the view. A point of a model is shown only when that model is open and
   * its part still has exactly the same box: then the saved end is still the right one. Reads only those parts. */
  async function wake() {
    if (!settings.keep || !asleep.size) return;
    var list = [], byModel = new Map(), open = new Set((await api.viewer.getModels("loaded") || []).map(function (m) { return m.id; }));
    asleep.forEach(function (r, k) {
      var m = fromRecord(r);
      if (/^in:/.test(k)) { list.push(m); return; }            // imported numbers do not depend on a model
      if (r.u || !m.box || /^old:/.test(k)) { asleep.delete(k); return; }       // cannot be proven
      r.away = !open.has(m.modelId); r.other = r.away && open.size > 0;
      if (r.away) return;
      if (!byModel.has(m.modelId)) byModel.set(m.modelId, []);
      byModel.get(m.modelId).push(m);
    });
    for (var pair of byModel) {
      var now = null;
      try { now = await boxesOf(pair[0], Array.from(new Set(pair[1].map(function (m) { return m.id; })))); } catch (e) { console.warn(e); }
      pair[1].forEach(function (m) {
        var r = asleep.get(m.key), box = now && now.get(m.id);
        if (!now || !now.size) r.away = true;                  // the model is not ready yet
        else if (box && sameBox(box, m.box)) list.push(m);
        else r.changed = true;
      });
    }
    if (!list.length) return;
    if (!hidden) await draw(list);
    list.forEach(function (m) { asleep.delete(m.key); marks.set(m.key, m); });
    say(plural(list.length, "kept point") + (list.length === 1 ? " is" : " are") + " back.");
  }
  function sleepers() {
    var away = 0, changed = 0, out = [];
    asleep.forEach(function (r) { if (r.changed) changed++; else if (r.other) away++; });
    if (changed) out.push(plural(changed, "kept point") + (changed === 1 ? " is" : " are") + " not shown: the part has changed in the model. Mark it again.");
    if (away) out.push(plural(away, "kept point") + (away === 1 ? " is" : " are") + " not shown: the model is not open, or it has a new version.");
    return out;
  }

  /* Makes the view and the list agree with what is kept: at the start, and after Trimble cleared the view. */
  async function resync(known) {
    if (lost.size && byHand()) await deleted();  // deleted a moment ago
    known = known || records();
    lost.clear();
    active = ""; aim = false;
    marks = new Map();
    asleep = new Map(settings.keep ? known.map(function (r) { delete r.away; delete r.other; delete r.changed; return [r.k, r]; }) : []);
    await adopt(known);
    try { await wake(); } catch (e) { console.warn(e); }
    var at = new Map(known.map(function (r, i) { return [r.k, i]; }));
    marks = new Map(Array.from(marks).sort(function (a, b) { return (at.has(a[0]) ? at.get(a[0]) : -1) - (at.has(b[0]) ? at.get(b[0]) : -1); }));
    save();
    render();
  }
  function viewerDid() {                   // Trimble reset the view, opened another view, or opened or closed a model
    viewerAct = Date.now();
    if (!settings.keep || !(marks.size || asleep.size)) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { job(function () { return resync(); }); }, 700);
  }
  function samePlace(a, b) { return Math.abs(a.x - b.x) <= 0.0006 && Math.abs(a.y - b.y) <= 0.0006 && Math.abs(a.z - b.z) <= 0.0006; }
  async function adopt(known) {
    var got = await Promise.all([api.markup.getTextMarkups(), api.markup.getArrowMarkups(), api.markup.getSinglePointMarkups ? api.markup.getSinglePointMarkups() : []]);
    var arrows = got[1] || [], spare = [], change = [], n = 0;
    function same(a, b) {
      return a && b && ["positionX", "positionY", "positionZ"].every(function (k) { return Math.abs(a[k] - b[k]) <= 1; });
    }
    function ours(c) {                           // a note typed by hand in the same format is not ours
      return !!c && Object.values(COLORS).concat(CHECK, OLD_PINK, ACTIVE).some(function (o) { return Math.abs(o.r - c.r) + Math.abs(o.g - c.g) + Math.abs(o.b - c.b) <= 6; });
    }
    function isActive(c) { return !!c && Math.abs(ACTIVE.r - c.r) + Math.abs(ACTIVE.g - c.g) + Math.abs(ACTIVE.b - c.b) <= 6; }
    function markAt(start, make) {
      var tip = { x: start.positionX / 1000, y: start.positionY / 1000, z: start.positionZ / 1000 };
      var m = Array.from(marks.values()).find(function (o) { return samePlace(o.tip, tip); });
      if (m || !make) return m;
      var k = known.find(function (r) { return samePlace({ x: r.t[0], y: r.t[1], z: r.t[2] }, tip); });
      m = k ? fromRecord(k) : { key: "old:" + [tip.x, tip.y, tip.z].join(), id: 0, name: "Point " + ++n, face: "", reason: "", noLevel: false, wide: 0, tip: tip, dir: { x: 0, y: 0, z: 1 }, status: "ok", chosen: false };
      marks.set(m.key, m); asleep.delete(m.key);
      return m;
    }
    (got[0] || []).forEach(function (t) {
      if (!G.isOurText(t.text)) return;
      // Version 1.1 drew a separate arrow on the same line. Take only that arrow away.
      var extra = arrows.filter(function (a) {
        return (same(a.start, t.start) && same(a.end, t.end)) || (same(a.start, t.end) && same(a.end, t.start));
      });
      if (!extra.length && !ours(t.color)) return;
      extra.forEach(function (a) { spare.push(a.id); });
      var m = markAt(t.start, true);
      if (m.text != null) { spare.push(t.id); return; }
      m.text = t.id;
      if (!m.end || far(m.end, t.end) > 1) { m.end = place(t.end); m.auto = null; }
      if (/CHECK\s*$/.test(t.text)) { m.status = "check"; m.reason = "From an older version, not proven. Pick this rod again."; }
      if (t.text.replace(/\r/g, "") !== G.markText(m, settings) || isActive(t.color)) change.push(m);     // for example still in metres
    });
    var ids = new Set(known.map(function (r) { return r.p; })), here = (got[2] || []).some(function (p) { return ids.has(p.id); }), first = function (p) { return ids.has(p.id) ? 0 : 1; };
    (got[2] || []).slice().sort(function (a, b) { return first(a) - first(b); }).forEach(function (p) {
      // A point that the user measured in Trimble can have the same color and place. It is not ours and is never
      // removed: ours has its number in the saved list, or, from an older version, stands at a saved place.
      var tip = { x: p.start.positionX / 1000, y: p.start.positionY / 1000, z: p.start.positionZ / 1000 };
      var k = known.filter(function (r) { return samePlace({ x: r.t[0], y: r.t[1], z: r.t[2] }, tip); })[0];
      // Another number than ours: the user made it. But a saved Trimble view gives all marks new numbers: then our text is there too.
      if (k && k.p != null && k.p !== p.id && (here || k.p === -1 || !Array.from(marks.values()).some(function (o) { return o.text != null && samePlace(o.tip, tip); }))) return;
      var m = ours(p.color) && markAt(p.start, !!k);
      if (!m) return;
      if (m.dot == null) { m.dot = p.id; if (isActive(p.color) && change.indexOf(m) < 0) change.push(m); }
    });
    marks.forEach(function (m) { if (change.indexOf(m) < 0 && ((m.text != null) !== !!settings.showText || (m.dot != null) !== !!settings.showPoint)) change.push(m); });
    await removeIds(spare);
    await draw(change);
    // Marks from an older version have no box saved yet. Without it they could not come back later.
    var bare = new Map();
    marks.forEach(function (m) { if (!m.box && m.modelId) { if (!bare.has(m.modelId)) bare.set(m.modelId, []); bare.get(m.modelId).push(m); } });
    for (var pair of bare) try {
      var boxes = await boxesOf(pair[0], pair[1].map(function (m) { return m.id; }));
      pair[1].forEach(function (m) { m.box = boxes.get(m.id); });
    } catch (e) { console.warn(e); }
  }

  // ---------- import and export ----------

  async function importFile(file) {
    if (!file) return;
    say("Reading " + file.name + "…");
    var got = null;
    try { got = await T.read(await file.arrayBuffer()); }
    catch (e) {
      console.warn(e);
      say(e.message === "old-excel" ? "That is an old Excel file (.xls). Save it as .xlsx or CSV and import it again." : "That file could not be read. Use a CSV or .xlsx file.", true);
      return;
    }
    if (!got) { say("No E and N columns found. Row 1 must have the names E and N, or X and Y.", true); return; }
    if (!got.points.length) { say("The columns are there, but no row has numbers for both E and N.", true); return; }
    if (got.points.length > CFG.maxObjects) { say(got.points.length + " points in this file. The limit is " + CFG.maxObjects + " in one go. Split the file.", true); return; }

    // Compare with where the user is looking: that shows a file in metres, or with E and N swapped.
    var eye = await eyePoint(), at = eye && G.toSite(eye, settings), far = 0;
    if (at) {
      var mid = function (k) { var v = got.points.map(function (p) { return p[k]; }).sort(function (a, b) { return a - b; }); return v[v.length >> 1]; };
      var e = mid("e"), n = mid("n"), away = function (x, y) { return Math.hypot(x - at.e, y - at.n) / 1e6; };        // km
      far = away(e, n);
      if (far > 20 && away(e * 1000, n * 1000) < 20) { say("These numbers look like metres. Change them to mm in the file, then import it again.", true); return; }
      if (far > 20 && away(n, e) < 20) { say("E and N look swapped in this file. Column " + got.titles.e + " was read as E and " + got.titles.n + " as N. Change the names in row 1, then import it again.", true); return; }
    }
    await setHidden(false);
    var list = [], there = 0, all = Array.from(marks.values()), used = new Set();
    got.points.forEach(function (p, i) {
      var tip = G.fromSite(p, settings), key = "in:" + [p.name || i + 1, p.e, p.n, p.z].join("|");
      if (used.has(key) || all.some(function (o) { return o.key === key || samePlace(o.tip, tip); })) { there++; return; }
      used.add(key);
      list.push({ key: key, id: i + 1, name: p.name || "Point " + (i + 1), tip: tip, dir: { x: 0, y: 0, z: 1 }, status: "ok", reason: "", noLevel: p.z === null, chosen: true });
    });
    await draw(list);
    front(list);
    save();
    setNotices(list.length ? list : all);
    if (far > 20) notices.unshift("The imported points are about " + Math.round(far) + " km from the model you are looking at. Check the numbers.");
    render();
    var c = got.titles, bits = [plural(list.length, "point") + " placed."];
    if (there) bits.push(there + (there === 1 ? " was" : " were") + " already there.");
    if (got.bad.length) bits.push(plural(got.bad.length, "row") + " could not be read: " + got.bad.slice(0, 8).join(", ") + (got.bad.length > 8 ? "…" : "") + ".");
    bits.push("E from column " + c.e + ", N from " + c.n + (c.z ? ", Z from " + c.z : "") + ".");
    if (list.some(function (m) { return m.noLevel; })) bits.push("Without Z the points are placed at level 0.");
    say(bits.join(" "), got.bad.length > 0);
  }

  function exportFile(kind) {
    var list = Array.from(marks.values()).filter(function (m) { return m.status === "ok"; }), left = marks.size - list.length;
    list.sort(function (a, b) { return nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true }); });      // F1-2 comes before F1-10
    if (!list.length) { say("There are no points to export."); return; }
    var rows = [["Name", "E", "N"].concat(settings.showLevel ? ["Z"] : [])].concat(list.map(function (m) {
      var c = G.toSite(m.tip, settings);
      return [nameOf(m), G.whole(c.e), G.whole(c.n)].concat(settings.showLevel ? [m.noLevel ? null : G.whole(c.z)] : []);
    }));
    var d = new Date(), two = function (v) { return String(v).padStart(2, "0"); };
    var name = "rod-coordinates-mm-" + d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()) + "-" + two(d.getHours()) + two(d.getMinutes()) + "." + kind;
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([kind === "csv" ? T.writeCsv(rows) : T.writeXlsx(rows)], { type: kind === "csv" ? "text/csv" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
    say(plural(list.length, "point") + " exported to " + name + "." + (left ? " " + left + " old CHECK marks were left out." : ""));
  }

  // ---------- settings ----------

  function storeKey() { return "rod-coordinates-3:" + projectId; }

  function loadSettings() {
    settings = Object.assign(pick(CFG), pick((CFG.projects || {})[projectId]));
    try {
      var saved = JSON.parse(localStorage.getItem(storeKey())) || {};
      if (!saved.look && saved.pointColor === "red") delete saved.pointColor;      // red was the default until 2.1.0, not a choice
      if (!(saved.look >= 3)) delete saved.showPoint;          // "off" was the default until 2.1.4, saved with any other setting
      Object.assign(settings, pick(saved));
    } catch (e) { /* storage blocked */ }
    if (!COLORS[settings.color]) settings.color = "blue";
    if (!COLORS[settings.pointColor]) settings.pointColor = "pink";
    FIELDS.forEach(function (f) {
      var input = ui.form.elements[f];
      if (!input) { ui[f].checked = settings[f]; return; }      // the two switches at the top
      if (input.type === "checkbox") input.checked = settings[f]; else input.value = String(settings[f]);
    });
  }

  function readForm() {
    var next = {};
    for (var f of FIELDS) {
      var input = ui.form.elements[f];
      if (!input) { next[f] = ui[f].checked; continue; }
      if (input.type === "checkbox") { next[f] = input.checked; continue; }
      if (f === "color" || f === "pointColor") { next[f] = input.value; continue; }
      var raw = input.value.trim().replace(",", ".");
      var n = raw === "" ? 0 : Number(raw);
      if (!Number.isFinite(n)) return null;
      next[f] = n;
    }
    return next;
  }

  function settingsChanged() {
    var next = readForm();
    ui.formError.textContent = next ? "" : "Use numbers only, in mm, for example 512340250";
    if (!next) return;
    job(async function () {
      if (JSON.stringify(next) === JSON.stringify(pick(settings))) return;
      if (next.keep === settings.keep) await setHidden(false);
      await readEnds();                          // nothing moves: only the numbers and the color change
      var was = settings, onlyKeep = was.keep !== next.keep && JSON.stringify(Object.assign({}, next, { keep: was.keep })) === JSON.stringify(pick(was));
      settings = next;
      var saved = true;
      try { localStorage.setItem(storeKey(), JSON.stringify(Object.assign({ look: 3 }, settings))); } catch (e) { saved = false; }
      if (onlyKeep) {
        save(); render();
        say(!settings.keep ? "Points are gone after the next refresh." : saved ? "Points stay after a refresh, until you delete them." : "This browser blocks saving, so points cannot be kept.", settings.keep && !saved);
        return;
      }
      var list = Array.from(marks.values());
      if (was.labelDistance !== settings.labelDistance) list.forEach(function (m) { m.end = null; });   // the one setting that moves the text
      await draw(list);
      if (list.length) setNotices(list);
      render();
      say((!settings.showText && !settings.showPoint ? "Mark and Point are both off, so nothing shows in the model. The list stays." : list.length ? plural(list.length, "point") + " updated." : "Settings saved.") +
        (saved ? "" : " This browser blocks saving, so set it again next time."));
    });
  }

  // ---------- start ----------

  function onEvent(event, data) {
    if (event === "viewer.onSelectionChanged") selectionChanged();
    var onMark = event === "viewer.onPicked" && touched(data);     // every real click sends this, also on empty space
    if (event === "viewer.onSelectionChanged") escaped(data);
    if (event === "viewer.onModelStateChanged" || event === "viewer.onModelReset") readers.clear();
    if (event === "viewer.onPicked" && data) {
      var tap = Array.isArray(data.data) ? data.data[0] : data.data;
      if (tap && tap.position && tap.normal && tap.objectRuntimeId >= 0) {
        var at = tap.modelId + ":" + tap.objectRuntimeId;
        taps.set(at, [tap].concat(taps.get(at) || []).slice(0, 12));
      }
    }
    if (onMark && clicking) say("That is a mark. Press Delete to remove it, or click the rod beside it.");
    else if (event === "viewer.onPicked" && clicking && data) job(function () { return clicked(data.data); });
    if (event === "viewer.onToolChanged" && clicking && data && data.data && data.data.new && data.data.new !== "selection") {
      clicking = ""; buttons(); say("Picking is off.");  // another tool was chosen in the viewer
    }
    // "Reset model" says "section box removed", takes all marks away, and only then says that it was a reset. The Delete
    // key begins in the same way! So only the last word counts, and it brings back only what went since the first.
    if (event === "viewer.onSectionBoxChanged" && data && data.data && data.data.action === "removed") undo = [];
    if (event === "viewer.onModelReset") {
      if (settings.keep) undo.forEach(function (r) { if (!marks.has(r.k)) asleep.set(r.k, r); });
      undo = [];
    }
    if (event === "viewer.onModelReset" || event === "viewer.onModelStateChanged") viewerDid();
    if (event === "view.onViewAction" && data && data.data && data.data.action === "set") viewerDid();
    if (event === "viewer.onMarkupChanged" && data && data.data && data.data.action === "removed") forget(data.data.markup);
  }
  /* Esc in the 3D view, or a choice in Trimble's own lists, sends only "selection changed". But Trimble
   * sends the same by itself, twice, when a mark is removed, and coloring a mark removes the old one.
   * So it does not count during and just after our own work, or when the same parts stay selected.
   * A click on the orange mark itself sends it too, sometimes before it tells what was clicked: wait for that. */
  function escaped(data) {
    var now = JSON.stringify(data && data.data || []), same = now === lastSelection && now !== "[]", key = active;
    lastSelection = now;
    if (busy || same || Date.now() - ownWork <= 1500) return;
    clearTimeout(escTimer);
    escTimer = setTimeout(function () { if (active === key && !aim && Date.now() - onActive > 600) release(); }, 250);
  }
  /* The user clicked in the view. A click on the orange mark leaves it alone: drawing it again would take away
   * Trimble's selection, and then Delete has nothing to delete. */
  function touched(data) {
    var tap = Array.isArray(data && data.data) ? data.data[0] : data && data.data, id = tap && tap.modelId === "markup" ? tap.objectRuntimeId : null;
    if (id === null) chosen.clear(); else chosen.add(id);        // more than one with Ctrl
    var on = marks.get(active);
    if (id !== null && on && idsOf(on).indexOf(id) >= 0) onActive = Date.now(); else release();
    return id !== null;
  }
  /* One of our marks left the view, and we did not take it away. A mark that the user selected, or one of many, was
   * deleted by hand: that is final, at once. When all go together it can be Trimble that cleared the view
   * ("Reset model", another view, leaving the viewer). That is told later, so wait for it. */
  function forget(markup) {
    var id = markup && markup.id;
    if (id === undefined || mine.delete(id)) return;
    var gone = Array.from(marks.values()).find(function (m) { return m.text === id || m.dot === id; });
    if (!gone) return;
    lost.set(id, { m: gone, at: Date.now(), hand: chosen.delete(id) });
    clearTimeout(lostTimer);
    lostTimer = setTimeout(function () { job(giveUp); }, settings.keep && !byHand() ? 2500 : 120);
  }
  function byHand() {
    return Array.from(lost.values()).every(function (g) { return g.hand; }) ||
      Array.from(marks.values()).some(function (m) { return idsOf(m).some(function (i) { return i != null && !lost.has(i); }); });
  }
  async function giveUp() {
    if (!lost.size) return;
    if (settings.keep && !byHand()) {
      if (Array.from(lost.values()).some(function (g) { return viewerAct > g.at - 1500; })) return resync();
      if (!(await api.viewer.getModels("loaded") || []).length) return;        // the viewer is closing
    }
    await deleted();
    save();
    render();
  }
  async function deleted() {
    var list = Array.from(lost), ids = [], n = 0;
    lost.clear();
    list.forEach(function (g) {
      var m = g[1].m;
      if (marks.get(m.key) !== m) return;        // marked again since then
      if (settings.keep) undo.push(record(m));
      marks.delete(m.key); asleep.delete(m.key); n++;
      if (m.key === active) active = "";
      ids = ids.concat(idsOf(m));
    });
    save();                                      // first: a refresh right now must not bring it back
    await removeIds(ids.filter(function (i) { return !list.some(function (g) { return g[0] === i; }); }));     // its text or its point goes too
    if (n) say(plural(n, "point") + " deleted.");
  }

  async function start() {
    var lib = window.TrimbleConnectWorkspace;
    if (!lib || !lib.isApplicationEmbedded()) return notInTrimble();
    var late = new Promise(function (_, no) { setTimeout(function () { no(new Error("timeout")); }, 15000); });
    try { api = await Promise.race([lib.connect(window.parent, onEvent, 60000), late]); }
    catch (e) { api = null; return notInTrimble(); }
    if (!api.viewer || !api.viewer.getObjectBoundingBoxes || !api.markup || !api.markup.addTextMarkup) {
      api = null;
      ui.mark.textContent = "Not available here";
      return say("Open this from the 3D Viewer in Trimble Connect for Browser.", true);
    }
    try { var p = await api.project.getProject(); if (p && p.id) projectId = p.id; } catch (e) { console.warn(e); }
    loadSettings();
    $("settings").hidden = $("files").hidden = false;
    ui.form.addEventListener("change", settingsChanged);
    ui.form.addEventListener("submit", function (e) { e.preventDefault(); });
    ui.mark.addEventListener("click", function () { job(markSelection); });
    ui.pick.addEventListener("click", function () { job(function () { return setClicking(clicking === "rod" ? "" : "rod"); }); });
    ui.face.addEventListener("click", function () { job(function () { return setClicking(clicking === "face" ? "" : "face"); }); });
    ui.showText.addEventListener("change", settingsChanged);
    ui.showPoint.addEventListener("change", settingsChanged);
    ui.keep.addEventListener("change", settingsChanged);
    ui.import.addEventListener("click", function () { ui.file.click(); });
    ui.file.addEventListener("change", function () { var f = ui.file.files[0]; job(function () { return importFile(f).finally(function () { ui.file.value = ""; }); }); });
    ui.csv.addEventListener("click", function () { exportFile("csv"); });
    ui.xlsx.addEventListener("click", function () { exportFile("xlsx"); });
    ui.same.addEventListener("click", function () { job(markSame); });
    ui.points.addEventListener("toggle", function () { render(); if (!ui.points.open) release(); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") release(); });
    document.addEventListener("click", function (e) { if (!e.target.closest("#list, button, input, select, label, summary, a")) release(); });
    ui.search.addEventListener("input", function () { clearTimeout(typing); typing = setTimeout(function () { most = 300; rows(); }, 120); });
    ui.more.addEventListener("click", function () { most += 300; rows(); });
    ui.hide.addEventListener("click", function () { job(function () { return setHidden(!hidden); }); });
    ui.clear.addEventListener("click", function () { job(clearAll); });
    await job(async function () {
      var known = [];
      try { known = JSON.parse(localStorage.getItem(pointsKey())) || []; hidden = !!settings.keep && known.length > 0 && localStorage.getItem(hiddenKey()) === "1"; } catch (e) { /* storage blocked */ }
      try { await resync(known); } catch (e) { console.warn(e); }
      if (!marks.size && !asleep.size) hidden = false;
      var back = marks.size;
      if (!back || countOf(await readSelection())) await markSelection();      // rod selected first, then plugin opened: mark at once
    });
    [3000, 10000, 30000].forEach(function (ms) {               // the model may open after the plugin
      setTimeout(function () { if (Array.from(asleep.values()).some(function (r) { return r.away; })) job(function () { return wake().then(function () { save(); render(); }); }); }, ms);
    });
  }

  function notInTrimble() {
    ui.mark.textContent = "Not connected";
    say("This page works inside the Trimble Connect 3D Viewer. Press Help to see how to install it.", true);
  }

  start();
})();

/* A stand-in for the Trimble Connect 3D Viewer. It answers the same calls through
 * Trimble's own message library, so the plugin runs unchanged. Practice only. */
(function () {
  "use strict";
  var S = window.SAMPLE, W = window.TrimbleConnectWorkspace;
  var canvas = document.getElementById("c"), ctx = canvas.getContext("2d");
  var frame = document.getElementById("panel");
  var selected = new Set(), marks = new Map(), nextMark = 1;
  var HOME = { x: S.E0 + 11, y: S.N0 + 6, z: 0.1, yaw: -1.35, pitch: 0.55, dist: 16 }, tool = "selection";
  var cam = Object.assign({}, HOME);
  var log = window.hostLog = [];                 // every call the plugin makes, for the tests

  // ---------- Trimble API stand-in ----------
  function record(name, fn) {
    return function () {
      var args = Array.prototype.slice.call(arguments);
      log.push({ name: name, args: args });
      return Promise.resolve().then(function () { return fn.apply(null, args); });
    };
  }
  // The practice site is the same model as in the real viewer: same object numbers, same boxes, same file.
  var file = null, boxes = new Map(), noFile = /nofile/.test(location.search);
  function useReal(list) {
    list.forEach(function (r) {
      var o = S.objects.find(function (k) { return k.name === r[1]; }), b = r[2];
      o.id = r[0]; boxes.set(o.id, { min: { x: b[0], y: b[1], z: b[2] }, max: { x: b[3], y: b[4], z: b[5] } });
    });
  }
  function byId(id) { return S.objects.find(function (o) { return o.id === id; }); }
  function addMarks(kind) {
    return function (list) {
      return list.map(function (m) {
        var c = Object.assign({}, m, { id: m.id || nextMark++ });
        marks.set(c.id, { kind: kind, m: c }); draw(); return c;
      });
    };
  }
  function listMarks(kind) {
    return function () { return Array.from(marks.values()).filter(function (x) { return x.kind === kind; }).map(function (x) { return x.m; }); };
  }
  W.expose({
    viewer: {
      getSelection: record("getSelection", function () { return selected.size ? [{ modelId: S.modelId, objectRuntimeIds: Array.from(selected) }] : []; }),
      getObjectBoundingBoxes: record("getObjectBoundingBoxes", function (model, ids) { return (loaded ? ids : []).map(byId).filter(Boolean).map(function (o) { return { id: o.id, boundingBox: boxes.get(o.id) || S.trimbleBox(o) }; }); }),
      getLoadedModel: record("getLoadedModel", function () { return noFile ? undefined : { id: S.modelId, blob: file }; }),
      getModels: record("getModels", function () { return loaded ? [{ id: S.modelId, state: "loaded" }] : []; }),
      getHierarchyChildren: record("getHierarchyChildren", function (model, ids) { return S.objects.filter(function (o) { return ids.indexOf(o.parent) >= 0; }).map(function (o) { return { id: o.id, fileId: S.modelId, name: o.name }; }); }),
      getObjectProperties: record("getObjectProperties", function (model, ids) { return ids.map(byId).map(function (o) { 
        var r = { id: o.id, class: o.cls, product: { name: o.name } }, s = o.solids[0];
        if (s && s.d && /FASTENER/.test(o.cls)) r.properties = [{ name: "IfcMechanicalFastener", properties: [{ name: "NominalDiameter", value: s.d * 1000 }, { name: "NominalLength", value: s.len * 1000 }] }];
        if (/placed/.test(location.search) && o.expect && o.solids.length === 1) r.position = { x: S.E0 + s.base[0], y: S.N0 + s.base[1], z: s.base[2] };   // a model with start points
        return r;
      }); }),
      activateTool: record("activateTool", function (name) {   // like Trimble: "reset" is the normal selection mode
        var was = tool; tool = name === "reset" ? "selection" : name;
        if (was !== tool) W.sendEventToAllClients("viewer.onToolChanged", { data: { old: was, new: tool } });
      }),
      getCamera: record("getCamera", function () { return { position: eye(basis()), lookAt: { x: cam.x, y: cam.y, z: cam.z }, projectionType: "perspective",
        fieldOfView: 2 * Math.atan(canvas.clientHeight / 2.2 / Math.min(canvas.clientWidth, canvas.clientHeight * 1.4)) * 180 / Math.PI }; }),
      setCamera: record("setCamera", function (sel) {
        if (sel.position && sel.lookAt) {
          var p = sel.position, t = sel.lookAt, d = Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z);
          Object.assign(cam, { x: t.x, y: t.y, z: t.z, dist: d, pitch: Math.asin((p.z - t.z) / d), yaw: Math.atan2(p.y - t.y, p.x - t.x) }); draw(); return;
        }
        var b = S.boxOf(byId(sel.modelObjectIds[0].objectRuntimeIds[0]));
        cam.x = (b.min.x + b.max.x) / 2; cam.y = (b.min.y + b.max.y) / 2; cam.z = (b.min.z + b.max.z) / 2 + (b.max.z - b.min.z) * 0.3; cam.dist = 2; draw();
      })
    },
    markup: {
      addTextMarkup: record("addTextMarkup", addMarks("text")), getTextMarkups: record("getTextMarkups", listMarks("text")),
      addArrowMarkups: record("addArrowMarkups", addMarks("arrow")), getArrowMarkups: record("getArrowMarkups", listMarks("arrow")),
      addSinglePointMarkups: record("addSinglePointMarkups", addMarks("point")), getSinglePointMarkups: record("getSinglePointMarkups", listMarks("point")),
      removeMarkups: record("removeMarkups", function (ids) { gone(ids || Array.from(marks.keys()));
        setTimeout(function () { sayselection(); sayselection(); }, 5);              // seen in the real viewer: every removed mark also says "selection changed", twice
      })
    },
    project: { getProject: record("getProject", function () { return { id: "practice", name: "Practice" }; }) }
  });
  window.addEventListener("message", W.dispatcherEventListener);

  // Like the real viewer: every mark that goes away is told to the plugin, also when the plugin removed it.
  function gone(ids) {
    var was = ids.map(function (i) { var x = marks.get(i); marks.delete(i); if (i === onMark) onMark = null; return x; }).filter(Boolean); draw();
    setTimeout(function () { was.forEach(function (x) { W.sendEventToAllClients("viewer.onMarkupChanged", { data: { action: "removed", markup: { id: x.m.id } } }); }); }, 5);
  }
  var loaded = !/late/.test(location.search), onMark = null;
  // A click on a mark selects it, and Delete or the bin takes it away, with the same messages as the real viewer.
  window.hostMark = function (id, late) {
    if (!marks.has(id)) return; onMark = id; selected = new Set(); draw();
    if (!late) sayselection();
    window.hostPick({ position: { x: 0, y: 0, z: 0 }, objectRuntimeId: id, modelId: "markup" });
    if (late) sayselection();
  };
  window.hostChosen = function () { return onMark; };
  window.hostDelete = function (key) {
    if (onMark === null) return false;
    var id = onMark; onMark = null;
    if (key) W.sendEventToAllClients("viewer.onSectionBoxChanged", { data: { action: "removed" } });
    sayselection(); gone([id]); return true;
  };
  window.hostGone = gone; window.hostBoxes = boxes;
  window.hostLoad = function (on) { loaded = on; W.sendEventToAllClients("viewer.onModelStateChanged", { data: { id: S.modelId, state: on ? "loaded" : "unloaded" } }); };
  window.hostReset = function () {                 // what "Reset model" does in the real viewer, in the same order and time
    W.sendEventToAllClients("viewer.onSectionBoxChanged", { data: { action: "removed" } });
    gone(Array.from(marks.keys()));
    setTimeout(function () { W.sendEventToAllClients("viewer.onModelReset", {}); }, 1040);
  };
  function sayselection() { W.sendEventToAllClients("viewer.onSelectionChanged", { data: selected.size ? [{ modelId: S.modelId, objectRuntimeIds: Array.from(selected) }] : [] }); }
  function select(ids) { selected = new Set(ids); draw(); sayselection(); }
  window.hostPick = function (detail) { W.sendEventToAllClients("viewer.onPicked", { data: detail }); };
  window.hostSelect = select; window.hostMarks = marks;

  // ---------- simple 3D view ----------
  function basis() {
    var cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch), cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
    return { f: [-cp * cy, -cp * sy, -sp], r: [-sy, cy, 0], u: [-sp * cy, -sp * sy, cp] };
  }
  function eye(b) { return { x: cam.x - b.f[0] * cam.dist, y: cam.y - b.f[1] * cam.dist, z: cam.z - b.f[2] * cam.dist }; }
  /* Where the finger meets the plane of a face, and the way that face points. */
  function onFace(f, x, y) {
    var b = basis(), w = canvas.clientWidth, h = canvas.clientHeight, k = Math.min(w, h * 1.4) * 1.1, e = eye(b), o = [e.x, e.y, e.z];
    var P = f.pts, n = [0, 0, 0], mid = [0, 0, 0];
    P.forEach(function (p, i) {
      var q = P[(i + 1) % P.length], r = P[0], u = [p[0] - r[0], p[1] - r[1], p[2] - r[2]], v = [q[0] - r[0], q[1] - r[1], q[2] - r[2]];
      n[0] += u[1] * v[2] - u[2] * v[1]; n[1] += u[2] * v[0] - u[0] * v[2]; n[2] += u[0] * v[1] - u[1] * v[0];
      for (var a = 0; a < 3; a++) mid[a] += p[a] / P.length;
    });
    var l = Math.hypot(n[0], n[1], n[2]); n = n.map(function (v) { return v / l; });
    var ray = [0, 1, 2].map(function (a) { return b.f[a] + b.r[a] * (x - w / 2) / k - b.u[a] * (y - h / 2) / k; });
    var dn = ray[0] * n[0] + ray[1] * n[1] + ray[2] * n[2];
    if (dn > 0) { n = n.map(function (v) { return -v; }); dn = -dn; }
    var s = ((mid[0] - o[0]) * n[0] + (mid[1] - o[1]) * n[1] + (mid[2] - o[2]) * n[2]) / dn;
    var at = f.inside ? o.map(function (v, a) { return v + ray[a] * s; }) : mid;
    return { position: { x: at[0], y: at[1], z: at[2] }, normal: { x: n[0], y: n[1], z: n[2] }, modelId: S.modelId, objectRuntimeId: f.o.id };
  }
  function project(p, b) {
    var d = [p[0] - cam.x, p[1] - cam.y, p[2] - cam.z];
    var dot = function (v) { return d[0] * v[0] + d[1] * v[1] + d[2] * v[2]; };
    var depth = cam.dist + dot(b.f), w = canvas.clientWidth, h = canvas.clientHeight, k = Math.min(w, h * 1.4) * 1.1;
    return { x: w / 2 + dot(b.r) * k / Math.max(depth, 0.05), y: h / 2 - dot(b.u) * k / Math.max(depth, 0.05), d: depth };
  }
  var solids = [];
  S.objects.forEach(function (o) {
    o.solids.forEach(function (s) { solids.push({ o: o, rings: S.rings(s) }); });
  });
  var hits = [], pending = false;

  function draw() { if (!pending) { pending = true; requestAnimationFrame(paint); } }
  function isOn(o) { return selected.has(o.id) || (o.parent && selected.has(o.parent)); }

  function paint() {
    pending = false;
    var r = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * r) || canvas.height !== Math.round(h * r)) { canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); }
    ctx.setTransform(r, 0, 0, r, 0, 0); ctx.clearRect(0, 0, w, h);
    var b = basis(), faces = [];
    solids.forEach(function (s) {
      var lo = s.rings[0], hi = s.rings[1], n = lo.length, see = s.o.cls === "IFCFOOTING" || s.o.cls === "IFCWALL";
      var list = [lo, hi];
      for (var i = 0; i < n; i++) list.push([lo[i], lo[(i + 1) % n], hi[(i + 1) % n], hi[i]]);
      list.forEach(function (f, i) {
        var q = f.map(function (p) { return project(p, b); });
        if (q.some(function (p) { return p.d < 0.1; })) return;
        faces.push({ q: q, pts: f, o: s.o, see: see, side: i, d: q.reduce(function (t, p) { return t + p.d; }, 0) / q.length + (see ? 50 : 0) });
      });
    });
    faces.sort(function (a, c) { return c.d - a.d; });
    hits = faces;
    faces.forEach(function (f) {
      ctx.beginPath(); f.q.forEach(function (p, i) { if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); }); ctx.closePath();
      if (f.see) { ctx.fillStyle = isOn(f.o) ? "rgba(242,169,0,.25)" : "rgba(130,146,158,.16)"; ctx.strokeStyle = "rgba(90,106,118,.45)"; }
      else {
        var shade = f.side < 2 ? 20 : Math.round(24 * Math.sin(f.side * 0.5));
        ctx.fillStyle = isOn(f.o) ? "rgb(" + (232 + shade / 2) + "," + (155 + shade) + ",20)" : "rgb(" + (100 + shade) + "," + (114 + shade) + "," + (126 + shade) + ")";
        ctx.strokeStyle = ctx.fillStyle;
      }
      ctx.lineWidth = 1; ctx.fill(); ctx.stroke();
    });
    marks.forEach(function (x) { if (x.kind === "arrow") arrow(x.m, b); });
    marks.forEach(function (x) { if (x.kind === "text") label(x.m, b); });
    marks.forEach(function (x) { if (x.kind === "point") dot(x.m, b); });
  }
  function dot(m, b) {                           // like Trimble: a dot with its coordinate in mm beside it
    var p = pt(m.start, b), t = "X " + Math.round(m.start.positionX) + " mm | Y " + Math.round(m.start.positionY) + " mm | Z " + Math.round(m.start.positionZ) + " mm";
    ctx.fillStyle = css(m.color); ctx.beginPath(); ctx.arc(p.x, p.y, 8, 0, 7); ctx.fill();
    ctx.font = "700 15px 'Segoe UI', system-ui, sans-serif"; ctx.textBaseline = "middle"; ctx.textAlign = "left";
    ctx.fillRect(p.x + 16, p.y - 11, ctx.measureText(t).width + 8, 22); ctx.fillStyle = "#fff"; ctx.fillText(t, p.x + 20, p.y);
  }
  function pt(p, b) { return project([p.positionX / 1000, p.positionY / 1000, p.positionZ / 1000], b); }
  function css(c) { return "rgb(" + c.r + "," + c.g + "," + c.b + ")"; }
  function arrow(m, b) {
    var a = pt(m.start, b), e = pt(m.end, b), t = Math.atan2(e.y - a.y, e.x - a.x);
    ctx.strokeStyle = ctx.fillStyle = css(m.color); ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(e.x - 8 * Math.cos(t), e.y - 8 * Math.sin(t)); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(e.x, e.y); ctx.lineTo(e.x - 13 * Math.cos(t - 0.4), e.y - 13 * Math.sin(t - 0.4)); ctx.lineTo(e.x - 13 * Math.cos(t + 0.4), e.y - 13 * Math.sin(t + 0.4)); ctx.fill();
  }
  function label(m, b) {
    var p = pt(m.end, b), rows = m.text.split("\n"), s = pt(m.start, b);
    ctx.strokeStyle = ctx.fillStyle = css(m.color); ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    ctx.beginPath(); ctx.arc(s.x, s.y, 3.5, 0, 7); ctx.fill();
    // Like Trimble: the text stands on a short level line that goes on away from the point.
    ctx.font = "22px 'Segoe UI', system-ui, sans-serif"; ctx.textBaseline = "middle"; ctx.textAlign = "left";
    var wide = Math.max.apply(null, rows.map(function (t) { return ctx.measureText(t).width; })) + 12, from = p.x < s.x ? p.x - wide : p.x;
    ctx.beginPath(); ctx.moveTo(from, p.y); ctx.lineTo(from + wide, p.y); ctx.stroke();
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 4; ctx.lineJoin = "round";
    rows.forEach(function (t, i) { var y = p.y - 16 - (rows.length - 1 - i) * 28; ctx.strokeText(t, from + 7, y); ctx.fillText(t, from + 7, y); });
  }

  // ---------- touch and mouse ----------
  var pointers = new Map(), moved = 0, pinch = 0;
  canvas.addEventListener("pointerdown", function (e) { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, e); if (pointers.size === 1) moved = 0; pinch = 0; });
  canvas.addEventListener("pointermove", function (e) {
    var was = pointers.get(e.pointerId); if (!was) return;
    var dx = e.clientX - was.clientX, dy = e.clientY - was.clientY;
    pointers.set(e.pointerId, e); moved += Math.abs(dx) + Math.abs(dy);
    if (pointers.size === 2) {
      var p = Array.from(pointers.values()), gap = Math.hypot(p[0].clientX - p[1].clientX, p[0].clientY - p[1].clientY);
      if (pinch) zoom(pinch / gap); pinch = gap; moved = 99;
    } else if (moved > 6) { cam.yaw -= dx * 0.008; cam.pitch = Math.max(0.05, Math.min(1.55, cam.pitch + dy * 0.006)); }
    draw();
  });
  function up(e) {
    if (e.type === "pointerup" && pointers.size === 1 && moved <= 6) tap(e);
    pointers.delete(e.pointerId); pinch = 0;
  }
  canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("wheel", function (e) { e.preventDefault(); zoom(e.deltaY > 0 ? 1.12 : 0.89); }, { passive: false });
  function zoom(f) { cam.dist = Math.max(0.8, Math.min(40, cam.dist * f)); draw(); }

  function tap(e) {
    var box = canvas.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top, best = null, bestD = 14, cap = null, capD = 12, hit = null, wide = null;
    function facing(f) { var g = onFace(f, x, y), s = f.o.solids[0]; return g.normal.x * s.axis[0] + g.normal.y * s.axis[1] + g.normal.z * s.axis[2] > 0; }
    for (var i = hits.length - 1; i >= 0; i--) {
      var f = hits[i], inside = false, near = Infinity;
      for (var a = 0, c = f.q.length - 1; a < f.q.length; c = a++) {
        var p = f.q[a], q = f.q[c];
        if ((p.y > y) !== (q.y > y) && x < (q.x - p.x) * (y - p.y) / (q.y - p.y) + p.x) inside = !inside;
        var l = (q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y) || 1, t = Math.max(0, Math.min(1, ((x - p.x) * (q.x - p.x) + (y - p.y) * (q.y - p.y)) / l));
        near = Math.min(near, Math.hypot(x - p.x - t * (q.x - p.x), y - p.y - t * (q.y - p.y)));
      }
      var d = inside ? 0 : f.see ? 99 : near;    // thin rods get a finger-sized margin
      if (f.see && best) continue;
      if (bestD > 0 && d < bestD) { best = f.o; bestD = d; }
      if (!f.see && f.side < 2 && d < capD && facing(f)) { cap = f; capD = d; f.inside = inside; }
      if (!f.see && inside && !hit) { hit = f; f.inside = true; }
      if (f.see && inside && !wide) { wide = f; f.inside = true; }
    }
    // Like Trimble: every tap also reports its exact point and face. A rod end is small, so it gets a finger-sized margin.
    var face = cap && (capD === 0 || !hit || hit.o === cap.o) ? cap : hit || cap || wide;
    if (face) window.hostPick(onFace(face, x, y)); else window.hostPick({});
    if (!best) return;
    var id = best.id, next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    select(Array.from(next));
  }

  document.getElementById("four").onclick = function () {
    select(S.objects.filter(function (o) { return /^Anchor rod F1/.test(o.name); }).map(function (o) { return o.id; }));
    cam = Object.assign({}, HOME, { x: S.E0 + 5.125, y: S.N0 + 4.25, z: 0.2, dist: 3.4 }); draw();
  };
  document.getElementById("wall").onclick = function () {
    select(S.objects.filter(function (o) { return /^Wall rod/.test(o.name); }).map(function (o) { return o.id; }));
    cam = Object.assign({}, HOME, { x: S.E0 + 7, y: S.N0 + 7.8, z: 1, pitch: 0.3, dist: 6.5 }); draw();
  };
  document.getElementById("dome").onclick = function () {
    select(S.objects.filter(function (o) { return /^Dome rod/.test(o.name); }).map(function (o) { return o.id; }));
    cam = Object.assign({}, HOME, { x: S.E0 + 17, y: S.N0 + 6, z: 0.8, pitch: 0.7, dist: 5.5 }); draw();
  };
  document.getElementById("angled").onclick = function () {
    select(S.objects.filter(function (o) { return /^Angled rod/.test(o.name); }).map(function (o) { return o.id; }));
    cam = Object.assign({}, HOME, { x: S.E0 + 13, y: S.N0 + 7.8, z: 0.1, pitch: 0.75, dist: 3 }); draw();
  };
  document.getElementById("none").onclick = function () { select([]); };
  document.getElementById("fit").onclick = function () { cam = Object.assign({}, HOME); draw(); };
  window.addEventListener("resize", draw);
  new ResizeObserver(draw).observe(canvas);
  Promise.all([fetch("sample.trb").then(function (r) { return r.blob(); }), fetch("sample-boxes.json").then(function (r) { return r.json(); })]).then(function (got) {
    file = got[0]; useReal(got[1]);
    frame.src = "../index.html";                 // after expose(), so the plugin finds a ready host
  });
  draw();
})();

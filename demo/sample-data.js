/* One made-up site, used by the practice page AND to write the sample IFC, so both
 * must give the same coordinates. Metres. X = East, Y = North, Z = up. */
(function (root) {
  "use strict";
  var E0 = 512340, N0 = 2756180;      // where the sample site sits
  var objects = [], nextId = 101;

  function add(o) { o.id = nextId++; objects.push(o); return o.id; }
  function cyl(name, x, y, z0, z1, d, extra) {
    return add(Object.assign({ name: name, cls: "IFCMECHANICALFASTENER", solids: [{ t: "cyl", d: d, base: [x, y, z0], axis: [0, 0, 1], len: z1 - z0 }] }, extra));
  }
  function hex(name, x, y, z0, z1, flats, extra) {
    var r = flats / Math.sqrt(3), pts = [];
    for (var i = 0; i < 6; i++) pts.push([r * Math.cos(i * Math.PI / 3), r * Math.sin(i * Math.PI / 3)]);
    return add(Object.assign({ name: name, cls: "IFCMECHANICALFASTENER", solids: [{ t: "poly", pts: pts, base: [x, y, z0], axis: [0, 0, 1], len: z1 - z0 }] }, extra));
  }
  function block(name, cls, x, y, z0, z1, w, l, deg, extra) {
    var a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    var pts = [[-w / 2, -l / 2], [w / 2, -l / 2], [w / 2, l / 2], [-w / 2, l / 2]].map(function (p) { return [p[0] * c - p[1] * s, p[0] * s + p[1] * c]; });
    return add(Object.assign({ name: name, cls: cls, solids: [{ t: "poly", pts: pts, base: [x, y, z0], axis: [0, 0, 1], len: z1 - z0 }] }, extra));
  }

  // Footing 1: four separate rods with nuts.
  block("Footing F1", "IFCFOOTING", 5, 4, -0.7, 0, 1.1, 1.1, 0);
  [[-0.15, -0.2], [0.15, -0.2], [0.15, 0.2], [-0.15, 0.2]].forEach(function (p, i) {
    var n = i + 1;
    cyl("Anchor rod F1-" + n + " M30", 5.125 + p[0], 4.25 + p[1], -0.6, 0.15, 0.03, { expect: "mark" });
    hex("Nut F1-" + n, 5.125 + p[0], 4.25 + p[1], 0.06, 0.084, 0.046);
  });

  // Footing 2: the whole cage is ONE assembly, turned 30 degrees.
  block("Footing F2", "IFCFOOTING", 9, 4, -0.9, 0, 1.3, 1.3, 30);
  var cage = add({ name: "Anchor cage F2", cls: "IFCELEMENTASSEMBLY", solids: [], assembly: true });
  [[-0.2, -0.2], [0.2, -0.2], [0.2, 0.2], [-0.2, 0.2]].forEach(function (p, i) {
    var a = Math.PI / 6;
    cyl("Anchor rod F2-" + (i + 1) + " M36", 9 + p[0] * Math.cos(a) - p[1] * Math.sin(a), 4 + p[0] * Math.sin(a) + p[1] * Math.cos(a), -0.8, 0.18, 0.036, { parent: cage, expect: "mark" });
  });
  block("Template plate F2", "IFCPLATE", 9, 4, -0.75, -0.74, 0.55, 0.55, 30, { parent: cage });

  // Footing 3: a bent and a leaning rod. Both need one tap on the outer end.
  block("Footing F3", "IFCFOOTING", 13, 4, -0.7, 0, 1.1, 1.1, 0);
  add({
    name: "L-bolt F3-1 M24", cls: "IFCMECHANICALFASTENER", expect: "tap", trueTop: [12.8, 4, 0.12],
    solids: [
      { t: "cyl", d: 0.024, base: [12.8, 4, -0.5], axis: [0, 0, 1], len: 0.62 },
      { t: "cyl", d: 0.024, base: [12.788, 4, -0.488], axis: [1, 0, 0], len: 0.112 }
    ]
  });
  var k = Math.hypot(0.1, 1);
  add({
    name: "Leaning rod F3-2 M30", cls: "IFCMECHANICALFASTENER", expect: "tap",
    solids: [{ t: "cyl", d: 0.03, base: [13.2, 4, -0.6], axis: [0.1 / k, 0, 1 / k], len: 0.75 }]
  });

  // A rod by its outer end point and the direction it sticks out.
  function rodTo(name, tip, dir, length, d, expect) {
    var l = Math.hypot(dir[0], dir[1], dir[2]), u = dir.map(function (v) { return v / l; });
    return add({ name: name, cls: "IFCMECHANICALFASTENER", expect: expect, solids: [{ t: "cyl", d: d, base: tip.map(function (v, i) { return v - u[i] * length; }), axis: u, len: length }] });
  }
  // Wall 1 runs along E. Its rods stick out to the south: no tap needed.
  block("Wall W1", "IFCWALL", 5, 8, -0.7, 1.8, 2, 0.3, 0);
  [[4.7, 0.8], [5.1, 0.8], [5.1, 1.2], [4.7, 1.2]].forEach(function (p, i) {
    rodTo("Wall rod W1-" + (i + 1) + " M24", [p[0], 7.7, p[1]], [0, -1, 0], 0.4, 0.024, "mark");
  });
  // Wall 2 is turned 25 degrees, so its rods run along neither E nor N.
  var t = 25 * Math.PI / 180, out = [Math.sin(t), -Math.cos(t), 0], along = [Math.cos(t), Math.sin(t)];
  block("Wall W2", "IFCWALL", 9, 8, -0.7, 1.8, 2, 0.3, 25);
  [[-0.2, 0.8], [0.2, 0.8], [0.2, 1.2], [-0.2, 1.2]].forEach(function (p, i) {
    rodTo("Wall rod W2-" + (i + 1) + " M24", [9 + along[0] * p[0] + out[0] * 0.3, 8 + along[1] * p[0] + out[1] * 0.3, p[1]], out, 0.4, 0.024, "tap");
  });
  // Footing 4: anchors at an angle in all three directions.
  block("Footing F4", "IFCFOOTING", 13, 8, -0.7, 0, 1.1, 1.1, 0);
  rodTo("Angled rod F4-1 M30", [12.75, 7.75, 0.2], [-0.35, -0.5, 0.8], 0.7, 0.03, "tap");
  rodTo("Angled rod F4-2 M30", [13.25, 7.75, 0.2], [-0.35, -0.5, 0.8], 0.7, 0.03, "tap");

  // Dome: every rod points its own way. The last one is one object with its nut.
  var DX = 17, DY = 6, DR = 1.5, steps = [];
  for (var s = 0; s < 6; s++) {
    var level = DR * s / 6, ringR = Math.sqrt(DR * DR - level * level);
    steps.push({ t: "cyl", d: 2 * ringR, base: [DX, DY, level], axis: [0, 0, 1], len: DR / 6 });
  }
  add({ name: "Dome D1", cls: "IFCFOOTING", solids: steps });
  [[-80, 25], [-125, 30], [-35, 35], [-100, 50], [-50, 58], [160, 40], [20, 45], [-70, 78], [-75, 38]].forEach(function (g, i) {
    var a = g[0] * Math.PI / 180, e = g[1] * Math.PI / 180, dir = [Math.cos(a) * Math.cos(e), Math.sin(a) * Math.cos(e), Math.sin(e)];
    rodTo("Dome rod D1-" + (i + 1) + " M24" + (i === 8 ? " with nut" : ""), [DX + dir[0] * 1.8, DY + dir[1] * 1.8, dir[2] * 1.8], dir, 0.6, 0.024, "tap");
    if (i === 8) {
      var hexPts = [];
      for (var q = 0; q < 6; q++) hexPts.push([0.0208 * Math.cos(q * Math.PI / 3), 0.0208 * Math.sin(q * Math.PI / 3)]);
      objects[objects.length - 1].solids.push({ t: "poly", pts: hexPts, base: [DX + dir[0] * 1.72, DY + dir[1] * 1.72, dir[2] * 1.72], axis: dir, len: 0.019 });
    }
  });

  // ---- shapes to points, for the practice view and its bounding boxes ----
  function rings(s) {
    var z = s.axis, x = Math.abs(z[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
    var dot = x[0] * z[0] + x[1] * z[1] + x[2] * z[2];
    x = [x[0] - dot * z[0], x[1] - dot * z[1], x[2] - dot * z[2]];
    var l = Math.hypot(x[0], x[1], x[2]); x = x.map(function (v) { return v / l; });
    var y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    var pts = s.pts;
    if (s.t === "cyl") {
      pts = [];
      for (var i = 0; i < 24; i++) pts.push([s.d / 2 * Math.cos(i * Math.PI / 12), s.d / 2 * Math.sin(i * Math.PI / 12)]);
    }
    return [0, s.len].map(function (h) {
      return pts.map(function (p) {
        return [0, 1, 2].map(function (a) { return s.base[a] + (a === 0 ? E0 : a === 1 ? N0 : 0) + x[a] * p[0] + y[a] * p[1] + z[a] * h; });
      });
    });
  }
  function solidsOf(o) {
    return o.assembly ? objects.filter(function (c) { return c.parent === o.id; }).reduce(function (l, c) { return l.concat(c.solids); }, []) : o.solids;
  }
  function boxOf(o) {
    var lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    solidsOf(o).forEach(function (s) {
      rings(s).forEach(function (r) { r.forEach(function (p) { for (var a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); } }); });
    });
    return { isBox3: true, min: { x: lo[0], y: lo[1], z: lo[2] }, max: { x: hi[0], y: hi[1], z: hi[2] } };
  }
  /* Trimble turns one shared shape for equal rods and boxes the turned box, so these
   * come out too big. Sizes read from the real viewer with this sample model. */
  var TRIMBLE = {"Dome rod D1-2 M24":[0.3185,0.4425,0.3208],
    "Wall rod W2-2 M24":[0.1908,0.3727,0.024],
    "Wall rod W1-3 M24":[0.3304,0.4184,0.024],
    "Wall rod W1-1 M24":[0.3304,0.4184,0.024],
    "Wall rod W1-2 M24":[0.3304,0.4184,0.024],
    "Wall rod W1-4 M24":[0.3304,0.4184,0.024],
    "Dome rod D1-7 M24":[0.5753,0.5714,0.4509],
    "Dome rod D1-1 M24":[0.5428,0.5636,0.3671],
    "Dome rod D1-3 M24":[0.4648,0.3349,0.3671],
    "Dome rod D1-4 M24":[0.4966,0.6113,0.4879],
    "Dome rod D1-5 M24":[0.5931,0.4887,0.5392],
    "Dome rod D1-6 M24":[0.5544,0.4422,0.4106],
    "Dome rod D1-8 M24":[0.5268,0.5639,0.6197]};
  function solidsCircle(o, n) {                  // directions straight out of the side of a rod
    var r = rings(o.solids[0])[1], u = o.solids[0].axis, t = trueTop(o), out = [];
    for (var i = 0; i < n; i++) { var p = r[i % r.length], v = [p[0] - t.e, p[1] - t.n, p[2] - t.z], l = Math.hypot(v[0], v[1], v[2]); out.push({ x: v[0] / l, y: v[1] / l, z: v[2] / l }); }
    return out;
  }
  function trimbleBox(o) {
    var b = boxOf(o), s = TRIMBLE[o.name];
    if (!s) return b;
    ["x", "y", "z"].forEach(function (a, i) { var m = (b.min[a] + b.max[a]) / 2; b.min[a] = m - s[i] / 2; b.max[a] = m + s[i] / 2; });
    return b;
  }
  /* The true answer, from the design position and not from any bounding box. */
  function trueTop(o) {
    var s = o.solids[0], p = o.trueTop || [0, 1, 2].map(function (a) { return s.base[a] + s.axis[a] * s.len; });
    return { e: E0 + p[0], n: N0 + p[1], z: p[2] };
  }

  var api = { E0: E0, N0: N0, modelId: "sample-model", objects: objects, rings: rings, boxOf: boxOf, trimbleBox: trimbleBox, solidsCircle: solidsCircle, TRIMBLE: TRIMBLE, trueTop: trueTop };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.SAMPLE = api;
})(typeof window !== "undefined" ? window : globalThis);

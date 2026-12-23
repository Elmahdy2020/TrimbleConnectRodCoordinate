/* The real shape of a rod, from the model file that Trimble Connect already has open.
 *
 * viewer.getLoadedModel() is an official call and gives that file as a Blob. A Blob is only a
 * handle: slices are read on demand. So for each selected rod this reads its placement and its
 * own faces, plus one small table that says which shape belongs to which object. Never the model.
 *
 * The file is "TRB8" (a FlatBuffer). Trimble does not document the inside of it, so nothing is
 * trusted: the shape found for an object must fill exactly the box that Trimble's official
 * getObjectBoundingBoxes() gives for it. If it does not, there is no answer from here and the
 * plugin asks for a click, as before.
 *
 * Which point: the flat end face (cap) at the end of a straight shaft, and the middle of that
 * face. Straight, leaning, hooked, L and U shapes all work the same way. Metres everywhere. */
(function (root) {
  "use strict";

  var BLOCK = 1 << 17, KEEP = 400, MISS = { missing: true };
  var MAX_POINTS = 20000;            // one rod never has more
  var MAX_R = 0.1;                   // thicker than 200 mm is not a rod

  // ---------- small vector maths ----------
  function V(x, y, z) { return { x: x, y: y, z: z }; }
  function add(p, d, k) { return { x: p.x + d.x * k, y: p.y + d.y * k, z: p.z + d.z * k }; }
  function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
  function dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
  function cross(a, b) { return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }; }
  function len(a) { return Math.sqrt(dot(a, a)); }
  function unit(a) { var l = len(a) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; }
  function flip(a) { return { x: -a.x, y: -a.y, z: -a.z }; }

  // ---------- reading pieces of the file ----------

  /* Reads look synchronous. If a piece is not here yet it is noted, the reader stops, and
   * run() fetches all noted pieces at once and tries again. */
  function File(blob) { this.blob = blob; this.size = blob.size; this.blocks = new Map(); this.want = new Set(); this.table = null; }
  File.prototype.at = function (o, n) {
    if (!(o >= 0) || o + n > this.size) throw new Error("outside the file");
    var a = Math.floor(o / BLOCK), b = Math.floor((o + n - 1) / BLOCK), A = this.blocks.get(a), B = a === b ? A : this.blocks.get(b);
    if (!A || !B) { if (!A) this.want.add(a); if (!B) this.want.add(b); throw MISS; }
    if (a === b) { this.o = o - a * BLOCK; return A; }
    var t = new DataView(new ArrayBuffer(n));
    for (var i = 0; i < n; i++) { var k = o + i, s = Math.floor(k / BLOCK) === a; t.setUint8(i, (s ? A : B).getUint8(k - (s ? a : b) * BLOCK)); }
    this.o = 0;
    return t;
  };
  File.prototype.u8 = function (o) { var d = this.at(o, 1); return d.getUint8(this.o); };
  File.prototype.u16 = function (o) { var d = this.at(o, 2); return d.getUint16(this.o, true); };
  File.prototype.u32 = function (o) { var d = this.at(o, 4); return d.getUint32(this.o, true); };
  File.prototype.i32 = function (o) { var d = this.at(o, 4); return d.getInt32(this.o, true); };
  File.prototype.f32 = function (o) { var d = this.at(o, 4), v = d.getFloat32(this.o, true); return Number.isFinite(v) ? v : 0; };
  File.prototype.f64 = function (o) { var d = this.at(o, 8), v = d.getFloat64(this.o, true); return Number.isFinite(v) ? v : 0; };
  File.prototype.v3 = function (o) { return V(this.f32(o), this.f32(o + 4), this.f32(o + 8)); };
  File.prototype.fetch = async function () {
    var self = this, list = Array.from(this.want); this.want.clear();
    if (this.blocks.size + list.length > KEEP) this.blocks.clear();
    await Promise.all(list.map(async function (k) {
      self.blocks.set(k, new DataView(await self.blob.slice(k * BLOCK, Math.min(self.size, (k + 1) * BLOCK)).arrayBuffer()));
    }));
  };
  /* Runs fn for every item until each has an answer. Errors become answers too: { error }. */
  File.prototype.run = async function (items, fn) {
    var out = new Array(items.length), left = items.map(function (_, i) { return i; });
    for (var round = 0; left.length; round++) {
      if (round > 60) { left.forEach(function (i) { out[i] = { error: "too many pieces" }; }); break; }
      left = left.filter(function (i) {
        try { out[i] = fn(items[i]); return false; }
        catch (e) { if (e === MISS) return true; out[i] = { error: e && e.message || String(e) }; return false; }
      });
      if (left.length) await this.fetch();
    }
    return out;
  };

  // FlatBuffer: a table lists where its fields are. 0 means the field is absent.
  File.prototype.field = function (t, vt) {
    var v = t - this.i32(t), o = vt < this.u16(v) ? this.u16(v + vt) : 0;
    return o ? t + o : 0;
  };
  File.prototype.go = function (p) { return p + this.u32(p); };
  File.prototype.vec = function (t, vt) { var f = this.field(t, vt); if (!f) return { n: 0, p: 0 }; var v = this.go(f); return { n: this.u32(v), p: v + 4 }; };

  /* Opens the file: finds the lists. Then the table "object, placement, shape", 20 bytes each. */
  async function open(blob) {
    if (typeof blob === "string") blob = new Blob([Uint8Array.from(atob(blob), function (c) { return c.charCodeAt(0); })]);
    if (!blob || !(blob.size > 64) || !blob.slice) throw new Error("no file");
    var f = new File(blob), head = (await f.run([0], function () {
      if (f.u32(4) !== 0x38425254) throw new Error("not TRB8");
      var model = f.go(0), ents = f.go(f.field(model, 4)), geo = f.go(f.field(model, 8)), h = { entities: f.vec(ents, 4) };
      [["places", 4], ["defs", 10], ["insts", 12], ["1", 16], ["2", 18], ["3", 20], ["10", 22], ["11", 24], ["4", 26], ["6", 28], ["7", 30]].forEach(function (k) { h[k[0]] = f.vec(geo, k[1]); });
      return h;
    }))[0];
    if (head.error) throw new Error(head.error);
    f.head = head;
    var raw = await blob.slice(head.insts.p, head.insts.p + head.insts.n * 20).arrayBuffer();
    if (raw.byteLength !== head.insts.n * 20) throw new Error("cut off");
    f.table = new Uint32Array(raw);
    f.shapes = new Map();
    return f;
  }

  // ---------- one shape: points and faces ----------

  function place(f, o) {
    var p = V(f.f64(o), f.f64(o + 8), f.f64(o + 16)), x = f.v3(o + 24), y = f.v3(o + 36);
    return { p: p, x: x, y: y, z: cross(x, y) };
  }
  function turn(m, v) { return { x: m.x.x * v.x + m.y.x * v.y + m.z.x * v.z, y: m.x.y * v.x + m.y.y * v.y + m.z.y * v.z, z: m.x.z * v.x + m.y.z * v.y + m.z.z * v.z }; }
  function apply(m, v) { return add(turn(m, v), m.p, 1); }
  function times(a, b) { return { p: apply(a, b.p), x: turn(a, b.x), y: turn(a, b.y), z: turn(a, b.z) }; }

  /* One shape as { points, faces } or, for a bar stored as a line with a radius, { paths, r }. */
  function shapeOf(f, type, index) {
    var list = f.head[String(type)], pts = [], faces = [], i, k;
    if (!list || index >= list.n) return null;
    var t = f.go(list.p + 4 * index);
    if (type === 1 || type === 6 || type === 7) {
      var step = type === 1 ? 12 : type === 6 ? 20 : 24, outer = f.vec(t, 4), inner = f.vec(t, 6), vs = f.vec(t, 8);
      if (vs.n > MAX_POINTS) return null;
      for (i = 0; i < vs.n; i++) pts.push(f.v3(vs.p + i * step));
      var loop = function (w, vt) { var v = f.vec(w, vt), r = []; for (var j = 0; j < v.n; j++) r.push(f.u16(v.p + 2 * j)); return r; };
      for (i = 0; i < outer.n; i++) faces.push([loop(f.go(outer.p + 4 * i), 4)]);
      for (i = 0; i < inner.n; i++) { var w = f.go(inner.p + 4 * i), o = f.field(w, 4), face = faces[o ? f.u16(o) : 0]; if (face) face.push(loop(w, 6)); }
    } else if (type === 2 || type === 3 || type === 10 || type === 11) {
      var small = type === 3 || type === 11, tex = type > 3, ps = f.vec(t, 4), ve = f.vec(t, tex ? 10 : 8), ix = f.vec(t, tex ? 12 : 10), wide = small ? 1 : 2;
      if (ps.n > MAX_POINTS || ix.n > 6 * MAX_POINTS) return null;
      for (i = 0; i < ps.n; i++) pts.push(f.v3(ps.p + 12 * i));
      var num = function (o) { return small ? f.u8(o) : f.u16(o); };
      for (i = 0; i + 2 < ix.n; i += 3) { var tri = []; for (k = 0; k < 3; k++) tri.push(num(ve.p + 2 * wide * num(ix.p + wide * (i + k)))); faces.push([tri]); }
    } else if (type === 4) {
      var dirs = f.vec(t, 4), rad = f.vec(t, 6), paths = [];
      for (i = 0; i < dirs.n; i++) {
        var d = f.go(dirs.p + 4 * i), types = f.vec(d, 4), at = f.vec(d, 6), path = [];
        for (k = 0; k < types.n; k++) path.push(piece(f, d, f.u8(types.p + k), f.u32(at.p + 4 * k)));
        paths.push({ r: f.f64(rad.p + 8 * Math.min(i, rad.n - 1)), path: path });
      }
      return { paths: paths };
    } else return null;
    return { points: pts, faces: faces };
  }
  /* One part of a centre line, as points. An arc only needs to be followed, not to be exact. */
  function piece(f, d, type, index) {
    var v, i, out = [];
    if (type === 0) { v = f.vec(d, 8); return { straight: true, pts: [f.v3(v.p + 24 * index), f.v3(v.p + 24 * index + 12)] }; }
    if (type === 1) { v = f.vec(f.go(f.vec(d, 10).p + 4 * index), 4); for (i = 0; i < v.n; i++) out.push(f.v3(v.p + 12 * i)); return { straight: true, pts: out }; }
    v = f.vec(d, 12);
    var o = v.p + 44 * index, c = f.v3(o), ax = unit(f.v3(o + 12)), x = f.v3(o + 24), y = cross(ax, x), r = f.f32(o + 36), a = f.f32(o + 40);
    for (i = 0; i <= 8; i++) out.push(add(add(c, x, r * Math.cos(a * i / 8)), y, r * Math.sin(a * i / 8)));
    return { straight: false, pts: out };
  }

  // ---------- from faces to shafts ----------

  /* Best circle through points in a plane: centre, radius and the largest miss. */
  function circle(q) {
    var n = q.length, mx = 0, my = 0, suu = 0, svv = 0, suv = 0, a = 0, b = 0;
    q.forEach(function (p) { mx += p[0] / n; my += p[1] / n; });
    q.forEach(function (p) { var u = p[0] - mx, v = p[1] - my, w = u * u + v * v; suu += u * u; svv += v * v; suv += u * v; a += u * w / 2; b += v * w / 2; });
    var D = suu * svv - suv * suv;
    if (!(D > 1e-9 * (suu + svv) * (suu + svv))) return null;
    var cx = (a * svv - b * suv) / D + mx, cy = (b * suu - a * suv) / D + my, r = 0, miss = 0;
    q.forEach(function (p) { r += Math.hypot(p[0] - cx, p[1] - cy) / n; });
    q.forEach(function (p) { miss = Math.max(miss, Math.abs(Math.hypot(p[0] - cx, p[1] - cy) - r)); });
    return { x: cx, y: cy, r: r, miss: miss };
  }
  function middleOfArea(q) {
    var A = 0, x = 0, y = 0, o = q[0];
    for (var i = 1; i + 1 < q.length; i++) {
      var ax = q[i][0] - o[0], ay = q[i][1] - o[1], bx = q[i + 1][0] - o[0], by = q[i + 1][1] - o[1], c = ax * by - ay * bx;
      A += c; x += c * (ax + bx) / 3; y += c * (ay + by) / 3;
    }
    return A ? [o[0] + x / A, o[1] + y / A] : null;
  }
  function groups(n) {
    var up = Array.from({ length: n }, function (_, i) { return i; });
    function top(i) { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; }
    return { top: top, join: function (a, b) { up[top(a)] = top(b); } };
  }

  /* Points and faces to shafts: straight round (or square) bars, each with its end faces. */
  function shaftsOf(shape) {
    if (!shape) return [];
    if (shape.paths) return shape.paths.map(fromPath).filter(Boolean);
    // Equal points become one, so faces that touch are known to touch.
    var ids = new Map(), P = [], big = 0, map = shape.points.map(function (p) {
      var k = (p.x + 0) + "," + (p.y + 0) + "," + (p.z + 0), i = ids.get(k);
      if (i === undefined) { i = P.length; ids.set(k, i); P.push(p); big = Math.max(big, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)); }
      return i;
    });
    var noise = Math.max(1e-6, big * 2.4e-7);    // how fine these numbers can be
    if (noise > 0.0002) return [];               // stored too coarsely to be exact
    var faces = [];
    shape.faces.forEach(function (loops) {
      var L = loops.map(function (l) { return l.map(function (i) { return map[i]; }).filter(function (v, i, a) { return v !== undefined && v !== a[(i + 1) % a.length]; }); }).filter(function (l) { return l.length > 2; });
      if (!L.length) return;
      var n = V(0, 0, 0), o = P[L[0][0]];
      for (var i = 1; i + 1 < L[0].length; i++) n = add(n, cross(sub(P[L[0][i]], o), sub(P[L[0][i + 1]], o)), 0.5);
      if (len(n) > 1e-10) faces.push({ loops: L, n: unit(n), area: len(n) });
    });
    var edges = new Map();
    faces.forEach(function (f, i) { f.loops.forEach(function (l) { l.forEach(function (a, j) {
      var b = l[(j + 1) % l.length], k = a < b ? a * 1e6 + b : b * 1e6 + a, e = edges.get(k);
      if (!e) edges.set(k, e = { a: a, b: b, f: [] });
      e.f.push(i);
    }); }); });
    var body = groups(faces.length), beside = faces.map(function () { return []; });
    edges.forEach(function (e) {
      for (var i = 1; i < e.f.length; i++) body.join(e.f[0], e.f[i]);
      e.f.forEach(function (a) { e.f.forEach(function (b) { if (a !== b) beside[a].push(b); }); });
    });
    // Flat faces are often cut into triangles, some thin as a hair. So start from the biggest one
    // and add every neighbour whose points all lie in its plane.
    var flat = new Array(faces.length).fill(-1), order = faces.map(function (_, i) { return i; }).sort(function (a, b) { return faces[b].area - faces[a].area; });
    order.forEach(function (seed) {
      if (flat[seed] >= 0) return;
      var o = P[faces[seed].loops[0][0]], n = faces[seed].n, todo = [seed];
      flat[seed] = seed;
      while (todo.length) beside[todo.pop()].forEach(function (k) {
        if (flat[k] >= 0 || !faces[k].loops.every(function (l) { return l.every(function (v) { return Math.abs(dot(sub(P[v], o), n)) <= 1e-5 + 6 * noise; }); })) return;
        flat[k] = seed; todo.push(k);
      });
    });
    var parts = new Map();                       // bodies: faces that share an edge
    function part(v) { var k = body.top(v); if (!parts.has(k)) parts.set(k, { edges: [], flats: new Map() }); return parts.get(k); }
    edges.forEach(function (e) { part(e.f[0]).edges.push(e); });
    faces.forEach(function (f, i) { var F = part(i).flats, k = flat[i]; if (!F.has(k)) F.set(k, []); F.get(k).push(i); });

    var out = [];
    parts.forEach(function (b) {
      var caps = [];
      b.flats.forEach(function (list) { var c = capOf(P, faces, list, b.edges, noise); if (c) caps.push(c); });
      if (caps.length) out.push({ caps: caps, r: Math.max.apply(null, caps.map(function (c) { return c.r; })), segs: caps.map(function (c) { return [c.tip, add(c.tip, c.dir, -c.leg)]; }) });
    });
    return out;
  }

  /* Is this flat face the end of a straight bar? Then: its middle, the way out, and how long
   * the bar stays straight behind it. A nut (short, or with a hole) or a plate is refused. */
  function capOf(P, faces, list, edges, noise) {
    var use = new Map();
    list.forEach(function (i) { faces[i].loops.forEach(function (l) { l.forEach(function (a, j) { var b = l[(j + 1) % l.length], k = a < b ? a * 1e6 + b : b * 1e6 + a, e = use.get(k); if (e) e.n++; else use.set(k, { a: a, b: b, n: 1 }); }); }); });
    var next = new Map(), rim = 0;
    use.forEach(function (e) { if (e.n % 2 === 0) return; rim++; [[e.a, e.b], [e.b, e.a]].forEach(function (p) { if (!next.has(p[0])) next.set(p[0], []); next.get(p[0]).push(p[1]); }); });
    if (rim < 3 || rim > 2000 || Array.from(next.values()).some(function (v) { return v.length !== 2; })) return null;
    var start = next.keys().next().value, loop = [start], was = start, at = next.get(start)[0];
    while (at !== start) { loop.push(at); var two = next.get(at), go = two[0] === was ? two[1] : two[0]; was = at; at = go; }
    if (loop.length !== rim) return null;        // it has a hole: a nut or a washer

    var n = V(0, 0, 0), first = faces[list[0]].n;
    list.forEach(function (i) { n = add(n, faces[i].n, dot(faces[i].n, first) < 0 ? -faces[i].area : faces[i].area); });
    n = unit(n);
    var O = P[loop[0]], ax = unit(cross(n, Math.abs(n.z) < 0.9 ? V(0, 0, 1) : V(1, 0, 0))), ay = cross(n, ax);
    function on(p) { var d = sub(p, O); return [dot(d, ax), dot(d, ay)]; }
    var q = loop.map(function (i) { return on(P[i]); }), deep = Math.max.apply(null, loop.map(function (i) { return Math.abs(dot(sub(P[i], O), n)); }));
    if (deep > 2e-5 + 8 * noise) return null;
    q = q.filter(function (p, i) {               // points in the middle of a straight side say nothing about the shape
      var a = q[(i + q.length - 1) % q.length], b = q[(i + 1) % q.length], u = [p[0] - a[0], p[1] - a[1]], v = [b[0] - p[0], b[1] - p[1]];
      return Math.abs(u[0] * v[1] - u[1] * v[0]) > 1e-4 * Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]) || u[0] * v[0] + u[1] * v[1] < 0;
    });
    if (q.length < 3) return null;
    var c = q.length > 3 ? circle(q) : null, round = !!c && c.miss <= Math.max(2e-5, 0.004 * c.r) + 2 * noise;
    var m = round ? [c.x, c.y] : middleOfArea(q);
    if (!m) return null;
    var r = Math.max.apply(null, q.map(function (p) { return Math.hypot(p[0] - m[0], p[1] - m[1]); })), near = Infinity;
    q.forEach(function (p, i) { var b = q[(i + 1) % q.length], d = [b[0] - p[0], b[1] - p[1]], l = Math.hypot(d[0], d[1]); near = Math.min(near, Math.abs((m[0] - p[0]) * d[1] - (m[1] - p[1]) * d[0]) / l); });
    if (r > MAX_R || r < 0.002 || near < 0.6 * r) return null;     // long and narrow: the edge of a plate
    var tip = add(add(O, ax, m[0]), ay, m[1]);

    // The bar behind the face: lines along it, all around the same middle.
    var lines = [];
    edges.forEach(function (e) {
      var a = P[e.a], b = P[e.b], d = sub(b, a), l = len(d);
      if (l < 1e-4 || len(cross(d, n)) > 1e-3 * l + 4 * noise) return;
      var s = sub(a, tip), h1 = dot(s, n), h2 = h1 + dot(d, n);
      if (Math.abs(h2) < Math.abs(h1)) s = sub(b, tip);          // measured close to the face: far away, rounding in the file tilts it
      var w = [dot(s, ax), dot(s, ay)], far = Math.hypot(w[0], w[1]);
      if (far > 1.6 * r || far < 0.7 * r) return;
      lines.push({ w: w, lo: Math.min(h1, h2), hi: Math.max(h1, h2) });
    });
    function bar(sign) {                         // sign: the side of the face where the bar should be
      var rows = [];
      lines.map(function (g) { return sign < 0 ? { w: g.w, a: -g.hi, b: -g.lo } : { w: g.w, a: g.lo, b: g.hi }; })
        .filter(function (g) { return g.b > 1e-4; }).sort(function (x, y) { return x.a - y.a; }).forEach(function (g) {
          var row = rows.find(function (k) { return Math.hypot(k.w[0] - g.w[0], k.w[1] - g.w[1]) < 0.02 * r + 4 * noise; });
          if (!row) rows.push({ w: g.w, a: g.a, b: g.b }); else if (g.a <= row.b + 2e-4) row.b = Math.max(row.b, g.b);
        });
      rows = rows.filter(function (g) { return g.a <= 1.5 * r && g.a > -2e-4 - 4 * noise && g.b >= 3 * r; });
      if (rows.length < 3) return null;
      var angles = rows.map(function (g) { return Math.atan2(g.w[1], g.w[0]); }).sort(function (a, b) { return a - b; });
      if (angles.some(function (a, i) { return (i + 1 < angles.length ? angles[i + 1] : angles[0] + 2 * Math.PI) - a > 3.3; })) return null;
      var k = rows.length > 3 ? circle(rows.map(function (g) { return g.w; })) : null;
      if (round && k && k.miss <= Math.max(2e-5, 0.004 * k.r) + 2 * noise && Math.hypot(k.x, k.y) > Math.max(5e-5, 0.005 * k.r) + 2 * noise) return null;    // the face is not centred on the bar
      var legs = rows.map(function (g) { return g.b; }).sort(function (a, b) { return a - b; });
      return { leg: legs[legs.length >> 1], r: k ? k.r : r };
    }
    var down = bar(-1), up = bar(1);
    if (!down === !up) return null;              // no bar, or a bar on both sides: not an end
    return { tip: tip, dir: down ? n : flip(n), leg: (down || up).leg, r: (down || up).r };
  }

  function fromPath(b) {
    var pts = [], segs = [];
    b.path.forEach(function (p) { p.pts.forEach(function (v, i) {
      var last = pts[pts.length - 1];
      if (last && len(sub(last.p, v)) < 1e-6) { last.s = last.s && p.straight; return; }
      pts.push({ p: v, s: p.straight });         // s: the piece that ends here is straight
      if (last) segs.push([last.p, v]);
    }); });
    if (pts.length < 2 || !(b.r > 0.002) || b.r > MAX_R) return null;
    function end(list) {
      var d = unit(sub(list[0], list[1])), leg = 0;
      for (var i = 1; i < list.length; i++) { var s = sub(list[i - 1], list[i]); if (len(cross(unit(s), d)) > 1e-3) break; leg += len(s); }
      return { tip: list[0], dir: d, leg: leg, r: b.r };
    }
    var line = pts.map(function (p) { return p.p; });
    if (len(sub(line[0], line[line.length - 1])) < b.r) return null;      // a closed ring has no end
    return { caps: [end(line), end(line.slice().reverse())], r: b.r, segs: segs };
  }

  // ---------- from shafts to rods ----------

  function toLine(p, s) {                        // distance from a point to a piece of centre line
    var d = sub(s[1], s[0]), k = Math.max(0, Math.min(1, dot(sub(p, s[0]), d) / (dot(d, d) || 1)));
    return len(sub(p, add(s[0], d, k)));
  }
  function between(a, b) {                       // shortest distance between two pieces
    var best = Math.min(toLine(a[0], b), toLine(a[1], b), toLine(b[0], a), toLine(b[1], a));
    var u = sub(a[1], a[0]), v = sub(b[1], b[0]), w = sub(a[0], b[0]), A = dot(u, u), B = dot(u, v), C = dot(v, v), D = A * C - B * B;
    if (D > 1e-9 * A * C) {
      var s = (B * dot(v, w) - C * dot(u, w)) / D, t = (A * dot(v, w) - B * dot(u, w)) / D;
      if (s >= 0 && s <= 1 && t >= 0 && t <= 1) best = Math.min(best, len(sub(add(a[0], u, s), add(b[0], v, t))));
    }
    return best;
  }
  /* Bars that touch are one rod: an L can be two bars. Ends inside another bar are joints. */
  function rodsOf(shafts) {
    var g = groups(shafts.length), rods = new Map();
    function touch(a, b) { return a.segs.some(function (s) { return b.segs.some(function (t) { return between(s, t) <= 0.6 * (a.r + b.r); }); }); }
    for (var i = 0; i < shafts.length; i++) for (var j = 0; j < i; j++) if (g.top(i) !== g.top(j) && touch(shafts[i], shafts[j])) g.join(i, j);
    shafts.forEach(function (s, i) { var k = g.top(i); if (!rods.has(k)) rods.set(k, []); rods.get(k).push(s); });
    var out = Array.from(rods.values(), function (list) {
      var ends = [], segs = [];
      list.forEach(function (s, i) {
        segs = segs.concat(s.segs);
        s.caps.forEach(function (c) {
          if (!list.some(function (o, k) { return k !== i && o.segs.some(function (t) { return toLine(c.tip, t) <= 1.05 * Math.max(o.r, c.r); }); })) ends.push(c);
        });
      });
      return { ends: ends, segs: segs, size: Math.max.apply(null, segs.map(function (s) { return len(sub(s[0], s[1])); })) };
    });
    var most = Math.max.apply(null, out.map(function (r) { return r.size; }));
    return out.filter(function (r) { return r.ends.length && r.size >= 0.5 * most; });     // a short stud beside a rod is not a second rod
  }

  // ---------- which end is outside ----------

  function straight(rod) {
    var e = rod.ends;
    return e.length === 2 && dot(e[0].dir, e[1].dir) < -0.99999 && len(cross(sub(e[0].tip, e[1].tip), e[0].dir)) < 0.1 * e[0].r + 1e-4;
  }
  /* The end whose flat face was clicked, or null. */
  function clickedEnd(rod, hit) {
    var on = !hit.normal ? [] : rod.ends.filter(function (c) {
      var d = sub(hit.position, c.tip);
      return Math.abs(dot(unit(hit.normal), c.dir)) > 0.999 && Math.abs(dot(d, c.dir)) < 0.002 && len(d) < 1.2 * c.r + 0.001;
    });
    return on.length === 1 ? on[0] : null;
  }
  function isU(rod) {                            // both ends stick out the same way, equally long
    var e = rod.ends;
    return e.length === 2 && dot(e[0].dir, e[1].dir) > 0.99 && Math.min(e[0].leg, e[1].leg) > 0.8 * Math.max(e[0].leg, e[1].leg);
  }
  function distance(p, rod) { return Math.min.apply(null, rod.segs.map(function (s) { return toLine(p, s); })); }

  /* The end or ends to mark, or null when the shape alone does not say it.
   * eye: where the user looks from. hit: a clicked point with its face direction. */
  function outer(rod, eye, hit) {
    var e = rod.ends, on = hit && clickedEnd(rod, hit);
    if (on) return [on];                         // the end face itself was clicked: no question left
    var up = e.slice().sort(function (a, b) { return b.dir.z - a.dir.z; });
    if (e.length === 1) return e[0].dir.z > 0.2 && e[0].leg >= 0.6 * rod.size && rod.segs.length === 1 ? e : null;
    if (e.length !== 2) return null;
    if (straight(rod)) {
      if (up[0].dir.z >= 0.2) return [up[0]];
      var p = hit ? hit.position : eye; if (!p) return null;
      var a = len(sub(p, e[0].tip)), b = len(sub(p, e[1].tip)), L = len(sub(e[0].tip, e[1].tip));
      return Math.abs(a - b) < (hit ? 0.1 : 0.25) * L ? null : [a < b ? e[0] : e[1]];
    }
    if (isU(rod)) return e;
    var long = e[0].leg >= e[1].leg ? e[0] : e[1], short = long === e[0] ? e[1] : e[0];      // a hook: its tail is the short part
    if (long.leg < 1.25 * short.leg || (long.dir.z < -0.5 && short.dir.z > 0.5)) return null;
    return [long];
  }

  // ---------- what the plugin asks ----------

  function boxOf(list) {
    var lo = V(Infinity, Infinity, Infinity), hi = V(-Infinity, -Infinity, -Infinity);
    list.forEach(function (p) { ["x", "y", "z"].forEach(function (a) { lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); }); });
    return { min: lo, max: hi };
  }
  function sameBox(a, b) { return ["x", "y", "z"].every(function (k) { return Math.abs(a.min[k] - b.min[k]) <= 0.0005 && Math.abs(a.max[k] - b.max[k]) <= 0.0005; }); }

  /* Does the file put this object at exactly this place? Its placements are stored in full precision. */
  async function placed(f, it, move) {
    var T = f.table, H = f.head, list = [];
    for (var i = 1; i < T.length; i += 5) if (T[i] === it.id) list.push(i - 1);
    return (await f.run([it], function () {
      if (!list.length || it.id >= H.entities.n) throw new Error("no shape");
      return { ok: sameBox(boxOf(cornersOf(f, it.id, list, move)), it.box) };
    }))[0].ok === true;
  }
  function cornersOf(f, id, list, move) {
    var T = f.table, H = f.head, out = [], world = place(f, H.entities.p + 64 * id + 16);
    list.forEach(function (k) {
      var def = T[k + 2], d = H.defs.p + 32 * def, m = times(world, place(f, H.places.p + 48 * T[k]));
      if (def >= H.defs.n || T[k] >= H.places.n) throw new Error("bad table");
      if (move) m = times(move, m);
      var lo = f.v3(d + 8), hi = f.v3(d + 20);
      for (var c = 0; c < 8; c++) out.push(apply(m, V(c & 1 ? hi.x : lo.x, c & 2 ? hi.y : lo.y, c & 4 ? hi.z : lo.z)));
    });
    return out;
  }

  /* items: [{ id, box }], box from Trimble. move: the placement of the model in the view, or null.
   * Gives for each item { rods } or { error }. */
  async function rods(f, items, move) {
    var by = new Map(items.map(function (it) { return [it.id, []]; })), T = f.table;
    for (var i = 1; i < T.length; i += 5) { var l = by.get(T[i]); if (l) l.push(i - 1); }
    return f.run(items, function (it) {
      var list = by.get(it.id), H = f.head, corners = [], shafts = [];
      if (!list.length || it.id >= H.entities.n) throw new Error("no shape");
      var world = place(f, H.entities.p + 64 * it.id + 16);
      list.forEach(function (k) {
        var def = T[k + 2], d = H.defs.p + 32 * def, m = times(world, place(f, H.places.p + 48 * T[k]));
        if (def >= H.defs.n || T[k] >= H.places.n) throw new Error("bad table");
        if (move) m = times(move, m);
        var lo = f.v3(d + 8), hi = f.v3(d + 20);
        for (var c = 0; c < 8; c++) corners.push(apply(m, V(c & 1 ? hi.x : lo.x, c & 2 ? hi.y : lo.y, c & 4 ? hi.z : lo.z)));
        var local = f.shapes.get(def);
        if (!local) { local = shaftsOf(shapeOf(f, f.u8(d), f.u32(d + 4))); f.shapes.set(def, local); if (f.shapes.size > 5000) f.shapes.clear(); }
        local.forEach(function (s) {
          shafts.push({ r: s.r, segs: s.segs.map(function (g) { return [apply(m, g[0]), apply(m, g[1])]; }), caps: s.caps.map(function (c) { return { tip: apply(m, c.tip), dir: unit(turn(m, c.dir)), leg: c.leg, r: c.r }; }) });
        });
      });
      if (!sameBox(boxOf(corners), it.box)) throw new Error("box differs");       // not proven to be this object at this place
      var found = rodsOf(shafts);
      if (!found.length) throw new Error("no rod shape");
      return { rods: found };
    });
  }

  /* Placement as Trimble gives it: mm, with the up axis and the x direction. */
  function moveOf(p) {
    if (!p) return null;
    var z = unit(p.axis || V(0, 0, 1)), x = unit(p.refDirection || V(1, 0, 0)), o = p.position || V(0, 0, 0);
    if (p.scale && Math.abs(p.scale - 1) > 1e-9) return null;
    return { p: V(o.x / 1000, o.y / 1000, o.z / 1000), x: x, y: cross(z, x), z: z };
  }

  var api = { open: open, rods: rods, placed: placed, outer: outer, clickedEnd: clickedEnd, isU: isU, distance: distance, straight: straight, moveOf: moveOf, shaftsOf: shaftsOf, rodsOf: rodsOf };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RodBrep = api;
})(typeof window !== "undefined" ? window : globalThis);

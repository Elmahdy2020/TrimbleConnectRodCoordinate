/* Pure maths for the marks. No Trimble calls here, so it can be tested alone.
 * All lengths are metres. X = East, Y = North, Z = up.
 *
 * The viewer gives only the outer box of an object, never its shape. And the box can be
 * too BIG: Trimble keeps one shape for equal rods and turns it, then boxes the turned box.
 * A 24 x 400 x 24 mm wall rod can report 330 x 418 x 24 mm. Two facts stay exact:
 *   1. The middle of the box is the middle of the object.
 *   2. A click gives a point on a face and the direction that face points.
 * So for any rod, box or plate, at any angle:
 *   face centre = box middle + (distance from box middle to the face) x (face direction) */
(function (root) {
  "use strict";

  var AX = ["x", "y", "z"];
  var ROUND = 1.02;                  // box of a straight round rod is square across
  var HEX = 2 / Math.sqrt(3) + 0.01; // hex nut: across corners / across flats
  var MAX_ROD_WIDTH = 0.15;          // wider than this is not a rod
  var MIN_SLENDER = 1.5;
  var NEEDS_CLICK = "Click its outer end.";
  var NOT_SURE = "Could not see which end is outside. Look at the mark and press Switch end if it is wrong.";
  var ROD_NAME = /rod|bolt|anchor|stud|dowel|rebar|\bbar\b|fastener|thread|\bM\s?\d{2}/i, NOT_ROD = /nut|washer|plate|template|cage|footing|wall|slab|dome/i;

  /* true: a rod, marked on its outer end. false: some other object, marked on a face.
   * undefined: the model does not say, so the shape decides. */
  function isRod(name, cls, dia) {
    name = name || ""; cls = cls || "";
    if (NOT_ROD.test(name) && !/rod|bolt|stud|dowel|rebar/i.test(name) && !(/anchor/i.test(name) && !/plate|cage|nut|washer/i.test(name))) return false;
    if (dia > 0 || ROD_NAME.test(name) || /FASTENER|REINFORCINGBAR/i.test(cls)) return true;
    return /SLAB|WALL|FOOTING|PLATE|ROOF|STAIR|COVERING|SITE|BUILDING$|STOREY|SPACE|PROJECT/i.test(cls) ? false : undefined;
  }

  function validBox(box) {
    if (!box || !box.min || !box.max) return false;
    return AX.every(function (a) {
      return Number.isFinite(box.min[a]) && Number.isFinite(box.max[a]) && box.max[a] >= box.min[a];
    });
  }
  function middle(box) {
    return { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (box.min.z + box.max.z) / 2 };
  }
  function size(box) { return { x: box.max.x - box.min.x, y: box.max.y - box.min.y, z: box.max.z - box.min.z }; }
  function add(p, d, k) { return { x: p.x + d.x * k, y: p.y + d.y * k, z: p.z + d.z * k }; }
  function sub(a, b) { return add(a, b, -1); }
  function dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
  function len(a) { return Math.sqrt(dot(a, a)); }

  /* Rod diameter in metres from its properties or its name, or 0 if unknown. */
  function diameterOf(props) {
    var found = 0;
    ((props && props.properties) || []).forEach(function (set) {
      ((set && set.properties) || []).forEach(function (p) {
        if (found || !/diam/i.test(p.name) || /hole|washer|head|nut/i.test(p.name)) return;
        var v = parseFloat(p.value);
        if (v > 0 && v < 1) v *= 1000;
        if (v >= 5 && v <= 150) found = v / 1000;
      });
    });
    if (!found) {
      var texts = [props && props.product && props.product.name];
      ((props && props.properties) || []).forEach(function (set) {
        ((set && set.properties) || []).forEach(function (p) { if (/profile|size/i.test(p.name) && !/hole|washer|head|nut/i.test(p.name)) texts.push(p.value); });
      });
      texts.forEach(function (t) {
        var name = found ? null : /(?:^|[^A-Z0-9])(?:M|D|Ø|⌀|RD|ROD)\s?-?(\d{2,3})(?![\d.,]|\s?[x*]\s?\d+\s?[x*])/i.exec(String(t || ""));
        if (name && Number(name[1]) >= 5 && Number(name[1]) <= 150) found = Number(name[1]) / 1000;
      });
    }
    return found;
  }

  /* Rod length in metres from its properties, or 0. */
  function lengthOf(props) {
    var found = 0;
    ((props && props.properties) || []).forEach(function (set) {
      ((set && set.properties) || []).forEach(function (p) {
        if (!/length/i.test(p.name) || /hole|thread|embed|hook|project|bend|cut|weld/i.test(p.name)) return;
        var v = parseFloat(p.value);
        if (v >= 20) v /= 1000;                  // given in mm
        if (v >= 0.05 && v < 20 && (!found || /nominal/i.test(p.name))) found = v;
      });
    });
    return found;
  }

  /* ok    - proven: a straight rod along E, N or up. Its size, or its length, fits the box.
   * check - looks like one, but the box alone does not prove it. Never marked without a click.
   * hold  - angled, bent or not a rod */
  function classify(box, dia, length) {
    var s = size(box), o = AX.slice().sort(function (a, b) { return s[b] - s[a]; });
    var long = s[o[0]], wide = s[o[1]], thin = s[o[2]], ratio = thin > 0 ? wide / thin : Infinity;
    if (long < MIN_SLENDER * wide || ratio > HEX || wide > MAX_ROD_WIDTH) return { status: "hold", axis: null, reason: NEEDS_CLICK };
    if (dia) {
      if (ratio <= ROUND && wide <= 1.01 * dia + 0.0002 && thin >= 0.95 * dia) return { status: "ok", axis: o[0], reason: "" };
      // Wider, for example with its nut: a rod that leans a little can fill the same box, so one click has to prove it.
    }
    return { status: "check", axis: o[0], reason: NEEDS_CLICK };
  }

  function endOf(box, axis, side) {              // side -1 or +1
    var dir = { x: 0, y: 0, z: 0 }; dir[axis] = side;
    return { tip: add(middle(box), dir, size(box)[axis] / 2), dir: dir };
  }

  /* Which end is outside? Up for a vertical rod. For a rod in a wall it is the end
   * nearest to the person looking: the other one is inside the wall. */
  function outerEnd(box, axis, eye) {
    if (axis === "z") return { side: 1, sure: true };
    if (!eye) return { side: 1, sure: false };
    var a = len(sub(eye, endOf(box, axis, -1).tip)), b = len(sub(eye, endOf(box, axis, 1).tip));
    return { side: b <= a ? 1 : -1, sure: Math.abs(a - b) >= 0.25 * size(box)[axis] };
  }

  /* The same rod, other end. The middle of the box is the middle of the rod. */
  function otherEnd(m) {
    var c = middle(m.box);
    return { tip: add(c, sub(m.tip, c), -1), dir: { x: -m.dir.x, y: -m.dir.y, z: -m.dir.z } };
  }
  function topOf(box) {
    var c = middle(box);
    return { tip: { x: c.x, y: c.y, z: box.max.z }, dir: { x: 0, y: 0, z: 1 } };
  }

  function setEnd(m, end) {
    m.tip = end.tip; m.dir = end.dir;
    return m;
  }

  /* Many models place each rod by its start point. That point and the box middle give the
   * axis, the length and both ends of a rod at any angle, with no click. It is used only
   * when proven: the rod it describes must fill its box exactly, or have the same length
   * as a rod that did (Trimble's box can be too big for repeated shapes). */
  function axisFrom(box, pos, dia, lengths, length) {
    if (!pos || !AX.every(function (a) { return Number.isFinite(pos[a]); })) return null;
    var c = middle(box), s = size(box), v = sub(c, pos), h = len(v);
    if (h < 0.04 || AX.some(function (a) { return Math.abs(v[a]) > s[a] / 2 + 0.002; })) return null;
    var u = unit(v), lo = Infinity, hi = -Infinity, most = 0, least = Infinity;
    function across(a) { return Math.sqrt(Math.max(0, 1 - u[a] * u[a])); }
    AX.forEach(function (a) {
      most = Math.max(most, Math.abs(u[a]) / Math.max(across(a), 0.05)); least = Math.min(least, Math.abs(u[a]) / Math.max(across(a), 0.05));
      if (across(a) < 0.1) return;
      var d = (s[a] - 2 * Math.abs(v[a])) / across(a);
      lo = Math.min(lo, d); hi = Math.max(hi, d);
    });
    var d = (lo + hi) / 2;
    // Leaning nearly the same to E, N and up, a shorter and thicker rod fills the same box: then the size must be known.
    if (length > 0 && Math.abs(2 * h - length) > 0.0003) return null;        // the model gives another length
    var fills = (length > 0 || (hi - lo <= 0.0003 && dia > 0 && Math.abs(d - dia) <= 0.01 * dia)) && (dia > 0 || most - least > 0.5) && hi - lo <= 0.001 && d > 0.004 && d <= MAX_ROD_WIDTH && 2 * h >= 3 * d && (!dia || Math.abs(d - dia) <= 0.03 * dia + 0.0005) &&
      AX.every(function (a) { return Math.abs(s[a] - 2 * Math.abs(v[a]) - d * across(a)) <= 0.001; });
    function same(l) { return Math.abs(l.length - 2 * h) <= 0.0003 && (!l.dia || !dia || Math.abs(l.dia - dia) < 0.0005); }
    var known = lengths.some(same);
    if (fills && !known) lengths.push({ length: 2 * h, dia: dia || d });
    if (!fills && !(known && AX.every(function (a) { return s[a] >= 2 * Math.abs(v[a]) + dia * across(a) - 0.001; }))) return null;
    return { dir: u, half: h };
  }
  /* The outer end of a known axis: the upper one, or for a level rod the one nearest the viewer. */
  function outerOf(box, axis, eye) {
    var c = middle(box), u = axis.dir, sure = true, back = u.z < 0;
    if (Math.abs(u.z) < 0.2) {
      var a = eye ? len(sub(eye, add(c, u, -axis.half))) : 0, b = eye ? len(sub(eye, add(c, u, axis.half))) : 0;
      back = a < b; sure = Math.abs(a - b) >= 0.5 * axis.half;
    }
    if (back) u = add({ x: 0, y: 0, z: 0 }, u, -1);
    return { tip: add(c, u, axis.half), dir: u, sure: sure };
  }

  function nearEnd(box, axis, p) {               // the end on the side of the click
    var c = middle(box), u = dot(sub(p, c), axis.dir) < 0 ? add({ x: 0, y: 0, z: 0 }, axis.dir, -1) : axis.dir;
    return { tip: add(c, u, axis.half), dir: u };
  }
  function halfOf(box, tip) { return len(sub(tip, middle(box))); }

  /* Rods that point the same way as a clicked one, from those still waiting for a click.
   * Level rods must also start on the same wall face, or their outer end may be the other one. */
  function sameWay(m, others) {
    var c = middle(m.box), s = size(m.box);
    // A rod leaning the other way has the same box. So only rods along E, N or up are sure.
    if (!AX.some(function (a) { return Math.abs(m.dir[a]) > 0.9999999; })) return [];
    return others.filter(function (o) {
      var k = size(o.box);
      return o.key !== m.key && Math.abs((o.dia || 0) - (m.dia || 0)) < 0.0005 && AX.every(function (a) { return Math.abs(k[a] - s[a]) <= 0.0002; }) &&
        (Math.abs(m.dir.z) >= 0.2 || Math.abs(dot(sub(middle(o.box), c), m.dir)) <= 0.02);
    });
  }
  function moveEnd(m, o) { return { tip: add(middle(o.box), sub(m.tip, middle(m.box)), 1), dir: m.dir }; }

  /* Nuts, washers and plates that sit around a rod are dropped, so one rod gets one mark. */
  function analyse(items, eye, lengths) {
    lengths = lengths || [];
    items.forEach(function (it) { if (it.rod !== false) axisFrom(it.box, it.pos, it.dia, lengths, it.len); });   // learn the lengths first
    var all = items.map(function (it) {
      var c = classify(it.box, it.dia, it.len), m = Object.assign({}, it, c);
      var known = it.rod !== false && c.status !== "ok" ? axisFrom(it.box, it.pos, it.dia, lengths, it.len) : null;
      if (known) {
        var end = outerOf(it.box, known, eye);
        m.axis = null; m.straight = true; m.status = end.sure ? "ok" : "check"; m.reason = end.sure ? "" : NOT_SURE;
        return setEnd(m, end);
      }
      if (!c.axis || it.rod === false) {
        m.axis = null;
        if (!it.rod) {
          m.top = true; m.status = it.rod === false ? "ok" : "check";
          m.reason = it.rod === false ? "" : "Top centre of this part. If it is a rod, click its round end.";
        }
        return setEnd(m, topOf(it.box));
      }
      m.straight = true;
      var pick = outerEnd(it.box, c.axis, eye);
      m.side = pick.side;
      if (!pick.sure) { m.status = "check"; m.reason = NOT_SURE; }
      else if (c.axis !== "z" && !m.reason) m.reason = "Marked the end nearest to you.";
      return setEnd(m, endOf(it.box, c.axis, pick.side));
    });
    rowEnds(all, eye);
    function longest(m) { var s = size(m.box); return Math.max(s.x, s.y, s.z); }
    function inside(p, box) { return AX.every(function (a) { return p[a] >= box.min[a] && p[a] <= box.max[a]; }); }
    var joined = 0;
    var marks = all.filter(function (m) {
      if (m.status !== "hold" && !m.top) return true;
      var c = middle(m.box);
      var part = all.some(function (r) {
        if (r === m || longest(m) >= longest(r) || !inside(c, r.box)) return false;
        if (r.axis) return AX.every(function (a) { return a === r.axis || Math.abs(c[a] - middle(r.box)[a]) < 0.002; });
        return longest(m) < 0.15 && longest(m) < 0.4 * longest(r);
      });
      if (part) joined++;
      return !part;
    });
    return { marks: marks, joined: joined };
  }

  /* Exact centre of the end face the user tapped, for a rod at any angle.
   * p = tapped point, n = direction the tapped face points. */
  function tapEnd(box, p, n, dia) {
    var bad = { error: "Click the flat outer end of the rod." };
    var c = middle(box), s = size(box);
    if (!p || !AX.every(function (a) { return Number.isFinite(p[a]); })) return bad;
    var small = { x: p.x / 1000, y: p.y / 1000, z: p.z / 1000 };
    function on(q) { return AX.every(function (a) { return q[a] >= box.min[a] - 0.005 && q[a] <= box.max[a] + 0.005; }); }
    if (!on(p)) { if (on(small)) p = small; else return bad; }   // the tap may come in millimetres
    var l = n ? len(n) : 0;
    if (!(l > 0.5)) {                                            // no face direction: straight rods only
      var k0 = classify(box, dia).axis;
      if (!k0) return bad;
      var near = endOf(box, k0, p[k0] >= c[k0] ? 1 : -1);
      return len(sub(p, near.tip)) <= 0.15 ? { tip: near.tip, dir: near.dir, bent: false, miss: len(sub(p, near.tip)) } : bad;
    }
    n = { x: n.x / l, y: n.y / l, z: n.z / l };
    var h = dot(sub(p, c), n);
    if (h < 0) { n = add({ x: 0, y: 0, z: 0 }, n, -1); h = -h; }

    // A straight rod with this axis and length must fill the box exactly. If it
    // does not, the tap was on the side, on a nut, or the rod is bent.
    var tip = add(c, n, h), miss = len(sub(p, tip)), lo = Infinity, hi = -Infinity;
    AX.forEach(function (a) {
      var across = Math.sqrt(Math.max(0, 1 - n[a] * n[a]));
      if (across < 0.05) return;
      var d = (s[a] - 2 * h * Math.abs(n[a])) / across;
      lo = Math.min(lo, d); hi = Math.max(hi, d);
    });
    var main = AX.reduce(function (a, b) { return Math.abs(n[b]) > Math.abs(n[a]) ? b : a; });
    var square = 2 * h * Math.sqrt(Math.max(0, 1 - n[main] * n[main])) < 0.0005;   // leans under half a millimetre
    var fits = lo > 0 && (square ? hi / lo <= HEX : hi - lo <= Math.max(0.002, 0.08 * hi));
    // On an angled rod a nut in the same object moves the box middle off the axis, by
    // up to 10 mm, and the box alone cannot show it. Only the known rod size can.
    var known = dia || 0;
    if (dia && hi < 0.9 * dia) dia = 0;                          // that size is not this rod's
    var unsure = !square && !dia;
    if (!square && dia && hi > dia * 1.03) fits = false;
    if (fits && hi <= MAX_ROD_WIDTH && 2 * h >= MIN_SLENDER * hi && miss <= hi * 0.55 + 0.001) {
      return { tip: tip, dir: n, bent: false, unsure: unsure, size: hi, miss: miss };
    }

    var other = square ? null : tapEndWithNut(box, p, n, dia);
    if (other) return other;
    // The box is too big for this rod: Trimble turned a shared shape. Its middle is still
    // right. A side click cannot pass here, because the middle is only a radius away.
    if (h >= 0.25 * len(s) && 2 * h >= MIN_SLENDER * dia && miss <= (known ? known * 0.55 + 0.001 : MAX_ROD_WIDTH / 2)) {
      return { tip: tip, dir: n, bent: false, unsure: !known, loose: true, size: known, miss: miss };
    }

    // L, J and U bolts: the leg that was tapped runs along an edge of the box.
    if (!square || Math.abs(h - s[main] / 2) > 0.003) return bad;
    // Its legs do not line up with the box: only the clicked point itself is certain.
    var asClicked = known && h >= 2 * known ? { tip: add(p, n, 0), dir: n, bent: true, clicked: true, off: known / 2, miss: 0 } : bad;
    if (AX.some(function (a) { return s[a] > s[main]; })) return asClicked;
    var cross = AX.filter(function (a) { return a !== main; });
    var thin = Math.min(s[cross[0]], s[cross[1]]);
    if (known && thin > known * 1.03) return asClicked;
    var d = thin;
    if (!(d > 0) || d > MAX_ROD_WIDTH || s[main] < 3 * d) return bad;
    tip = endOf(box, main, n[main] > 0 ? 1 : -1).tip;
    cross.forEach(function (a) {
      if (s[a] <= d * 1.05) return;
      var low = box.min[a] + d / 2, high = box.max[a] - d / 2;
      tip[a] = Math.abs(p[a] - low) < Math.abs(p[a] - high) ? low : high;
    });
    miss = len(sub(p, tip));
    return miss <= d * 0.55 + 0.001 ? { tip: tip, dir: n, bent: true, miss: miss } : bad;
  }

  function faceName(n) {
    return n.z > 0.9998 ? "top face" : n.z < -0.9998 ? "bottom face" : Math.abs(n.z) < 0.02 ? "side face" : "sloped face";
  }
  /* Centre of the clicked face of a box, plate or other regular object, turned any way. */
  function faceCentre(box, p, n, rod) {
    if (!n) return Object.assign(topOf(box), { face: "top face", status: "ok", reason: "" });
    var c = middle(box), s = size(box), h = dot(sub(p, c), n), hit = { tip: add(c, n, h), dir: n, face: faceName(n), status: "ok", reason: "" };
    // A face square to E, N or up must lie on that side of the box. If not, it is a step or a hole.
    var a = AX.filter(function (k) { return Math.abs(n[k]) > 0.9999; })[0];
    if (h <= 0 || (a && Math.abs(h - s[a] / 2) > 0.003 + len(s) * Math.sqrt(Math.max(0, 1 - n[a] * n[a])))) {
      hit.status = "check"; hit.reason = "This object is not a plain box or plate, so this may not be the centre of that face.";
    } else if (rod === undefined && Math.abs(n.z) < 0.9998 && 2 * h <= 0.06 && len(s) >= 6 * h) {
      hit.status = "check"; hit.reason = "If this is a rod, click its end instead.";
    }
    return hit;
  }

  /* Size of a box if the point is in or on it, else Infinity. */
  function roomAt(box, p) {
    if (!p || !AX.every(function (a) { return p[a] >= box.min[a] - 0.005 && p[a] <= box.max[a] + 0.005; })) return Infinity;
    return len(size(box));
  }

  /* Could this click be on a rod at all? For objects whose name does not say. */
  function maybeRod(box, p, n) {
    if (classify(box, 0).axis || !n || !(len(n) > 0.5)) return true;
    n = unit(n);
    var c = middle(box), h = dot(sub(p, c), n);
    return Math.abs(h) <= MAX_ROD_WIDTH / 2 || len(sub(p, add(c, n, h))) <= MAX_ROD_WIDTH / 2;
  }

  /* Rods of one shape turned the same way (or mirrored) have the same box. So once one
   * end is known, a click ANYWHERE on the next such rod is enough: the clicked point and
   * face must fit exactly one of the mirrored directions. Otherwise null. */
  function likeKnown(box, p, n, dia, known) {
    if (!known || !p || !n || !(len(n) > 0.5)) return null;
    var s = size(box), k = size(known.box), c = middle(box), r = (dia || known.dia || 0.03) / 2, found = null, clash = false;
    if (AX.some(function (a) { return Math.abs(s[a] - k[a]) > 0.0002; })) return null;
    n = unit(n);
    var reach = sub(known.tip, middle(known.box));
    for (var i = 0; i < 8; i++) {
      var v = { x: reach.x * (i & 1 ? -1 : 1), y: reach.y * (i & 2 ? -1 : 1), z: reach.z * (i & 4 ? -1 : 1) }, u = unit(v);
      var q = sub(p, c), along = dot(q, u);
      if (along < 2 * r || along > len(v) + 0.001 || Math.abs(dot(n, u)) > 0.001 || len(sub(q, add({ x: 0, y: 0, z: 0 }, u, along))) > r + 0.0005) continue;
      if (found && len(sub(found.dir, u)) * len(v) > 0.0002) clash = true;
      found = { tip: add(c, v, 1), dir: u };
    }
    return clash ? null : found;
  }

  /* A click on the SIDE of a rod whose length and diameter the model gives. The clicked
   * face is square to the rod, and the rod runs through the box middle.
   *  - box fits the rod tightly: its three sizes give the direction, the click gives the way
   *  - rod is level (box exactly one diameter high): the clicked face alone gives the direction
   *  - otherwise the line from the box middle to the clicked spot, which is a few mm off: "off" */
  function solveSide(box, p, n, dia, length, name) {
    if (!dia || !length || !p || !n || !(len(n) > 0.5) || /nut/i.test(name || "")) return null;
    n = unit(n);
    var c = middle(box), s = size(box), r = dia / 2, h = dot(sub(p, c), n), w = sub(add(p, n, -h), c), t = len(w), O = { x: 0, y: 0, z: 0 };
    function across(u, a) { return Math.sqrt(Math.max(0, 1 - u[a] * u[a])); }
    function fits(u, slack) { return AX.every(function (a) { return length * Math.abs(u[a]) + dia * across(u, a) <= s[a] + slack; }); }
    function onAxis(u) {
      var q = sub(p, c), k = dot(q, u);
      return k > 0 && k <= length / 2 + 0.002 && len(sub(q, add(O, u, k))) <= r + 0.001;
    }
    function end(u) { return { tip: add(c, u, length / 2), dir: u }; }
    var straight = h <= r + 0.0005 && h >= 0.9 * r - 0.0005 && t >= dia;
    // Tight box. The sizes give the lean, the clicked face its signs. Nearly along the grid
    // two signs can both fit: then it is not certain and falls through to "off".
    var m = {}, sum = 0;
    AX.forEach(function (a) {
      var lo = 0, hi = length / Math.hypot(length, dia);
      if (s[a] > dia) for (var i = 0; i < 50; i++) { var x = (lo + hi) / 2; if (length * x + dia * Math.sqrt(1 - x * x) < s[a]) lo = x; else hi = x; }
      m[a] = lo; sum += lo * lo;
    });
    if (straight && Math.abs(sum - 1) <= 0.004) {
      var can = [];
      for (var j = 0; j < 8; j++) {
        var u = unit({ x: j & 1 ? -m.x : m.x, y: j & 2 ? -m.y : m.y, z: j & 4 ? -m.z : m.z }), miss = dot(u, n);
        if (Math.abs(miss) > 0.003) continue;
        u = unit(add(u, n, -miss));
        if (onAxis(u) && fits(u, 0.0015)) can.push({ u: u, miss: Math.abs(miss) });
      }
      can.sort(function (a, b) { return a.miss - b.miss; });
      if (can.length && !can.some(function (k) { return k.miss < can[0].miss + 0.0005 && len(sub(k.u, can[0].u)) * length / 2 > 0.0005; })) return end(can[0].u);
    }
    // Level, or in another plane of the grid.
    for (var i = 0; straight && i < 3; i++) {
      var a = AX[i];
      if (s[a] > dia + 0.0005 || s[a] < 0.93 * dia || s[a] - 2 * h > 0.001 || Math.abs(n[a]) > 0.9) continue;
      var e = { x: 0, y: 0, z: 0 }; e[a] = 1;
      var v = unit({ x: e.y * n.z - e.z * n.y, y: e.z * n.x - e.x * n.z, z: e.x * n.y - e.y * n.x });
      if (dot(v, w) < 0) v = add(O, v, -1);
      if (onAxis(v) && fits(v, 0.0015)) return end(v);
    }
    if (/\b[LJUV]\W?(bolt|anchor|rod|shape)|bent|hook/i.test(name || "")) {
      // L or J bolt standing up: the clicked leg is vertical and its top is the top of the box.
      if (Math.abs(n.z) > 0.002 || p.z < c.z) return null;
      return { tip: { x: p.x - n.x * r, y: p.y - n.y * r, z: box.max.z }, dir: { x: 0, y: 0, z: 1 }, off: 0.42 * r, bent: true };
    }
    if (!straight || t < 2 * dia) return null;
    var off = 0.42 * r * (length / 2) / t + 0.001, g = unit(w);
    return fits(g, off) ? Object.assign(end(g), { off: off }) : null;
  }

  /* Selected level rods in a row or grid on one wall, never clicked: they stand square to
   * the line through their middles. Sure when that direction fills the box exactly. */
  function rowEnds(marks, eye) {
    var left = marks.filter(function (m) { return m.status === "hold" && m.rod && m.dia && m.len && Math.abs(size(m.box).z - m.dia) <= 0.0005 + 0.07 * m.dia; });
    while (left.length) {
      var first = left[0], group = [first], s = size(first.box);
      for (var i = 0; i < group.length; i++) left.forEach(function (o) {
        var k = size(o.box);
        if (group.indexOf(o) < 0 && Math.abs(o.len - first.len) < 0.001 && AX.every(function (a) { return Math.abs(k[a] - s[a]) <= 0.0005; }) && len(sub(middle(o.box), middle(group[i].box))) <= 1.5) group.push(o);
      });
      left = left.filter(function (o) { return group.indexOf(o) < 0; });
      var c = middle(first.box), best = null, far = 0;
      group.forEach(function (o) { var d = sub(middle(o.box), c); d.z = 0; if (len(d) > far) { far = len(d); best = d; } });
      if (far < 0.05) continue;
      var u = unit({ x: best.y, y: -best.x, z: 0 });
      if (group.some(function (o) { return Math.abs(dot(sub(middle(o.box), c), u)) > 0.002; })) continue;
      function reach(a) { return first.len * Math.abs(u[a]) + first.dia * Math.sqrt(1 - u[a] * u[a]); }
      if (reach("x") > s.x + 0.0015 || reach("y") > s.y + 0.0015) continue;
      var sure = Math.abs(reach("x") - s.x) <= 0.0005 && Math.abs(reach("y") - s.y) <= 0.0005;
      group.forEach(function (o) {
        var end = outerOf(o.box, { dir: u, half: o.len / 2 }, eye);
        o.axis = null; o.straight = true; o.status = sure && end.sure ? "ok" : "check";
        o.reason = !end.sure ? NOT_SURE : sure ? "" : "Worked out from the row of rods: taken as square to the wall. Click the rod to be sure.";
        setEnd(o, end);
      });
    }
  }

  /* One click on anything. Gives the point to mark, or the view that shows the rod end. */
  function clickPoint(box, p, n, rod, dia, length) {
    var small = p && { x: p.x / 1000, y: p.y / 1000, z: p.z / 1000 };
    function on(q) { return q && AX.every(function (a) { return q[a] >= box.min[a] - 0.005 && q[a] <= box.max[a] + 0.005; }); }
    if (!on(p)) { if (on(small)) p = small; else return { error: "Click the object itself." }; }
    n = n && len(n) > 0.5 ? unit(n) : null;
    var c = middle(box), kind = classify(box, dia, length);
    if (rod === false || (!rod && !kind.axis)) return faceCentre(box, p, n, rod);
    var hit = tapEnd(box, p, n, dia);
    if (!hit.error) {
      var ok = n && proven(box, hit, dia, length);
      return { tip: hit.tip, dir: hit.dir, straight: !hit.bent, status: ok ? "ok" : "check", reason: ok ? "" : "Now click 3 different spots around its side." };
    }
    if (kind.axis && (!n || Math.abs(n[kind.axis]) < 0.002)) {     // side of a rod along E, N or up
      var side = kind.axis === "z" || p[kind.axis] >= c[kind.axis] ? 1 : -1;
      return Object.assign(endOf(box, kind.axis, side), { straight: true, status: kind.status, reason: kind.reason });
    }
    // Side of an angled rod: its box may be too big, so do not guess. Show the end instead.
    var way = sub(add(p, n || { x: 0, y: 0, z: 0 }, -(dia || 0.03) / 2), c);
    if (len(way) < 0.03) way = sub(p, c);
    if (len(way) < 0.03) return { error: "Click the outer end of this rod." };
    way = unit(way);
    // Looking along the rod puts its end in the middle of the screen, whatever its length.
    var view = Math.abs(way.z) > 0.94 ? viewOf(p, way, { position: { x: way.x + 0.3, y: way.y - 0.6, z: way.z }, lookAt: { x: 0, y: 0, z: 0 } }, 1) : { position: add(c, way, len(size(box)) / 2 + 0.5), lookAt: c, upDirection: { x: 0, y: 0, z: 1 }, orthoSize: 0.3 };
    return { turn: view };
  }

  /* The face direction and plane of a clicked end are exact. Its centre is exact when the box
   * middle lies on the rod axis. That is proven when nothing sits on one side of the rod only:
   * the box is no bigger than the rod (or rod and nut), or the box middle is the rod's middle. */
  function proven(box, hit, dia, length) {
    if (hit.clicked) return false;
    if (hit.bent) return dia > 0;
    var s = size(box), n = hit.dir, k = AX.filter(function (a) { return Math.abs(n[a]) > 0.9999999; })[0];
    // Distance from the box middle to the plane of the clicked end: half the rod, or something sits on one side.
    var L = 2 * dot(sub(hit.tip, middle(box)), n), whole = length > 0 && Math.abs(L - length) <= 0.00002, straight = add(middle(box), n, L / 2);
    if (k) {
      var c = AX.filter(function (a) { return a !== k; }), w = Math.max(s[c[0]], s[c[1]]), t = Math.min(s[c[0]], s[c[1]]);
      if (w <= HEX * t && (dia ? t >= 0.9 * dia && w <= 2.6 * dia : w <= 0.08)) return true;
      if (whole && s[k] > L + 0.001) { hit.tip = straight; return true; }          // the box goes past the clicked end: only Trimble's too-big box does that
      return false;
    }
    // A nut would move the box middle and so the length. That does not show in a direction the rod hardly leans to.
    if (whole && AX.every(function (a) {
      if (Math.abs(n[a]) >= 0.04) return true;
      if (Math.abs(n[a]) > 0.00001) return false;
      return s[a] <= (dia ? 2.6 * dia : 0.08) || AX.some(function (b) {
        return Math.abs(n[b]) >= 0.04 && (n[b] > 0 ? box.max[b] - hit.tip[b] : hit.tip[b] - box.min[b]) > 1.5 * (dia || 0.05);
      });
    })) { hit.tip = straight; return true; }
    return !!(dia && !hit.loose && !hit.nut && !hit.unsure && hit.size <= 1.01 * dia + 0.0002);
  }

  /* Any rod at all, with nuts, plates, bends or no size in the model, from clicks only:
   * one on the round end (direction and plane) and three or more around the side. The axis is
   * the line at one same distance from all those side faces. The box is not used. */
  function fromTaps(end, taps, dia) {
    var u = unit(end.normal), e1 = unit(Math.abs(u.z) < 0.9 ? { x: u.y, y: -u.x, z: 0 } : { x: 0, y: u.z, z: -u.y });
    var e2 = { x: u.y * e1.z - u.z * e1.y, y: u.z * e1.x - u.x * e1.z, z: u.x * e1.y - u.y * e1.x }, rows = [];
    taps.forEach(function (t) {
      if (!t.normal || !(len(t.normal) > 0.5)) return;
      var n = unit(t.normal);
      if (Math.abs(dot(n, u)) > 0.0005) return;
      var r = [dot(n, e1), dot(n, e2), dot(sub(t.position, end.position), n), t.position];
      if (!rows.some(function (o) { return o[0] * r[0] + o[1] * r[1] > 0.98; })) rows.push(r);    // the same side again tells nothing new
    });
    var need = dia ? 3 : 4, best = 0, sol = null;
    if (rows.length < need) return { need: need - rows.length };
    for (var i = 0; i < rows.length; i++) for (var j = i + 1; j < rows.length; j++) for (var k = j + 1; k < rows.length; k++) {
      var A = rows[i], B = rows[j], C = rows[k];
      var a = A[0] - C[0], b = A[1] - C[1], c = B[0] - C[0], d = B[1] - C[1], D = a * d - b * c;
      if (Math.abs(D) <= best) continue;
      var f = A[2] - C[2], g = B[2] - C[2], x = (f * d - b * g) / D, y = (a * g - f * c) / D;
      best = Math.abs(D); sol = { x: x, y: y, r: A[2] - A[0] * x - A[1] * y };
    }
    if (best < 0.05) return { need: 1 };
    var tip = add(add(end.position, e1, sol.x), e2, sol.y), ok = sol.r > 0.002 && sol.r <= MAX_ROD_WIDTH / 2 &&
      (!dia || (sol.r <= dia / 2 + 0.0002 && sol.r >= 0.46 * dia)) && len(sub(end.position, tip)) <= 1.1 * sol.r &&
      rows.every(function (r) {
        var q = sub(r[3], tip), side = len(add(q, u, -dot(q, u)));
        return Math.abs(r[2] - r[0] * sol.x - r[1] * sol.y - sol.r) <= 0.0002 && side <= 1.09 * sol.r && dot(q, u) < 0.001;
      });
    return ok ? { tip: tip, dir: u } : { wrong: true };
  }

  /* An angled rod whose nut is part of the same object. The nut pushes the box out
   * near the outer end, so the box middle is no longer on the axis. The inner end is
   * still bare: its three box sides and the known size give a point on the axis. */
  function tapEndWithNut(box, p, n, dia) {
    if (!dia) return null;
    var inner = {}, r = dia / 2, all = 2 * Math.abs(dot(sub(p, middle(box)), n)), off = 0;
    AX.forEach(function (a) {
      var lean = all * Math.abs(n[a]);
      if (lean < 0.0005) { inner[a] = middle(box)[a]; return; }  // no lean this way: the middle is right
      if (lean < 0.7 * dia) off = 0.5 * dia;                     // the nut can hide the inner end this way
      var reach = r * Math.sqrt(Math.max(0, 1 - n[a] * n[a]));
      inner[a] = n[a] >= 0 ? box.min[a] + reach : box.max[a] - reach;
    });
    var long = dot(sub(p, inner), n), tip = add(inner, n, long), miss = len(sub(p, tip));
    if (long < MIN_SLENDER * dia || miss > r * 1.1) return null;
    var nutLike = AX.every(function (a) {        // what is left over must be no bigger than a nut
      var reach = r * Math.sqrt(Math.max(0, 1 - n[a] * n[a]));
      var over = n[a] >= 0 ? box.max[a] - tip[a] - reach : tip[a] - reach - box.min[a];
      return over > -0.001 && over < dia;
    });
    return nutLike ? { tip: tip, dir: n, bent: false, nut: true, off: off, miss: miss } : null;
  }

  function sameSize(a, b) {
    var s = size(a), t = size(b);
    return AX.every(function (k) { return Math.abs(s[k] - t[k]) <= 0.00005; });
  }
  /* What a solved rod teaches: where its end centre is from its box middle. A rod with the same box,
   * turned the same way, normally has it at the same place. But a hook or a nut can also sit on the
   * other side and give the very same box. So the click must rule out every such mirrored twin. */
  function learn(box, tip, dir, dia) { return { box: box, off: sub(tip, middle(box)), dir: unit(dir), dia: dia || 0 }; }
  function byFamily(box, p, n, dia, families) {
    if (!p || !n || !(len(n) > 0.5)) return null;
    n = unit(n);
    // A very small lean hides a nut on the other end: ask for more clicks instead.
    if (AX.some(function (a) { return Math.abs(n[a]) > 0.00001 && Math.abs(n[a]) < 0.1; })) return null;
    var reach = dia ? 0.52 * dia : MAX_ROD_WIDTH / 2;
    for (var i = 0; i < families.length; i++) {
      var f = families[i], tip = add(middle(box), f.off, 1);
      if (f.dia !== (dia || 0) || dot(f.dir, n) < 1 - 1e-9 || !sameSize(box, f.box)) continue;
      if (Math.abs(dot(sub(p, tip), n)) > 0.00003 || len(sub(p, tip)) > reach) continue;
      var h = dot(f.off, n), foot = add(middle(box), n, h), w = sub(f.off, { x: n.x * h, y: n.y * h, z: n.z * h }), sure = true;
      for (var k = 0; k < 16 && sure; k++) {
        var v = k & 8 ? { x: w.y, y: w.x, z: w.z } : w;
        var twin = add(foot, { x: k & 1 ? -v.x : v.x, y: k & 2 ? -v.y : v.y, z: k & 4 ? -v.z : v.z }, 1);
        if (len(sub(twin, tip)) > 0.0002 && len(sub(p, twin)) <= reach) sure = false;
      }
      if (sure) return { tip: tip, dir: n };
    }
    return null;
  }

  /* Camera that looks at a rod end from close by. It keeps the direction the user is
   * looking from, and turns only as far as needed to see the end face. */
  function unit(a) { return add({ x: 0, y: 0, z: 0 }, a, 1 / len(a)); }
  function viewOf(tip, dir, now, dist) {
    var look = lookOf(now), from = look && add({ x: 0, y: 0, z: 0 }, look, -1);
    if (!from || !(len(from) > 1e-9)) from = { x: 0.5, y: -0.7, z: 0.5 };
    var e = unit(from), flat = Math.hypot(e.x, e.y) > 0.05 ? unit({ x: e.x, y: e.y, z: 0 }) : { x: 0, y: -1, z: 0 }, aside = { x: -flat.y, y: flat.x, z: 0 };
    for (var i = 0; i < 40 && dot(e, dir) < 0.45; i++) e = unit(add(add(e, dir, 0.15), aside, dot(e, dir) < -0.98 ? 0.1 : 0));
    if (dot(flat, dir) < 0 && Math.hypot(dir.x, dir.y) > 0.05) flat = unit({ x: dir.x, y: dir.y, z: 0 });
    if (Math.abs(e.z) > 0.94) e = unit({ x: flat.x * 0.35, y: flat.y * 0.35, z: e.z > 0 ? 0.94 : -0.94 });   // never straight down: up would be undefined
    return { position: add(tip, e, dist), lookAt: { x: tip.x, y: tip.y, z: tip.z }, upDirection: { x: 0, y: 0, z: 1 }, orthoSize: dist * 0.58 };
  }

  function sameShape(a, b) {
    var s = size(a), t = size(b);
    return AX.every(function (k) { return Math.abs(s[k] - t[k]) <= 0.0015; });
  }
  /* Model metres to site mm, and back. The shift is in mm. */
  function toSite(p, s) {
    var a = (s.rotation || 0) * Math.PI / 180, c = Math.cos(a), n = Math.sin(a);
    return { e: (p.x * c - p.y * n) * 1000 + (s.shiftE || 0), n: (p.x * n + p.y * c) * 1000 + (s.shiftN || 0), z: p.z * 1000 };
  }
  function fromSite(q, s) {
    var a = (s.rotation || 0) * Math.PI / 180, c = Math.cos(a), n = Math.sin(a), e = (q.e - (s.shiftE || 0)) / 1000, o = (q.n - (s.shiftN || 0)) / 1000;
    return { x: e * c + o * n, y: -e * n + o * c, z: (q.z || 0) / 1000 };
  }

  /* Whole mm. A half goes up, also when the computer stores it as 0.49999. */
  function whole(v) { return Math.round(v + 1e-3) || 0; }

  function markText(mark, s) {
    var c = toSite(mark.tip, s);
    var t = "E " + whole(c.e) + "\nN " + whole(c.n);
    if (s.showLevel && !mark.noLevel) t += "\nZ " + whole(c.z);
    if (mark.status !== "ok") t += "\nCHECK";
    return t;
  }

  var OUR_TEXT = /^E -?\d+(\.\d+)?\nN -?\d+(\.\d+)?(\nZ -?\d+(\.\d+)?)?(\nCHECK)?$/;
  function isOurText(t) { return OUR_TEXT.test(String(t || "").replace(/\r/g, "")); }

  /* Which way the camera looks. Trimble may send lookAt, a direction or only a quaternion. */
  function lookOf(cam) {
    if (!cam || !cam.position) return null;
    var v = cam.lookAt ? sub(cam.lookAt, cam.position) : cam.direction, q = cam.quaternion;
    if (!v && q) {
      if (!Array.isArray(q)) q = [q.x, q.y, q.z, q.w];
      v = { x: -2 * (q[0] * q[2] + q[3] * q[1]), y: -2 * (q[1] * q[2] - q[3] * q[0]), z: 2 * (q[0] * q[0] + q[1] * q[1]) - 1 };
    }
    return v && len(v) > 1e-9 ? unit(v) : null;
  }

  /* Where the texts go. Rods on the left of their group get their text on the left, the others
   * on the right (Trimble writes a text away from its line). The texts of one side stand in a
   * column above each other, so no line runs through a text. Laid out for the view the user has
   * now, sizes in screen pixels: rows = lines of text, high = height of the view.
   * Every text also stays outside the ground or wall its rod stands in. */
  function labelPoints(tips, dist, dirs, view) {
    view = view || {};
    var n = tips.length, out = new Array(n), O = { x: 0, y: 0, z: 0 }, UP = { x: 0, y: 0, z: 1 };
    if (!n) return out;
    var mid = O; tips.forEach(function (t) { mid = add(mid, t, 1 / n); });
    var f = lookOf(view.cam), eye = f && view.cam.position;
    if (!f) { f = unit({ x: 0, y: 0.8, z: -0.6 }); eye = add(mid, f, -8); }
    var flat = view.cam && view.cam.projectionType === "ortho";
    var r = Math.hypot(f.x, f.y) > 0.001 ? unit({ x: f.y, y: -f.x, z: 0 }) : { x: 1, y: 0, z: 0 };
    var u = { x: r.y * f.z - r.z * f.y, y: r.z * f.x - r.x * f.z, z: r.x * f.y - r.y * f.x };
    var angle = view.cam && view.cam.fieldOfView > 1 && view.cam.fieldOfView < 170 ? view.cam.fieldOfView : 60;
    var focal = (view.high || 800) / 2 / Math.tan(angle * Math.PI / 360);
    var high = 29 * (view.rows || 3) + 10, wide = 190;           // one text in pixels
    // x, y: on the screen. z: distance, so that a step of 1/z on the screen is one metre there.
    var P = tips.map(function (t, i) {
      var q = sub(t, eye), z = Math.max(0.1, dot(q, f)), s = flat ? 1 : z;
      return { i: i, x: dot(q, r) / s, y: dot(q, u) / s, z: z, s: s };
    });

    var groups = [];
    function split(ids) {                          // small groups only, or lines get long
      var lo = {}, hi = {};
      AX.forEach(function (a) { var v = ids.map(function (i) { return tips[i][a]; }); lo[a] = Math.min.apply(null, v); hi[a] = Math.max.apply(null, v); });
      var a = AX.reduce(function (p, k) { return hi[k] - lo[k] > hi[p] - lo[p] + 1e-6 ? k : p; }, "x");
      if (ids.length > 1 && (ids.length > 8 || hi[a] - lo[a] > 1.6)) {
        ids = ids.slice().sort(function (i, j) { return tips[i][a] - tips[j][a]; });
        var cut = 1, most = -1;                    // cut at the widest gap, else near the middle
        for (var k = 1; k < ids.length; k++) {
          var g = tips[ids[k]][a] - tips[ids[k - 1]][a], v = g + 0.02 * Math.min(k, ids.length - k) / ids.length;
          if (v > most) { most = v; cut = k; }
        }
        split(ids.slice(0, cut)); split(ids.slice(cut));
      } else groups.push(ids);
    }
    split(P.map(function (p) { return p.i; }));

    var boxes = [];
    groups.forEach(function (ids) {
      var g = ids.map(function (i) { return P[i]; }), cx = 0, s = 0;
      g.forEach(function (p) { cx += p.x / g.length; s += p.s / g.length; });
      var step = Math.min(Math.max(high * (flat ? 1 : s) / focal, 0.5 * dist), 2.2 * dist) / s, gone = 0.5 * dist / s;
      function side(list, way) {
        if (!list.length) return;
        var edge = way * Math.max.apply(null, list.map(function (p) { return way * p.x; })) + way * gone, last = -Infinity;
        list.sort(function (a, b) { return Math.abs(a.y - b.y) > 0.02 / s ? a.y - b.y : way * (b.x - a.x); });
        var ys = list.map(function (p) { last = Math.max(p.y + gone, last + step); return last; });
        function cross(a, ya, b, yb) {             // do these two lines cross before the texts?
          function at(p, y, x) { return p.y + (y - p.y) * (x - p.x) / (edge - p.x); }
          var x = way * Math.max(way * a.x, way * b.x);
          return (at(a, ya, x) - at(b, yb, x)) * (ya - yb) < 0;
        }
        for (var t = 0, again = true; again && t < 20; t++) {
          again = false;
          for (var i = 0; i < list.length; i++) for (var j = i + 1; j < list.length; j++) if (cross(list[i], ys[i], list[j], ys[j])) {
            var k = list[i]; list[i] = list[j]; list[j] = k; again = true;
          }
        }
        list.forEach(function (p, i) { boxes.push({ p: p, x: edge, y: ys[i], way: way, h: step, w: flat ? step * wide / high : Math.min(step * wide / high, wide / focal) }); });
      }
      if (g.length === 1) {
        var d = dirs && dirs[g[0].i] || UP;
        side(g, dot(d, r) < -0.3 ? -1 : 1);
      } else {
        side(g.filter(function (p) { return p.x < cx - 0.01 / s; }), -1);
        side(g.filter(function (p) { return p.x >= cx - 0.01 / s; }), 1);
      }
    });
    // Texts of neighbouring groups: lift the upper one clear.
    if (boxes.length <= 400) {
      boxes.sort(function (a, b) { return a.y - b.y; });
      boxes.forEach(function (b, k) {
        for (var t = 0, hit = true; hit && t < 6; t++) {
          hit = false;
          for (var j = 0; j < k; j++) {
            var o = boxes[j], l = Math.min(b.x, b.x + b.way * b.w), m = Math.min(o.x, o.x + o.way * o.w);
            if (l < m + o.w && m < l + b.w && b.y < o.y + o.h * 0.98 && o.y < b.y + b.h * 0.98) { b.y = o.y + o.h; hit = true; }
          }
        }
      });
    }
    boxes.forEach(function (b) {
      var p = b.p, e = flat ? add(add(add(eye, f, p.z), r, b.x), u, b.y) : add(eye, add(add(f, r, b.x), u, b.y), p.z);
      // Closer to the eye it looks the same, and it comes out of the ground or wall.
      var axis = dirs && dirs[p.i] || UP, back = flat ? add(O, f, -1) : unit(sub(eye, e)), rise = dot(back, axis), lack = 0.3 * dist - dot(sub(e, tips[p.i]), axis);
      if (lack > 0) e = rise > 0.15 ? add(e, back, Math.min(lack / rise, 0.4 * p.z)) : add(e, axis, lack);
      out[p.i] = e;
    });
    return out;
  }

  /* If every coordinate is exactly a 32-bit number, the model may be stored in low
   * precision. Far from 0,0 that rounds positions by centimetres. A part drawn on round
   * numbers looks the same, so this alone proves nothing. Returns the rounding step in
   * metres that is possible, or 0 when precision is fine. */
  function roundingStep(boxes) {
    var vals = [];
    boxes.forEach(function (b) { vals.push(b.min.x, b.max.x, b.min.y, b.max.y); });
    if (!vals.length || !vals.every(function (v) { return Math.fround(v) === v; })) return 0;
    var big = Math.max.apply(null, vals.map(Math.abs));
    if (big < 1) return 0;
    var step = Math.pow(2, Math.floor(Math.log2(big)) - 23);
    return step >= 0.001 ? step : 0;
  }

  /* Proof of full precision: a coordinate that a rounded model cannot have. */
  function isFine(b) {
    return [b.min.x, b.max.x, b.min.y, b.max.y].some(function (v) { return Math.abs(v) >= 8192 && Math.abs(v - Math.fround(v)) > 0.0001; });
  }

  var api = {
    validBox: validBox, diameterOf: diameterOf, lengthOf: lengthOf, solveSide: solveSide, fromTaps: fromTaps, classify: classify, endOf: endOf, setEnd: setEnd, analyse: analyse,
    tapEnd: tapEnd, clickPoint: clickPoint, distance: function (a, b) { return len(sub(a, b)); }, topOf: topOf, roomAt: roomAt, maybeRod: maybeRod, likeKnown: likeKnown, axisFrom: axisFrom, nearEnd: nearEnd, halfOf: halfOf, sameWay: sameWay, moveEnd: moveEnd, otherEnd: otherEnd, isRod: isRod, viewOf: viewOf, sameShape: sameShape, toSite: toSite, fromSite: fromSite, whole: whole, learn: learn, byFamily: byFamily, faceCentre: faceCentre, markText: markText,
    isOurText: isOurText, labelPoints: labelPoints, lookOf: lookOf, roundingStep: roundingStep, isFine: isFine
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RodGeometry = api;
})(typeof window !== "undefined" ? window : globalThis);

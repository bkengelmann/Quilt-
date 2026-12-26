/* Selvage quilt planner: the pure logic (geometry, blocks, cut list, cutting plan,
   yardage, finishing math, piecing order). No DOM in here so it can be tested in node. */
(function (root) {
  'use strict';
  const SQ2 = Math.SQRT2;
  const EPS = 1e-6;

  // ---------- numbers and inches ----------
  const ceil8 = (x) => Math.ceil(x * 8 - EPS) / 8;
  const round16 = (x) => Math.round(x * 16) / 16;
  const is8 = (x) => Math.abs(x * 8 - Math.round(x * 8)) < 1e-4;
  const FR8 = ['', '⅛', '¼', '⅜', '½', '⅝', '¾', '⅞'];
  function fmtIn(x, unit) {
    const u = unit === false ? '' : '″';
    if (!isFinite(x)) return '—';
    let approx = '';
    let v;
    if (is8(x)) v = Math.round(x * 8) / 8;
    else { v = round16(x); approx = '≈'; }
    const whole = Math.floor(v + EPS);
    const frac = v - whole;
    let s;
    if (Math.abs(frac) < EPS) s = String(whole);
    else if (is8(frac)) s = (whole ? whole + ' ' : '') + FR8[Math.round(frac * 8)];
    else s = (whole ? whole + ' ' : '') + Math.round(frac * 16) + '/16';
    return approx + s.replace(' ', ' ') + u;
  }
  function fmtDims(a, b) { return Math.abs(a - b) < EPS ? fmtIn(a) + ' square' : fmtIn(a) + ' × ' + fmtIn(b); }
  function yardsUp(inches) { return Math.max(0, Math.ceil(inches / 36 * 8 - EPS) / 8); }
  function fmtYd(y) {
    if (!(y > 0)) return '0 yd';
    const whole = Math.floor(y + EPS);
    const f = Math.round((y - whole) * 8);
    if (!f) return whole + ' yd';
    return (whole ? whole + ' ' : '') + FR8[f] + ' yd';
  }
  function parseInches(str) {
    if (typeof str === 'number') return str;
    const s = String(str || '').trim().replace(/[″"]/g, '').replace(/[⅛¼⅜½⅝¾⅞]/g, (c) => ' ' + (FR8.indexOf(c) / 8));
    const parts = s.split(/\s+/).filter(Boolean);
    let t = 0;
    for (const p of parts) {
      if (p.includes('/')) { const [a, b] = p.split('/').map(Number); if (!b) return NaN; t += a / b; }
      else { const n = Number(p); if (!isFinite(n)) return NaN; t += n; }
    }
    return parts.length ? t : NaN;
  }

  // ---------- color ----------
  function hexRgb(hex) {
    const h = String(hex || '#888888').replace('#', '');
    const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '8').slice(0, 6);
    return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) || 0);
  }
  function lightness(hex) { // CIE L*, 0..100
    const lin = hexRgb(hex).map((c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
    const Y = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    return Y > 216 / 24389 ? 116 * Math.cbrt(Y) - 16 : Y * 24389 / 27;
  }
  function valueBand(L) { return L >= 68 ? 'Light' : L >= 40 ? 'Medium' : 'Dark'; }

  // ---------- block patches ----------
  // A block is an n×n grid of units. Patches sit on the grid:
  //  sq    rectangle x,y,w,h            pieces: [rect]
  //  hst   square x,y,s split on a diagonal. dir 0 = '/', pieces [upper-left, lower-right]
  //                                       dir 1 = '\', pieces [upper-right, lower-left]
  //  qst   square x,y,s in four triangles, pieces [top, right, bottom, left]
  //  goose x,y,w,h (2:1), dir u/d/l/r = where the goose points, pieces [goose, sky, sky]
  const R = (x, y, w, h, r) => ({ t: 'sq', x, y, w, h, roles: [r] });
  function Hc(x, y, s, corner, rc, ro) {
    if (corner === 'tl') return { t: 'hst', x, y, s, dir: 0, roles: [rc, ro] };
    if (corner === 'br') return { t: 'hst', x, y, s, dir: 0, roles: [ro, rc] };
    if (corner === 'tr') return { t: 'hst', x, y, s, dir: 1, roles: [rc, ro] };
    return { t: 'hst', x, y, s, dir: 1, roles: [ro, rc] }; // bl
  }
  const Q = (x, y, s, t, r, b, l) => ({ t: 'qst', x, y, s, roles: [t, r, b, l] });
  const G = (x, y, w, h, dir, g, s1, s2) => ({ t: 'goose', x, y, w, h, dir, roles: [g, s1, s2 || s1] });

  function patchBox(p) {
    if (p.t === 'hst' || p.t === 'qst') return { x: p.x, y: p.y, w: p.s, h: p.s };
    return { x: p.x, y: p.y, w: p.w, h: p.h };
  }
  function piecePolys(p) {
    const { x, y } = p;
    if (p.t === 'sq') return [[[x, y], [x + p.w, y], [x + p.w, y + p.h], [x, y + p.h]]];
    if (p.t === 'hst') {
      const s = p.s;
      return p.dir === 0
        ? [[[x, y], [x + s, y], [x, y + s]], [[x + s, y], [x + s, y + s], [x, y + s]]]
        : [[[x, y], [x + s, y], [x + s, y + s]], [[x, y], [x + s, y + s], [x, y + s]]];
    }
    if (p.t === 'qst') {
      const s = p.s, c = [x + s / 2, y + s / 2];
      return [[[x, y], [x + s, y], c], [[x + s, y], [x + s, y + s], c], [[x + s, y + s], [x, y + s], c], [[x, y + s], [x, y], c]];
    }
    const { w, h } = p;
    switch (p.dir) {
      case 'u': return [[[x, y + h], [x + w, y + h], [x + w / 2, y]], [[x, y], [x + w / 2, y], [x, y + h]], [[x + w / 2, y], [x + w, y], [x + w, y + h]]];
      case 'd': return [[[x, y], [x + w, y], [x + w / 2, y + h]], [[x, y], [x + w / 2, y + h], [x, y + h]], [[x + w, y], [x + w, y + h], [x + w / 2, y + h]]];
      case 'l': return [[[x + w, y], [x + w, y + h], [x, y + h / 2]], [[x, y], [x + w, y], [x, y + h / 2]], [[x, y + h / 2], [x + w, y + h], [x, y + h]]];
      default: return [[[x, y], [x, y + h], [x + w, y + h / 2]], [[x, y], [x + w, y], [x + w, y + h / 2]], [[x + w, y + h / 2], [x + w, y + h], [x, y + h]]];
    }
  }
  // what each piece is for cutting: rect w×h units, hst triangle with leg s, qst triangle with long side L
  function pieceKinds(p) {
    if (p.t === 'sq') return [{ kind: 'rect', w: p.w, h: p.h }];
    if (p.t === 'hst') return [{ kind: 'hst', s: p.s }, { kind: 'hst', s: p.s }];
    if (p.t === 'qst') return [0, 1, 2, 3].map(() => ({ kind: 'qst', s: p.s }));
    const L = Math.max(p.w, p.h), S = Math.min(p.w, p.h);
    return [{ kind: 'qst', s: L }, { kind: 'hst', s: S }, { kind: 'hst', s: S }];
  }
  function polyArea(poly) {
    let a = 0;
    for (let i = 0; i < poly.length; i++) { const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length]; a += x1 * y2 - x2 * y1; }
    return Math.abs(a) / 2;
  }
  function pointIn(poly, px, py) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function blockRoles(block) {
    const set = new Set();
    for (const p of block.patches) for (const r of p.roles) set.add(r);
    return Array.from(set).sort();
  }
  function blockCoverage(block) { // fraction of the block covered by patches
    let a = 0;
    for (const p of block.patches) for (const poly of piecePolys(p)) a += polyArea(poly);
    return a / (block.n * block.n);
  }
  function overlaps(a, b) { return a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS && a.y < b.y + b.h - EPS && b.y < a.y + a.h - EPS; }
  // place a patch, removing whatever it covers
  function placePatch(block, patch) {
    const box = patchBox(patch);
    if (box.x < 0 || box.y < 0 || box.x + box.w > block.n + EPS || box.y + box.h > block.n + EPS) return false;
    block.patches = block.patches.filter((p) => !overlaps(patchBox(p), box));
    block.patches.push(patch);
    return true;
  }
  function removeAt(block, ux, uy) {
    const i = block.patches.findIndex((p) => { const b = patchBox(p); return ux >= b.x && ux < b.x + b.w && uy >= b.y && uy < b.y + b.h; });
    if (i >= 0) block.patches.splice(i, 1);
    return i >= 0;
  }
  function pieceAt(block, ux, uy) {
    for (let i = 0; i < block.patches.length; i++) {
      const polys = piecePolys(block.patches[i]);
      for (let k = 0; k < polys.length; k++) if (pointIn(polys[k], ux, uy)) return { patch: i, piece: k };
    }
    return null;
  }

  // ---------- block library ----------
  function logCabin() {
    const n = 7, ps = [R(3, 3, 1, 1, 'C')];
    let x0 = 3, y0 = 3, x1 = 4, y1 = 4, k = 0; // current covered box
    const sides = ['r', 'b', 'l', 't'];
    while (x0 > 0 || y0 > 0 || x1 < n || y1 < n) {
      const side = sides[k % 4];
      const role = (Math.floor(k / 2) % 2 === 0) ? 'A' : 'B'; // two light logs, then two dark
      if (side === 'r') { ps.push(R(x1, y0, 1, y1 - y0, role)); x1++; }
      if (side === 'b') { ps.push(R(x0, y1, x1 - x0, 1, role)); y1++; }
      if (side === 'l') { ps.push(R(x0 - 1, y0, 1, y1 - y0, role)); x0--; }
      if (side === 't') { ps.push(R(x0, y0 - 1, x1 - x0, 1, role)); y0--; }
      k++;
    }
    return { n, patches: ps };
  }
  function nine() { const ps = []; for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) ps.push(R(x, y, 1, 1, (x + y) % 2 ? 'B' : 'A')); return { n: 3, patches: ps }; }
  function fourPatchAt(x, y, a, b) { return [R(x, y, 1, 1, a), R(x + 1, y, 1, 1, b), R(x, y + 1, 1, 1, b), R(x + 1, y + 1, 1, 1, a)]; }
  const LIB_DEFS = [
    ['plain', 'Plain square', () => ({ n: 1, patches: [R(0, 0, 1, 1, 'A')] })],
    ['hst', 'Half-square triangle', () => ({ n: 1, patches: [Hc(0, 0, 1, 'tl', 'A', 'B')] })],
    ['hourglass', 'Hourglass', () => ({ n: 1, patches: [Q(0, 0, 1, 'A', 'B', 'A', 'B')] })],
    ['four', 'Four-patch', () => ({ n: 2, patches: fourPatchAt(0, 0, 'A', 'B') })],
    ['nine', 'Nine-patch', nine],
    ['rail', 'Rail fence', () => ({ n: 3, patches: [R(0, 0, 1, 3, 'A'), R(1, 0, 1, 3, 'B'), R(2, 0, 1, 3, 'C')] })],
    ['pinwheel', 'Pinwheel', () => ({ n: 2, patches: [Hc(0, 0, 1, 'bl', 'A', 'B'), Hc(1, 0, 1, 'tl', 'A', 'B'), Hc(1, 1, 1, 'tr', 'A', 'B'), Hc(0, 1, 1, 'br', 'A', 'B')] })],
    ['economy', 'Square in a square', () => ({ n: 2, patches: [Hc(0, 0, 1, 'br', 'A', 'B'), Hc(1, 0, 1, 'bl', 'A', 'B'), Hc(1, 1, 1, 'tl', 'A', 'B'), Hc(0, 1, 1, 'tr', 'A', 'B')] })],
    ['geese', 'Flying geese', () => ({ n: 2, patches: [G(0, 0, 2, 1, 'u', 'A', 'B'), G(0, 1, 2, 1, 'u', 'A', 'B')] })],
    ['friendship', 'Friendship star', () => ({ n: 3, patches: [R(0, 0, 1, 1, 'B'), R(2, 0, 1, 1, 'B'), R(2, 2, 1, 1, 'B'), R(0, 2, 1, 1, 'B'), R(1, 1, 1, 1, 'A'),
      Hc(1, 0, 1, 'bl', 'A', 'B'), Hc(2, 1, 1, 'tl', 'A', 'B'), Hc(1, 2, 1, 'tr', 'A', 'B'), Hc(0, 1, 1, 'br', 'A', 'B')] })],
    ['shoofly', 'Shoo fly', () => ({ n: 3, patches: [Hc(0, 0, 1, 'br', 'A', 'B'), Hc(2, 0, 1, 'bl', 'A', 'B'), Hc(2, 2, 1, 'tl', 'A', 'B'), Hc(0, 2, 1, 'tr', 'A', 'B'),
      R(1, 0, 1, 1, 'B'), R(2, 1, 1, 1, 'B'), R(1, 2, 1, 1, 'B'), R(0, 1, 1, 1, 'B'), R(1, 1, 1, 1, 'A')] })],
    ['ohio', 'Ohio star', () => ({ n: 3, patches: [R(0, 0, 1, 1, 'B'), R(2, 0, 1, 1, 'B'), R(2, 2, 1, 1, 'B'), R(0, 2, 1, 1, 'B'), R(1, 1, 1, 1, 'C'),
      Q(1, 0, 1, 'B', 'A', 'C', 'A'), Q(2, 1, 1, 'A', 'B', 'A', 'C'), Q(1, 2, 1, 'C', 'A', 'B', 'A'), Q(0, 1, 1, 'A', 'C', 'A', 'B')] })],
    ['sawtooth', 'Sawtooth star', () => ({ n: 4, patches: [R(0, 0, 1, 1, 'B'), R(3, 0, 1, 1, 'B'), R(3, 3, 1, 1, 'B'), R(0, 3, 1, 1, 'B'), R(1, 1, 2, 2, 'A'),
      G(1, 0, 2, 1, 'd', 'B', 'A'), G(1, 3, 2, 1, 'u', 'B', 'A'), G(0, 1, 1, 2, 'r', 'B', 'A'), G(3, 1, 1, 2, 'l', 'B', 'A')] })],
    ['dutchman', 'Dutchman’s puzzle', () => ({ n: 4, patches: [G(0, 0, 2, 1, 'u', 'A', 'B'), G(0, 1, 2, 1, 'u', 'A', 'B'), G(3, 0, 1, 2, 'r', 'A', 'B'), G(2, 0, 1, 2, 'r', 'A', 'B'),
      G(2, 3, 2, 1, 'd', 'A', 'B'), G(2, 2, 2, 1, 'd', 'A', 'B'), G(0, 2, 1, 2, 'l', 'A', 'B'), G(1, 2, 1, 2, 'l', 'A', 'B')] })],
    ['churn', 'Churn dash', () => ({ n: 6, patches: [Hc(0, 0, 2, 'tl', 'B', 'A'), Hc(4, 0, 2, 'tr', 'B', 'A'), Hc(4, 4, 2, 'br', 'B', 'A'), Hc(0, 4, 2, 'bl', 'B', 'A'),
      R(2, 0, 2, 1, 'B'), R(2, 1, 2, 1, 'A'), R(2, 4, 2, 1, 'A'), R(2, 5, 2, 1, 'B'), R(0, 2, 1, 2, 'B'), R(1, 2, 1, 2, 'A'), R(4, 2, 1, 2, 'A'), R(5, 2, 1, 2, 'B'), R(2, 2, 2, 2, 'B')] })],
    ['jacob', 'Jacob’s ladder', () => ({ n: 6, patches: [...fourPatchAt(0, 0, 'A', 'B'), ...fourPatchAt(4, 0, 'A', 'B'), ...fourPatchAt(2, 2, 'A', 'B'), ...fourPatchAt(0, 4, 'A', 'B'), ...fourPatchAt(4, 4, 'A', 'B'),
      Hc(2, 0, 2, 'tr', 'C', 'B'), Hc(0, 2, 2, 'tr', 'C', 'B'), Hc(4, 2, 2, 'bl', 'C', 'B'), Hc(2, 4, 2, 'bl', 'C', 'B')] })],
    ['logcabin', 'Log cabin', logCabin],
  ];
  const LIBRARY = LIB_DEFS.map(([id, name, fn]) => Object.assign({ id: 'lib:' + id, name, builtIn: true }, fn()));
  function libBlock(id) { return LIBRARY.find((b) => b.id === id); }
  function cleanSizes(n, near) { // block sizes where every unit is a whole 1/8″
    const out = [];
    for (let s = n / 8; s <= 24 + EPS; s += n / 8) if (s >= 2 && is8(s / n)) out.push(Math.round(s * 1000) / 1000);
    if (near == null) return out;
    return out.sort((a, b) => Math.abs(a - near) - Math.abs(b - near)).slice(0, 3).sort((a, b) => a - b);
  }

  // ---------- quilt ----------
  const SIZE_PRESETS = [
    { id: 'mini', name: 'Wall / mini', w: 24, h: 24 },
    { id: 'baby', name: 'Baby', w: 36, h: 44 },
    { id: 'crib', name: 'Crib', w: 45, h: 60 },
    { id: 'lap', name: 'Lap / throw', w: 60, h: 70 },
    { id: 'twin', name: 'Twin', w: 70, h: 90 },
    { id: 'full', name: 'Full', w: 84, h: 90 },
    { id: 'queen', name: 'Queen', w: 90, h: 100 },
    { id: 'king', name: 'King', w: 108, h: 100 },
  ];
  const BATTING = [
    { name: 'Crib', w: 45, h: 60 }, { name: 'Throw', w: 60, h: 60 }, { name: 'Twin', w: 72, h: 90 },
    { name: 'Full', w: 81, h: 96 }, { name: 'Queen', w: 90, h: 108 }, { name: 'King', w: 120, h: 120 },
  ];
  const DEFAULT_SETTINGS = { sa: 0.25, wof: 42, waste: 10, bindW: 2.5, backWidth: 42, overhang: 4, triExtra: 0.5 };

  function uid(p) { return (p || 'x') + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3); }
  function makeQuilt(opts) {
    opts = opts || {};
    const rows = opts.rows || 6, cols = opts.cols || 5;
    const blockId = opts.blockId || 'lib:nine';
    const q = {
      id: opts.id || uid('q'), name: opts.name || 'New quilt', blockSize: opts.blockSize || 9, rows, cols,
      cells: [], blocks: [blockId], blockColors: {}, sash: { w: 0, fab: null, corner: null, outer: false },
      layout: 'straight', inner: [], setting: { fab: null, corner: null },
      borders: [], binding: { fab: null }, backing: { fab: null }, settings: Object.assign({}, DEFAULT_SETTINGS, opts.settings || {}),
      checks: {}, created: Date.now(),
    };
    for (let r = 0; r < rows; r++) { const row = []; for (let c = 0; c < cols; c++) row.push({ b: blockId, rot: 0, flip: false }); q.cells.push(row); }
    return q;
  }
  function resizeQuilt(q, rows, cols, fillBlock) {
    rows = Math.max(1, Math.min(40, rows | 0)); cols = Math.max(1, Math.min(40, cols | 0));
    const fill = fillBlock || (q.cells[0] && q.cells[0][0] && q.cells[0][0].b) || q.blocks[0];
    const cells = [];
    for (let r = 0; r < rows; r++) {
      const row = [];
      for (let c = 0; c < cols; c++) {
        const old = q.cells[r] && q.cells[r][c];
        if (old) row.push(old);
        else { // continue the existing repeat where we can
          const sr = q.cells.length ? r % q.cells.length : 0;
          const src = q.cells[sr] && q.cells[sr][c % (q.cells[sr].length || 1)];
          row.push(src ? { b: src.b, rot: src.rot, flip: src.flip } : { b: fill, rot: 0, flip: false });
        }
      }
      cells.push(row);
    }
    q.rows = rows; q.cols = cols; q.cells = cells;
    ensureInner(q);
  }

  // ---------- layout: straight rows or on point ----------
  // On point, every block is turned 45°. q.cells holds the rows × cols blocks whose
  // corners touch the quilt's edges, and q.inner the (rows−1) × (cols−1) blocks that sit
  // between them. An inner block is addressed with half indices: q.inner[i][j] is cell
  // (i + ½, j + ½). Any cell's center is then ((c + ½)·d, (r + ½)·d), d = block diagonal.
  const isOnPoint = (q) => !!q && q.layout === 'onpoint';
  function ensureInner(q) {
    if (!isOnPoint(q)) return;
    const R = Math.max(0, q.rows - 1), C = Math.max(0, q.cols - 1), old = q.inner || [];
    const inner = [];
    for (let i = 0; i < R; i++) {
      const row = [];
      for (let j = 0; j < C; j++) {
        const o = old[i] && old[i][j], src = q.cells[i][j];
        row.push(o || { b: src.b, rot: src.rot || 0, flip: !!src.flip });
      }
      inner.push(row);
    }
    q.inner = inner;
  }
  function setLayout(q, layout) {
    q.layout = layout === 'onpoint' ? 'onpoint' : 'straight';
    q.setting = q.setting || { fab: null, corner: null };
    if (!q.inner) q.inner = [];
    ensureInner(q);
  }
  const isWhole = (x) => Math.abs(x - Math.round(x)) < EPS;
  function cellAt(q, r, c) {
    if (isWhole(r) && isWhole(c)) return (q.cells[Math.round(r)] && q.cells[Math.round(r)][Math.round(c)]) || null;
    if (!isOnPoint(q) || isWhole(r) || isWhole(c)) return null;
    const row = q.inner && q.inner[Math.round(r - 0.5)];
    return (row && row[Math.round(c - 0.5)]) || null;
  }
  function setCell(q, r, c, v) {
    if (isWhole(r)) q.cells[Math.round(r)][Math.round(c)] = v;
    else q.inner[Math.round(r - 0.5)][Math.round(c - 0.5)] = v;
  }
  // every block position, top to bottom, then left to right
  function cellKeys(q) {
    const out = [];
    for (let r = 0; r < q.rows; r++) for (let c = 0; c < q.cols; c++) out.push([r, c]);
    if (isOnPoint(q)) for (let i = 0; i < q.rows - 1; i++) for (let j = 0; j < q.cols - 1; j++) out.push([i + 0.5, j + 0.5]);
    return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  }
  function allCells(q) { return cellKeys(q).map(([r, c]) => cellAt(q, r, c)).filter(Boolean); }
  function blockCount(q) { return cellKeys(q).length; }
  // neighbors sharing a side that come earlier in cellKeys order
  function earlierNeighbors(q, r, c) {
    const ks = isOnPoint(q) ? [[r - 0.5, c - 0.5], [r - 0.5, c + 0.5]] : [[r, c - 1], [r - 1, c]];
    return ks.map(([a, b]) => cellAt(q, a, b)).filter(Boolean);
  }
  // side setting triangles (from squares cut twice on the diagonals, so the long edge that
  // lands on the quilt's edge is on the straight grain) and the four corner triangles (from
  // squares cut once, so both short edges are straight grain). Both are cut a little big
  // (settings.triExtra) and trimmed after the top is sewn.
  function settingTriangles(q) {
    if (!isOnPoint(q)) return null;
    const sa = q.settings.sa, ex = q.settings.triExtra != null ? q.settings.triExtra : 0.5, d = q.blockSize * SQ2;
    const st = q.setting || {};
    const sideFab = st.fab != null ? st.fab : null, cornerFab = st.corner != null ? st.corner : sideFab;
    const sides = 2 * (q.rows - 1) + 2 * (q.cols - 1);
    const sideCut = { shape: 'qst', a: ceil8(d + 2 * sa * (1 + SQ2) + ex), per: 4, finished: [d], note: 'side setting triangles' };
    const cornerCut = { shape: 'hst', a: ceil8(d / 2 + sa * (2 + SQ2) + ex), per: 2, finished: [d / 2], note: 'corner triangles' };
    return {
      diag: d, extra: ex,
      side: { fab: sideFab, count: sides, squares: Math.ceil(sides / 4), cut: sideCut, exact: d + 2 * sa * (1 + SQ2) },
      corner: { fab: cornerFab, count: 4, squares: 2, cut: cornerCut, exact: d / 2 + sa * (2 + SQ2) },
    };
  }
  function quiltDims(q) {
    if (isOnPoint(q)) {
      const B = q.blockSize, diag = B * SQ2;
      const innerW = q.cols * diag, innerH = q.rows * diag;
      const bsum = (q.borders || []).reduce((a, b) => a + (b.w > 0 ? b.w : 0), 0);
      return { innerW, innerH, W: innerW + 2 * bsum, H: innerH + 2 * bsum, B, sw: 0, outer: false, onPoint: true, diag };
    }
    const B = q.blockSize, sw = q.sash && q.sash.w > 0 ? q.sash.w : 0, o = sw && q.sash.outer ? 2 : 0;
    const innerW = q.cols * B + (sw ? (q.cols - 1 + o) * sw : 0);
    const innerH = q.rows * B + (sw ? (q.rows - 1 + o) * sw : 0);
    const bsum = (q.borders || []).reduce((a, b) => a + (b.w > 0 ? b.w : 0), 0);
    return { innerW, innerH, W: innerW + 2 * bsum, H: innerH + 2 * bsum, B, sw, outer: !!o };
  }
  // pick rows/cols that land closest to a target finished size
  function fitToSize(q, tw, th) {
    const B = q.blockSize, sw = !isOnPoint(q) && q.sash && q.sash.w > 0 ? q.sash.w : 0, o = sw && q.sash.outer ? 2 : 0;
    const bsum = (q.borders || []).reduce((a, b) => a + (b.w > 0 ? b.w : 0), 0);
    if (isOnPoint(q)) {
      const n = (target) => Math.max(1, Math.round((target - 2 * bsum) / (B * SQ2)));
      return { cols: n(tw), rows: n(th) };
    }
    const best = (target) => {
      const avail = target - 2 * bsum - (sw ? (o - 1) * sw : 0);
      const n = Math.max(1, Math.round(avail / (B + sw)));
      return n;
    };
    return { cols: best(tw), rows: best(th) };
  }

  function getBlock(id, custom) {
    return libBlock(id) || (custom || []).find((b) => b.id === id) || null;
  }
  function roleFabric(q, blockId, role, cell) {
    if (cell && cell.roles && cell.roles[role] !== undefined) return cell.roles[role];
    const m = q.blockColors[blockId];
    return m && m[role] !== undefined ? m[role] : null;
  }
  function pieceFabric(q, cell, blockId, patchIdx, pieceIdx, role) {
    const key = patchIdx + '.' + pieceIdx;
    if (cell && cell.paint && cell.paint[key] !== undefined) return cell.paint[key];
    return roleFabric(q, blockId, role, cell);
  }
  // give a block's roles fabrics when it first joins a quilt
  function ensureBlockColors(q, block, fabrics) {
    if (!block) return;
    const m = q.blockColors[block.id] || (q.blockColors[block.id] = {});
    const ids = (fabrics || []).map((f) => f.id);
    const used = Object.values(q.blockColors).flatMap((x) => Object.values(x));
    const order = ids.slice().sort((a, b) => used.indexOf(b) - used.indexOf(a) || 0);
    blockRoles(block).forEach((r, i) => {
      if (m[r] === undefined) m[r] = ids.length ? (ids[i] !== undefined ? ids[i] : order[i % order.length]) : null;
    });
    if (!q.blocks.includes(block.id)) q.blocks.push(block.id);
  }

  // ---------- cut list ----------
  function cutFor(piece, u, sa) {
    if (piece.kind === 'rect') {
      const a = piece.w * u + 2 * sa, b = piece.h * u + 2 * sa;
      return { shape: 'rect', a: Math.min(a, b), b: Math.max(a, b), per: 1, finished: [piece.w * u, piece.h * u] };
    }
    if (piece.kind === 'hst') return { shape: 'hst', a: ceil8(piece.s * u + sa * (2 + SQ2)), per: 2, finished: [piece.s * u] };
    return { shape: 'qst', a: ceil8(piece.s * u + 2 * sa * (1 + SQ2)), per: 4, finished: [piece.s * u] };
  }
  function cutKey(c) { return c.shape + ':' + round16(c.a) + (c.shape === 'rect' ? 'x' + round16(c.b) : '') + (c.note ? '|' + c.note : ''); }
  function cutLabel(c, count) {
    const for_ = c.note ? ' for the ' + c.note : '';
    if (c.shape === 'rect') return (Math.abs(c.a - c.b) < EPS ? 'square ' + fmtIn(c.a) : 'rectangle ' + fmtIn(c.a) + ' × ' + fmtIn(c.b)) + for_;
    if (c.shape === 'hst') return 'square ' + fmtIn(c.a) + ', cut once on the diagonal' + for_;
    return 'square ' + fmtIn(c.a) + ', cut twice on the diagonals' + for_;
  }
  // every piece in the quilt top, with its fabric
  function quiltPieces(q, custom) {
    const sa = q.settings.sa, u0 = q.blockSize;
    const out = [];
    for (const [r, c] of cellKeys(q)) {
      const cell = cellAt(q, r, c);
      const blk = cell && getBlock(cell.b, custom);
      if (!blk) continue;
      const u = u0 / blk.n;
      blk.patches.forEach((p, pi) => {
        pieceKinds(p).forEach((k, ki) => {
          out.push({ fab: pieceFabric(q, cell, blk.id, pi, ki, p.roles[ki]), cut: cutFor(k, u, sa), src: 'block', block: blk.id });
        });
      });
    }
    const tri = settingTriangles(q);
    if (tri) {
      for (let i = 0; i < tri.side.count; i++) out.push({ fab: tri.side.fab, cut: tri.side.cut, src: 'setting' });
      for (let i = 0; i < tri.corner.count; i++) out.push({ fab: tri.corner.fab, cut: tri.corner.cut, src: 'cornerTri' });
    }
    const d = quiltDims(q);
    if (d.sw) {
      const o = d.outer ? 2 : 0, sw = d.sw, B = q.blockSize;
      const nStrips = q.rows * (q.cols - 1 + o) + q.cols * (q.rows - 1 + o);
      const nCorner = (q.rows - 1 + o) * (q.cols - 1 + o);
      for (let i = 0; i < nStrips; i++) out.push({ fab: q.sash.fab, cut: cutFor({ kind: 'rect', w: sw, h: B }, 1, sa), src: 'sash' });
      for (let i = 0; i < nCorner; i++) out.push({ fab: q.sash.corner != null ? q.sash.corner : q.sash.fab, cut: cutFor({ kind: 'rect', w: sw, h: sw }, 1, sa), src: 'corner' });
    }
    return out;
  }
  // grouped: [{fab, items:[{cut, pieces, cutCount, label}]}]
  function cutList(q, custom) {
    const byFab = new Map();
    for (const p of quiltPieces(q, custom)) {
      const fk = p.fab == null ? '' : p.fab;
      if (!byFab.has(fk)) byFab.set(fk, new Map());
      const m = byFab.get(fk), k = cutKey(p.cut);
      if (!m.has(k)) m.set(k, { cut: p.cut, pieces: 0, src: p.src });
      m.get(k).pieces++;
    }
    const out = [];
    for (const [fab, m] of byFab) {
      const items = Array.from(m.values()).map((it) => Object.assign(it, { cutCount: Math.ceil(it.pieces / it.cut.per), label: cutLabel(it.cut) }));
      items.sort((a, b) => b.cut.a - a.cut.a || (b.cut.b || 0) - (a.cut.b || 0));
      out.push({ fab: fab === '' ? null : fab, items });
    }
    return out;
  }

  // ---------- borders, binding, backing, batting ----------
  function borderCuts(q) {
    const sa = q.settings.sa, d = quiltDims(q);
    let W = d.innerW, H = d.innerH;
    return (q.borders || []).filter((b) => b.w > 0).map((b, i) => {
      const side = H + 2 * sa, top = W + 2 * b.w + 2 * sa;
      const res = { index: i, fab: b.fab, width: b.w + 2 * sa, sideLen: side, topLen: top, total: 2 * side + 2 * top };
      W += 2 * b.w; H += 2 * b.w;
      return res;
    });
  }
  function bindingCalc(q) {
    const d = quiltDims(q), s = q.settings;
    const length = 2 * (d.W + d.H) + 12;
    const per = Math.max(10, s.wof - s.bindW);
    const strips = Math.ceil(length / per);
    return { fab: q.binding && q.binding.fab, length, strips, width: s.bindW, yards: yardsUp(strips * s.bindW) };
  }
  function backingCalc(q) {
    const d = quiltDims(q), s = q.settings;
    const Wb = d.W + 2 * s.overhang, Hb = d.H + 2 * s.overhang, bw = s.backWidth;
    const opts = [];
    if (Wb <= bw) opts.push({ panels: 1, len: Hb, seams: 'none' });
    if (Hb <= bw) opts.push({ panels: 1, len: Wb, seams: 'none' });
    const eff = bw - 1; // lose about an inch to each joining seam
    const nv = Math.max(2, Math.ceil(Wb / eff)), nh = Math.max(2, Math.ceil(Hb / eff));
    opts.push({ panels: nv, len: Hb, seams: 'vertical' });
    opts.push({ panels: nh, len: Wb, seams: 'horizontal' });
    opts.sort((a, b) => a.panels * a.len - b.panels * b.len);
    const best = opts[0];
    return Object.assign({ fab: q.backing && q.backing.fab, w: Wb, h: Hb, yards: yardsUp(best.panels * best.len) }, best);
  }
  function battingCalc(q) {
    const d = quiltDims(q), s = q.settings;
    const w = d.W + 2 * s.overhang, h = d.H + 2 * s.overhang;
    const fits = (b) => (b.w >= w && b.h >= h) || (b.w >= h && b.h >= w);
    const pkg = BATTING.filter(fits).sort((a, b) => a.w * a.h - b.w * b.h)[0] || null;
    return { w, h, pkg };
  }

  // ---------- cutting plan: strips across the fabric width ----------
  function cuttingPlan(q, custom) {
    const wof = q.settings.wof;
    const fabs = new Map();
    const get = (fab) => { const k = fab == null ? '' : fab; if (!fabs.has(k)) fabs.set(k, { fab: fab == null ? null : fab, groups: [], long: [], stripInches: 0 }); return fabs.get(k); };
    for (const g of cutList(q, custom)) {
      const F = get(g.fab);
      const byW = new Map();
      for (const it of g.items) {
        const w = round16(it.cut.a), len = it.cut.shape === 'rect' ? round16(it.cut.b) : w;
        if (!byW.has(w)) byW.set(w, []);
        for (let i = 0; i < it.cutCount; i++) byW.get(w).push({ len, label: it.label, key: cutKey(it.cut) });
      }
      for (const [w, list] of Array.from(byW).sort((a, b) => b[0] - a[0])) {
        list.sort((a, b) => b.len - a.len);
        const strips = [];
        for (const pc of list) {
          if (pc.len > wof + EPS) { // longer than the fabric is wide: join strips
            const n = Math.ceil(pc.len / wof);
            F.long.push({ w, len: pc.len, strips: n, label: pc.label });
            F.stripInches += n * w;
            continue;
          }
          let s = strips.find((st) => st.left + EPS >= pc.len);
          if (!s) { s = { w, left: wof, cuts: [] }; strips.push(s); }
          s.left -= pc.len; s.cuts.push(pc);
        }
        // collapse identical strips
        const groups = new Map();
        for (const s of strips) {
          const tally = new Map();
          for (const c of s.cuts) tally.set(c.key, { label: c.label, n: ((tally.get(c.key) || {}).n || 0) + 1 });
          const parts = Array.from(tally.entries()).sort().map(([k, v]) => ({ key: k, label: v.label, n: v.n }));
          const sig = w + '|' + parts.map((p) => p.key + '*' + p.n).join(',');
          if (!groups.has(sig)) groups.set(sig, { w, strips: 0, parts, sig, left: s.left });
          groups.get(sig).strips++;
        }
        for (const gr of groups.values()) F.groups.push(gr);
        F.stripInches += strips.length * w;
      }
    }
    for (const b of borderCuts(q)) {
      const F = get(b.fab), n = Math.ceil(b.total / wof);
      F.long.push({ w: b.width, len: b.total, strips: n, label: 'border ' + (b.index + 1), border: b });
      F.stripInches += n * b.width;
    }
    const bind = bindingCalc(q);
    { const F = get(bind.fab); F.long.push({ w: bind.width, len: bind.length, strips: bind.strips, label: 'binding', binding: true }); F.stripInches += bind.strips * bind.width; }
    const list = Array.from(fabs.values());
    for (const F of list) {
      F.groups.forEach((g) => { g.checkKey = (F.fab || '_') + '|' + g.sig; });
      F.long.forEach((l) => { l.checkKey = (F.fab || '_') + '|long|' + l.label + '|' + round16(l.w); });
    }
    return list;
  }

  // ---------- yardage ----------
  function yardage(q, custom) {
    const plan = cuttingPlan(q, custom), buf = 1 + (q.settings.waste || 0) / 100;
    const map = new Map();
    for (const F of plan) {
      const k = F.fab == null ? '' : F.fab;
      map.set(k, { fab: F.fab, top: yardsUp(F.stripInches * buf), backing: 0, stripInches: F.stripInches });
    }
    const back = backingCalc(q);
    const bk = back.fab == null ? '' : back.fab;
    if (!map.has(bk)) map.set(bk, { fab: back.fab, top: 0, backing: 0, stripInches: 0 });
    map.get(bk).backing = back.yards;
    const out = Array.from(map.values()).map((r) => Object.assign(r, { total: Math.round((r.top + r.backing) * 8) / 8 }));
    out.sort((a, b) => b.total - a.total);
    return out;
  }
  function shortfalls(q, fabrics, custom) {
    const out = [];
    for (const y of yardage(q, custom)) {
      if (y.fab == null) continue;
      const f = (fabrics || []).find((x) => x.id === y.fab);
      if (f && typeof f.have === 'number' && f.have >= 0 && f.have + EPS < y.total) out.push({ fab: f.id, name: f.name, need: y.total, have: f.have, short: Math.round((y.total - f.have) * 8) / 8 });
    }
    return out;
  }

  // ---------- value check ----------
  function fabricL(f) { return f ? lightness(f.color || '#888888') : null; }
  function valueReport(q, fabrics, custom) {
    const used = new Set();
    for (const p of quiltPieces(q, custom)) if (p.fab != null) used.add(p.fab);
    for (const b of q.borders || []) if (b.fab != null) used.add(b.fab);
    const list = Array.from(used).map((id) => (fabrics || []).find((f) => f.id === id)).filter(Boolean)
      .map((f) => ({ id: f.id, name: f.name, L: fabricL(f), band: valueBand(fabricL(f)) }))
      .sort((a, b) => b.L - a.L);
    const warnings = [];
    for (const bid of q.blocks) {
      const blk = getBlock(bid, custom); if (!blk) continue;
      const roles = blockRoles(blk).map((r) => roleFabric(q, bid, r)).filter((x) => x != null);
      const fs = Array.from(new Set(roles)).map((id) => list.find((x) => x.id === id)).filter(Boolean);
      for (let i = 0; i < fs.length; i++) for (let j = i + 1; j < fs.length; j++) {
        if (Math.abs(fs[i].L - fs[j].L) < 8) warnings.push({ block: blk.name, a: fs[i].name, b: fs[j].name });
      }
    }
    const bands = new Set(list.map((x) => x.band));
    return { list, warnings, oneBand: list.length > 1 && bands.size === 1 };
  }

  // ---------- piecing order ----------
  function decompose(rects, region) {
    const inside = rects.filter((r) => r.x >= region.x - EPS && r.y >= region.y - EPS && r.x + r.w <= region.x + region.w + EPS && r.y + r.h <= region.y + region.h + EPS);
    if (!inside.length) return null;
    if (inside.length === 1) return { leaf: inside[0] };
    const tryCuts = (axis) => {
      const pos = axis === 'y' ? 'y' : 'x', size = axis === 'y' ? 'h' : 'w';
      const lo = region[pos], hi = region[pos] + region[size];
      const edges = new Set();
      for (const r of inside) { edges.add(r[pos]); edges.add(r[pos] + r[size]); }
      const cuts = Array.from(edges).filter((c) => c > lo + EPS && c < hi - EPS && inside.every((r) => !(r[pos] < c - EPS && r[pos] + r[size] > c + EPS))).sort((a, b) => a - b);
      if (!cuts.length) return null;
      const bounds = [lo, ...cuts, hi], parts = [];
      for (let i = 0; i < bounds.length - 1; i++) {
        const sub = Object.assign({}, region); sub[pos] = bounds[i]; sub[size] = bounds[i + 1] - bounds[i];
        const node = decompose(inside, sub);
        if (node) parts.push(node);
      }
      return parts.length > 1 ? { dir: axis === 'y' ? 'rows' : 'cols', parts } : (parts[0] || null);
    };
    return tryCuts('y') || tryCuts('x') || { dir: 'free', parts: inside.slice().sort((a, b) => a.y - b.y || a.x - b.x).map((r) => ({ leaf: r })) };
  }
  function numberPatches(block) { // reading order, 1-based
    return block.patches.map((p, i) => ({ i, b: patchBox(p) })).sort((a, b) => a.b.y - b.b.y || a.b.x - b.b.x).reduce((m, o, k) => { m[o.i] = k + 1; return m; }, {});
  }
  function listWords(arr) { return arr.length <= 1 ? arr.join('') : arr.slice(0, -1).join(', ') + ' and ' + arr[arr.length - 1]; }
  function blockSteps(q, block, fabName) {
    const sa = q.settings.sa, u = q.blockSize / block.n;
    const nums = numberPatches(block);
    const steps = [];
    const fabOf = (role) => fabName(roleFabric(q, block.id, role));
    // units first
    const units = new Map();
    block.patches.forEach((p, i) => {
      if (p.t === 'sq') return;
      let key, text;
      const box = patchBox(p);
      const trim = fmtDims(box.w * u + 2 * sa, box.h * u + 2 * sa);
      if (p.t === 'hst') {
        const pair = p.roles.map(fabOf).sort();
        key = 'hst|' + p.s + '|' + pair.join('+');
        text = (n) => `Make ${n} half-square triangle unit${n > 1 ? 's' : ''} from ${pair[0]} and ${pair[1]}: sew one triangle of each along the long edge, press toward the darker fabric, and trim to ${trim}.`;
      } else if (p.t === 'qst') {
        const f = p.roles.map(fabOf);
        key = 'qst|' + p.s + '|' + f.join('+');
        text = (n) => `Make ${n} quarter-square triangle unit${n > 1 ? 's' : ''}: sew the ${f[0]} (top) triangle to the ${f[1]} (right) triangle and the ${f[2]} (bottom) triangle to the ${f[3]} (left) triangle along their short edges, then join the two halves along the long edge, matching the center. Trim to ${trim}.`;
      } else {
        const f = p.roles.map(fabOf);
        key = 'goose|' + Math.max(p.w, p.h) + '|' + f.join('+');
        text = (n) => `Make ${n} flying geese unit${n > 1 ? 's' : ''}: sew one ${f[1]} triangle to each short side of the ${f[0]} triangle, press toward the triangles, and trim to ${trim}, keeping ${fmtIn(sa)} above the goose’s point.`;
      }
      if (!units.has(key)) units.set(key, { text, n: 0, nums: [] });
      const e = units.get(key); e.n++; e.nums.push(nums[i]);
    });
    for (const e of units.values()) steps.push(e.text(e.n) + ` These are #${listWords(e.nums.sort((a, b) => a - b).map(String))} on the diagram.`);
    // assembly
    const rects = block.patches.map((p, i) => Object.assign({ num: nums[i] }, patchBox(p)));
    const tree = decompose(rects, { x: 0, y: 0, w: block.n, h: block.n });
    let sec = 0;
    const L = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const walk = (node, top) => {
      if (!node) return null;
      if (node.leaf) return '#' + node.leaf.num;
      const names = node.parts.map((p) => walk(p, false)).filter(Boolean);
      const w = node.dir === 'cols' ? 'side by side, left to right' : node.dir === 'rows' ? 'top to bottom' : 'in number order';
      const name = top ? null : 'section ' + L[sec++ % 26];
      if (node.dir === 'free') steps.push(`Join ${listWords(names)} in number order following the diagram. This part has no straight seam all the way across, so it needs a partial seam: sew the first seam only partway, add the other pieces around it, then finish that first seam.`);
      else steps.push(`Sew ${listWords(names)} ${w}${top ? ' to finish the block' : ` to make ${name}`}.`);
      return name;
    };
    const topName = walk(tree, true);
    if (tree && tree.leaf) steps.push('This block is a single unit, so there is nothing more to join.');
    const cov = blockCoverage(block);
    if (tree && !tree.leaf) steps.push('Press each seam to one side as you go, alternating direction from row to row so the seams nest.');
    steps.push(`The finished block measures ${fmtIn(q.blockSize + 2 * sa)} square including seam allowances (${fmtIn(q.blockSize)} once sewn into the quilt).`);
    if (cov < 1 - 1e-3) steps.unshift('Note: part of this block has no fabric yet. Fill the empty spots before cutting.');
    return { steps, numbers: nums, decomposable: !!tree && tree.dir !== 'free', topName };
  }
  function quiltSteps(q, fabName) {
    const d = quiltDims(q), sa = q.settings.sa, steps = [];
    const blocksN = blockCount(q);
    const tri = settingTriangles(q);
    if (tri) {
      const diagRows = q.rows + q.cols - 1;
      steps.push(`Lay out the ${blocksN} blocks on point (turned 45°) in ${diagRows} diagonal row${diagRows > 1 ? 's' : ''}, matching the quilt picture (watch each block’s turn).` +
        (tri.side.count ? ` Put a ${fabName(tri.side.fab)} side setting triangle at each end of a row that meets the edge, with its long edge on the outside.` : '') + ' Leave the four corners for last.');
      steps.push('Sew each diagonal row together. The short sides of the setting triangles are on the bias, so handle them gently and don’t pull them as you sew.');
      steps.push(`Sew the diagonal rows together, pinning where the seams meet. Then center a ${fabName(tri.corner.fab)} corner triangle on each corner block and sew it on.`);
      steps.push(tri.extra > 0
        ? `The setting and corner triangles are cut ${fmtIn(tri.extra)} bigger than exact. Trim all four edges straight, leaving ${fmtIn(sa)} beyond the block points, and square up the corners.`
        : `Square up the edges if needed, keeping ${fmtIn(sa)} beyond the block points.`);
    } else if (d.sw) {
      steps.push(`Lay out the ${blocksN} blocks in ${q.rows} rows of ${q.cols}, matching the quilt picture (watch each block’s turn).`);
      steps.push(`For each block row, sew the blocks together with a ${fabName(q.sash.fab)} sashing strip (${fmtDims(d.sw + 2 * sa, q.blockSize + 2 * sa)}) between them${d.outer ? ' and at each end' : ''}.`);
      steps.push(`Make the sashing rows: alternate ${fabName(q.sash.corner != null ? q.sash.corner : q.sash.fab)} cornerstones (${fmtIn(d.sw + 2 * sa)} squares) with sashing strips${d.outer ? ', starting and ending with a cornerstone' : ''}.`);
      steps.push(`Sew the block rows and sashing rows together, alternating them${d.outer ? ', with a sashing row at the top and bottom' : ''} and pinning at every cornerstone.`);
    } else {
      steps.push(`Lay out the ${blocksN} blocks in ${q.rows} rows of ${q.cols}, matching the quilt picture (watch each block’s turn).`);
      steps.push('Sew the blocks in each row together. Press each row’s seams the opposite way from the row above so the seams nest.');
      steps.push('Sew the rows together, pinning where the seams meet.');
    }
    steps.push(`The quilt center should measure ${fmtDims(d.innerW + 2 * sa, d.innerH + 2 * sa)}.`);
    borderCuts(q).forEach((b, i) => {
      steps.push(`Border ${i + 1} (${fabName(b.fab)}): measure the quilt through the middle before cutting. Sew the two side strips (${fmtDims(b.width, b.sideLen)}) on first, then the top and bottom strips (${fmtDims(b.width, b.topLen)}). Join strips end to end where they need to be longer than the fabric is wide.`);
    });
    const back = backingCalc(q), bat = battingCalc(q), bind = bindingCalc(q);
    steps.push(back.seams === 'none'
      ? `Backing: cut one piece ${fmtDims(back.w, back.h)} from ${fabName(back.fab)}.`
      : `Backing: cut ${back.panels} panels ${fmtIn(back.len)} long from ${fabName(back.fab)}, remove the selvages and sew them together with ${back.seams} seams. Trim to about ${fmtDims(back.w, back.h)}.`);
    steps.push(`Batting: ${bat.pkg ? `a ${bat.pkg.name.toLowerCase()} package (${bat.pkg.w}″ × ${bat.pkg.h}″) covers the ${fmtDims(bat.w, bat.h)} you need` : `piece batting to ${fmtDims(bat.w, bat.h)}`}.`);
    steps.push('Layer the backing (right side down), batting and top (right side up). Baste and quilt as you like, then trim the batting and backing even with the top.');
    steps.push(`Binding: join ${bind.strips} ${fabName(bind.fab)} strips ${fmtIn(bind.width)} wide end to end with diagonal seams (about ${Math.ceil(bind.length)}″ in all). Press in half lengthwise, sew to the front with the raw edges matched, miter the corners, and fold to the back to hand or machine stitch.`);
    return steps;
  }

  // ---------- scrappy fill and layout tools ----------
  function rng(seed) { let s = (seed >>> 0) || 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
  function scrappyFill(q, role, fabIds, cellsSel, random, custom) {
    random = random || Math.random;
    if (!fabIds || !fabIds.length) return 0;
    let n = 0;
    const pick = (r, c) => {
      const avoid = new Set();
      for (const nb of earlierNeighbors(q, r, c)) if (nb && nb.roles && nb.roles[role] != null) avoid.add(nb.roles[role]);
      const choices = fabIds.filter((f) => !avoid.has(f));
      const pool = choices.length ? choices : fabIds;
      return pool[Math.floor(random() * pool.length) % pool.length];
    };
    for (const [r, c] of cellKeys(q)) {
      if (cellsSel && !cellsSel.some(([rr, cc]) => rr === r && cc === c)) continue;
      const cell = cellAt(q, r, c);
      const blk = getBlock(cell.b, custom);
      if (!blk || !blockRoles(blk).includes(role)) continue;
      cell.roles = Object.assign({}, cell.roles || {}, { [role]: pick(r, c) });
      n++;
    }
    return n;
  }
  // on point, blocks that share a side are an edge block and an inner block, so those alternate
  const altOf = (q, r, c) => (isOnPoint(q) ? (isWhole(r) ? 0 : 1) : (r + c) % 2);
  function checkerboard(q, a, b) { for (const [r, c] of cellKeys(q)) setCell(q, r, c, { b: altOf(q, r, c) ? b : a, rot: 0, flip: false }); }
  function fillAll(q, a) { for (const [r, c] of cellKeys(q)) { const o = cellAt(q, r, c); setCell(q, r, c, { b: a, rot: o.rot || 0, flip: !!o.flip }); } }
  function rotatePattern(q, kind) {
    for (const [r, c] of cellKeys(q)) {
      const cell = cellAt(q, r, c);
      const fr = Math.floor(r), fc = Math.floor(c);
      if (kind === 'alternate') cell.rot = altOf(q, r, c);
      else if (kind === 'quarters') cell.rot = [[0, 1], [3, 2]][fr % 2][fc % 2]; // groups of four turn around a center
      else if (kind === 'rows') cell.rot = (isOnPoint(q) ? Math.round(r * 2) : r) % 4;
      else cell.rot = 0;
    }
  }
  // fabrics a block instance shows, role by role
  function cellRoleMap(q, cell, custom) {
    const blk = getBlock(cell.b, custom);
    if (!blk) return {};
    const m = {};
    for (const r of blockRoles(blk)) m[r] = roleFabric(q, blk.id, r, cell);
    return m;
  }
  function recolorCell(q, cell, fromFab, toFab, custom) {
    const blk = getBlock(cell.b, custom); if (!blk) return 0;
    let n = 0;
    for (const r of blockRoles(blk)) if (roleFabric(q, blk.id, r, cell) === fromFab) { cell.roles = Object.assign({}, cell.roles || {}, { [r]: toFab }); n++; }
    if (cell.paint) for (const k of Object.keys(cell.paint)) if (cell.paint[k] === fromFab) { cell.paint[k] = toFab; n++; }
    return n;
  }
  function fabricsInQuilt(q, custom) {
    const s = new Set();
    for (const p of quiltPieces(q, custom)) if (p.fab != null) s.add(p.fab);
    for (const b of q.borders) if (b.fab != null) s.add(b.fab);
    if (q.binding.fab != null) s.add(q.binding.fab);
    if (q.backing.fab != null) s.add(q.backing.fab);
    return s;
  }

  const QM = {
    SQ2, ceil8, round16, is8, fmtIn, fmtDims, fmtYd, yardsUp, parseInches, hexRgb, lightness, valueBand,
    R, Hc, Q, G, patchBox, piecePolys, pieceKinds, polyArea, pointIn, blockRoles, blockCoverage, placePatch, removeAt, pieceAt,
    LIBRARY, libBlock, cleanSizes, SIZE_PRESETS, BATTING, DEFAULT_SETTINGS, uid, makeQuilt, resizeQuilt, quiltDims, fitToSize,
    isOnPoint, ensureInner, setLayout, cellAt, setCell, cellKeys, allCells, blockCount, earlierNeighbors, settingTriangles,
    getBlock, roleFabric, pieceFabric, ensureBlockColors, cutFor, cutKey, cutLabel, quiltPieces, cutList,
    borderCuts, bindingCalc, backingCalc, battingCalc, cuttingPlan, yardage, shortfalls, fabricL, valueReport,
    decompose, numberPatches, blockSteps, quiltSteps, rng, scrappyFill, checkerboard, fillAll, rotatePattern,
    cellRoleMap, recolorCell, fabricsInQuilt,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = QM;
  else root.QM = QM;
})(typeof window !== 'undefined' ? window : this);

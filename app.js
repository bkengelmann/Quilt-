/* Selvage quilt planner: the app. Logic lives in model.js (window.QM). */
(function () {
  'use strict';
  const QM = window.QM;
  const KEY = 'selvage.v1', PKEY = 'selvage.photos.v1', OKEY = 'selvage.orig.v1';
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const fmt = QM.fmtIn;

  let S = null;          // { fabrics, blocks (custom), quilts, cur }
  let photos = {};       // fabric id -> data URL (kept apart so undo stays light)
  let origs = {};        // fabric id -> the full photo the swatch was cropped from
  let undoStack = [], redoStack = [];
  const ui = { tab: 'design', mode: 'place', placeBlock: null, paintFab: null, scope: 'all', sel: [], zoom: 1, gray: false, editor: null, sheet: null, scrap: null };

  // ---------- storage ----------
  const STARTER = [
    { name: 'Indigo', color: '#22315e' }, { name: 'Muslin', color: '#efe5cf' }, { name: 'Madder', color: '#a3352b' },
    { name: 'Goldenrod', color: '#d29a2c' }, { name: 'Sage', color: '#7f9675' },
  ];
  function seed() {
    S = { fabrics: STARTER.map((f) => ({ id: QM.uid('f'), name: f.name, color: f.color, scale: 6, have: null })), blocks: [], quilts: [], cur: null };
    const q = QM.makeQuilt({ name: 'First quilt', blockId: 'lib:sawtooth', blockSize: 12, rows: 5, cols: 4 });
    QM.ensureBlockColors(q, QM.libBlock('lib:sawtooth'), [S.fabrics[2], S.fabrics[1]]);
    q.binding.fab = S.fabrics[0].id; q.backing.fab = S.fabrics[1].id;
    S.quilts.push(q); S.cur = q.id;
  }
  function load() {
    try { S = JSON.parse(localStorage.getItem(KEY)); } catch (e) { S = null; }
    if (!S || !Array.isArray(S.quilts) || !S.quilts.length) seed();
    S.blocks = S.blocks || []; S.fabrics = S.fabrics || [];
    for (const q of S.quilts) {
      q.settings = Object.assign({}, QM.DEFAULT_SETTINGS, q.settings || {});
      q.sash = q.sash || { w: 0, fab: null, corner: null, outer: false };
      q.borders = q.borders || []; q.binding = q.binding || { fab: null }; q.backing = q.backing || { fab: null }; q.checks = q.checks || {};
      q.layout = q.layout || 'straight'; q.setting = q.setting || { fab: null, corner: null }; q.inner = q.inner || []; QM.ensureInner(q);
    }
    if (!S.quilts.find((q) => q.id === S.cur)) S.cur = S.quilts[0].id;
    try { photos = JSON.parse(localStorage.getItem(PKEY)) || {}; } catch (e) { photos = {}; }
    try { origs = JSON.parse(localStorage.getItem(OKEY)) || {}; } catch (e) { origs = {}; }
  }
  let saveTimer = null;
  function save(now) {
    clearTimeout(saveTimer);
    const run = () => {
      try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast('Could not save: the phone’s storage for this app is full.'); }
    };
    if (now) run(); else saveTimer = setTimeout(run, 150);
  }
  // the full photo behind each cropped swatch, so it can be cropped again
  function saveOrigs() {
    try { localStorage.setItem(OKEY, JSON.stringify(origs)); return true; } catch (e) { return false; }
  }
  function savePhotos() {
    try { localStorage.setItem(PKEY, JSON.stringify(photos)); return true; } catch (e) { toast('Storage is full, so that photo can’t be kept. Remove a few fabric photos and try again.'); return false; }
  }
  const Q = () => S.quilts.find((q) => q.id === S.cur);
  const fab = (id) => S.fabrics.find((f) => f.id === id) || null;
  const fabName = (id) => { const f = fab(id); return f ? f.name : 'unassigned fabric'; };
  const block = (id) => QM.getBlock(id, S.blocks);

  // ---------- undo ----------
  function snapshot() { return JSON.stringify({ fabrics: S.fabrics, blocks: S.blocks, quilts: S.quilts, cur: S.cur }); }
  function commit(fn, keepRedo) {
    undoStack.push(snapshot()); if (undoStack.length > 40) undoStack.shift();
    if (!keepRedo) redoStack = [];
    fn();
    save(); render();
  }
  function restore(json) { const o = JSON.parse(json); S.fabrics = o.fabrics; S.blocks = o.blocks; S.quilts = o.quilts; S.cur = o.cur; ui.sel = []; save(); render(); }

  // ---------- toast ----------
  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  // ---------- drawing ----------
  function fillOf(id, px) {
    if (id == null) return `url(#${px}-none)`;
    const f = fab(id);
    if (!f) return `url(#${px}-none)`;
    if (photos[id]) return `url(#${px}-p-${id})`;
    return f.color || '#999';
  }
  function defs(px, ids) {
    let s = `<pattern id="${px}-none" patternUnits="userSpaceOnUse" width="1" height="1"><rect width="1" height="1" fill="#e4dccb"/><path d="M0 1L1 0" stroke="#b9ad95" stroke-width=".12"/></pattern>`;
    for (const id of ids) {
      const f = fab(id); if (!f || !photos[id]) continue;
      const w = f.scale || 6, h = w / (f.aspect || 1);
      s += `<pattern id="${px}-p-${id}" patternUnits="userSpaceOnUse" width="${w}" height="${h}"><image href="${photos[id]}" width="${w}" height="${h}" preserveAspectRatio="none"/></pattern>`;
    }
    return `<defs>${s}</defs>`;
  }
  const pts = (poly) => poly.map(([x, y]) => +x.toFixed(4) + ',' + +y.toFixed(4)).join(' ');
  // polygons of one block, in unit coordinates
  function blockPolys(blk, colorAt, extra) {
    let s = '';
    blk.patches.forEach((p, pi) => {
      QM.piecePolys(p).forEach((poly, ki) => {
        s += `<polygon points="${pts(poly)}" fill="${colorAt(pi, ki, p.roles[ki])}"${extra ? extra(pi, ki) : ''}/>`;
      });
    });
    return s;
  }
  function usedIds(q) {
    const ids = new Set(QM.fabricsInQuilt(q, S.blocks));
    if (q.sash.fab != null) ids.add(q.sash.fab);
    if (q.sash.corner != null) ids.add(q.sash.corner);
    return ids;
  }
  function quiltSVG(q, opt) {
    opt = opt || {};
    const px = opt.px || 'q';
    const d = QM.quiltDims(q), B = q.blockSize, sw = d.sw, o = d.outer ? sw : 0;
    const bt = q.borders.reduce((a, b) => a + (b.w > 0 ? b.w : 0), 0);
    let body = '';
    // borders, outermost first
    let off = 0;
    const bs = q.borders.filter((b) => b.w > 0);
    for (let i = bs.length - 1; i >= 0; i--) {
      body += `<rect x="${off}" y="${off}" width="${d.W - 2 * off}" height="${d.H - 2 * off}" fill="${fillOf(bs[i].fab, px)}" data-part="border" data-i="${q.borders.indexOf(bs[i])}" class="seam"/>`;
      off += bs[i].w;
    }
    if (d.onPoint) body += onPointSVG(q, d, bt, px, opt);
    else if (sw) {
      body += `<rect x="${bt}" y="${bt}" width="${d.innerW}" height="${d.innerH}" fill="${fillOf(q.sash.fab, px)}" data-part="sash" class="seam"/>`;
      const cf = fillOf(q.sash.corner != null ? q.sash.corner : q.sash.fab, px);
      const xs = [], ys = [];
      for (let c = d.outer ? 0 : 1; c <= q.cols - (d.outer ? 0 : 1); c++) xs.push(bt + c * (B + sw) - (d.outer ? 0 : sw));
      for (let r = d.outer ? 0 : 1; r <= q.rows - (d.outer ? 0 : 1); r++) ys.push(bt + r * (B + sw) - (d.outer ? 0 : sw));
      for (const x of xs) for (const y of ys) body += `<rect x="${x}" y="${y}" width="${sw}" height="${sw}" fill="${cf}" data-part="corner" class="seam"/>`;
    }
    if (!d.onPoint) for (let r = 0; r < q.rows; r++) for (let c = 0; c < q.cols; c++) {
      const cell = q.cells[r][c];
      const x = bt + o + c * (B + sw), y = bt + o + r * (B + sw);
      const blk = block(cell.b);
      let tf = `translate(${x + B / 2} ${y + B / 2})`;
      if (cell.rot) tf += ` rotate(${cell.rot * 90})`;
      if (cell.flip) tf += ' scale(-1 1)';
      tf += ` translate(${-B / 2} ${-B / 2})`;
      if (!blk) { body += `<rect x="${x}" y="${y}" width="${B}" height="${B}" fill="url(#${px}-none)" data-r="${r}" data-c="${c}"/>`; continue; }
      const u = B / blk.n;
      const inner = blockPolys(blk, (pi, ki, role) => fillOf(QM.pieceFabric(q, cell, blk.id, pi, ki, role), px),
        opt.interactive ? (pi, ki) => ` data-r="${r}" data-c="${c}" data-p="${pi}" data-k="${ki}"` : null);
      body += `<g transform="${tf}"><g transform="scale(${u})" class="blk">${inner}</g></g>`;
      if (opt.interactive && ui.mode === 'select' && ui.sel.some(([a, b]) => a === r && b === c)) body += `<rect x="${x + 0.15}" y="${y + 0.15}" width="${B - 0.3}" height="${B - 0.3}" class="selbox"/>`;
    }
    if (q.binding.fab != null) body += `<rect x="0" y="0" width="${d.W}" height="${d.H}" fill="none" stroke="${fab(q.binding.fab) ? fab(q.binding.fab).color : '#999'}" stroke-width="0.7"/>`;
    const pad = 0.6;
    return `<svg class="quilt${opt.gray ? ' gray' : ''}" viewBox="${-pad} ${-pad} ${d.W + 2 * pad} ${d.H + 2 * pad}" xmlns="http://www.w3.org/2000/svg">${defs(px, usedIds(q))}${body}</svg>`;
  }
  // setting triangles, corner triangles and the blocks turned 45°
  function onPointSVG(q, d, bt, px, opt) {
    const B = q.blockSize, D = d.diag, h = D / 2, W = d.innerW, H = d.innerH;
    const st = q.setting || {}, sf = fillOf(st.fab, px), cf = fillOf(st.corner != null ? st.corner : st.fab, px);
    const tri = (p, part) => `<polygon points="${pts(p.map(([x, y]) => [bt + x, bt + y]))}" fill="${part === 'cornerTri' ? cf : sf}" data-part="${part}" class="seam"/>`;
    let s = '';
    for (let c = 0; c < q.cols - 1; c++) {
      const x = (c + 1) * D;
      s += tri([[x - h, 0], [x + h, 0], [x, h]], 'setting') + tri([[x - h, H], [x + h, H], [x, H - h]], 'setting');
    }
    for (let r = 0; r < q.rows - 1; r++) {
      const y = (r + 1) * D;
      s += tri([[0, y - h], [0, y + h], [h, y]], 'setting') + tri([[W, y - h], [W, y + h], [W - h, y]], 'setting');
    }
    s += tri([[0, 0], [h, 0], [0, h]], 'cornerTri') + tri([[W, 0], [W - h, 0], [W, h]], 'cornerTri')
      + tri([[0, H], [h, H], [0, H - h]], 'cornerTri') + tri([[W, H], [W - h, H], [W, H - h]], 'cornerTri');
    for (const [r, c] of QM.cellKeys(q)) {
      const cell = QM.cellAt(q, r, c), blk = block(cell.b);
      const cx = bt + (c + 0.5) * D, cy = bt + (r + 0.5) * D;
      let tf = `translate(${+cx.toFixed(4)} ${+cy.toFixed(4)}) rotate(${45 + (cell.rot || 0) * 90})`;
      if (cell.flip) tf += ' scale(-1 1)';
      tf += ` translate(${-B / 2} ${-B / 2})`;
      if (!blk) { s += `<g transform="${tf}"><rect width="${B}" height="${B}" fill="url(#${px}-none)" data-r="${r}" data-c="${c}"/></g>`; continue; }
      const u = B / blk.n;
      const inner = blockPolys(blk, (pi, ki, role) => fillOf(QM.pieceFabric(q, cell, blk.id, pi, ki, role), px),
        opt.interactive ? (pi, ki) => ` data-r="${r}" data-c="${c}" data-p="${pi}" data-k="${ki}"` : null);
      s += `<g transform="${tf}"><g transform="scale(${u})" class="blk">${inner}</g>`;
      if (opt.interactive && ui.mode === 'select' && ui.sel.some(([a, b]) => a === r && b === c)) s += `<rect x="0.15" y="0.15" width="${B - 0.3}" height="${B - 0.3}" class="selbox"/>`;
      s += '</g>';
    }
    return s;
  }
  function blockSVG(blk, q, opt) {
    opt = opt || {};
    const px = opt.px || 'b' + Math.random().toString(36).slice(2, 7);
    const ids = new Set(Object.values(q.blockColors[blk.id] || {}).filter((x) => x != null));
    const colorAt = opt.colorAt || ((pi, ki, role) => fillOf(QM.roleFabric(q, blk.id, role), px));
    let s = blockPolys(blk, colorAt, opt.extra);
    if (opt.grid) for (let i = 1; i < blk.n; i++) s += `<path d="M${i} 0V${blk.n}M0 ${i}H${blk.n}" class="grid"/>`;
    if (opt.numbers) {
      const nums = QM.numberPatches(blk);
      blk.patches.forEach((p, i) => {
        const b = QM.patchBox(p), r = Math.min(0.42, Math.min(b.w, b.h) * 0.36, 0.3 * Math.max(1, blk.n / 5));
        s += `<circle cx="${b.x + b.w / 2}" cy="${b.y + b.h / 2}" r="${r}" class="numdot"/><text x="${b.x + b.w / 2}" y="${b.y + b.h / 2}" font-size="${r * 1.15}" class="num">${nums[i]}</text>`;
      });
    }
    return `<svg class="${opt.cls || 'bthumb'}" viewBox="-0.02 -0.02 ${blk.n + 0.04} ${blk.n + 0.04}" xmlns="http://www.w3.org/2000/svg">${defs(px, opt.ids || ids)}${s}</svg>`;
  }
  function swatch(id, cls) {
    const f = fab(id);
    if (!f) return `<span class="sw none ${cls || ''}"></span>`;
    const bg = photos[id] ? `background-image:url(${photos[id]});background-size:cover` : `background:${f.color}`;
    return `<span class="sw ${cls || ''}" style="${bg}"></span>`;
  }
  function fabSelect(bind, value, allowNone, noneLabel) {
    let s = `<select data-bind="${bind}">`;
    if (allowNone !== false) s += `<option value="">${noneLabel || 'None'}</option>`;
    for (const f of S.fabrics) s += `<option value="${f.id}"${f.id === value ? ' selected' : ''}>${esc(f.name)}</option>`;
    return s + '</select>';
  }

  // ---------- views ----------
  function render() {
    const q = Q();
    $('#qname').textContent = q.name;
    $('#undoBtn').disabled = !undoStack.length; $('#redoBtn').disabled = !redoStack.length;
    for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('on', b.dataset.tab === ui.tab);
    const v = $('#view');
    const wrap = $('.qwrap', v);
    const scroll = wrap ? [wrap.scrollLeft, wrap.scrollTop] : null;
    const y = v.scrollTop;
    v.innerHTML = ui.tab === 'design' ? vDesign(q) : ui.tab === 'blocks' ? (ui.editor ? vEditor(q) : vBlocks(q)) : ui.tab === 'fabrics' ? vFabrics(q) : ui.tab === 'cut' ? vCut(q) : vPattern(q);
    v.scrollTop = y;
    const w2 = $('.qwrap', v);
    if (w2 && scroll) { w2.scrollLeft = scroll[0]; w2.scrollTop = scroll[1]; }
    if (ui.sheet) renderSheet();
  }

  const MODE_HINT = {
    place: 'Pick a block below, then tap squares in the quilt to place it. Tap a block that’s already there to turn it.',
    paint: 'Pick a fabric, then tap any piece to color it.',
    select: 'Tap blocks to select them, then turn, mirror or recolor them below.',
  };
  function vDesign(q) {
    if (!ui.placeBlock || !q.blocks.includes(ui.placeBlock)) ui.placeBlock = q.blocks[0];
    if (!ui.paintFab || !fab(ui.paintFab)) ui.paintFab = S.fabrics[0] && S.fabrics[0].id;
    const d = QM.quiltDims(q);
    let ctx = '';
    if (ui.mode === 'place') {
      ctx = `<div class="strip">${q.blocks.map((id) => { const b = block(id); return b ? `<button class="tile${id === ui.placeBlock ? ' on' : ''}" data-act="pickBlock" data-id="${id}">${blockSVG(b, q)}<span>${esc(b.name)}</span></button>` : ''; }).join('')}
        <button class="tile add" data-act="tab" data-tab="blocks"><span class="plus">+</span><span>More blocks</span></button></div>`;
    } else if (ui.mode === 'paint') {
      ctx = `<div class="strip">${S.fabrics.map((f) => `<button class="ftile${f.id === ui.paintFab ? ' on' : ''}" data-act="pickFab" data-id="${f.id}">${swatch(f.id)}<span>${esc(f.name)}</span></button>`).join('')}
        <button class="ftile add" data-act="tab" data-tab="fabrics"><span class="sw plus">+</span><span>Add</span></button></div>
        <div class="seg small" role="group">${[['all', 'Every block like it'], ['cell', 'Just this block'], ['piece', 'Just this piece']].map(([k, t]) => `<button data-act="scope" data-v="${k}" class="${ui.scope === k ? 'on' : ''}">${t}</button>`).join('')}</div>`;
    } else {
      const n = ui.sel.length;
      ctx = `<div class="selbar"><b>${n ? n + ' selected' : 'Nothing selected'}</b>
        <button data-act="selAll">All</button><button data-act="selNone"${n ? '' : ' disabled'}>None</button></div>
        <div class="btnrow">
          <button data-act="rotSel"${n ? '' : ' disabled'}>Turn ↻</button>
          <button data-act="flipSel"${n ? '' : ' disabled'}>Mirror ⇋</button>
          <button data-act="recolor"${n ? '' : ' disabled'}>Recolor</button>
          <button data-act="scrappy" data-sel="1"${n ? '' : ' disabled'}>Scrappy</button>
          <button data-act="setSel"${n ? '' : ' disabled'}>Change block</button>
          <button data-act="clearSel"${n ? '' : ' disabled'}>Undo color changes</button>
        </div>`;
    }
    return `<section class="view">
      <div class="seg modes" role="group">${['place', 'paint', 'select'].map((m) => `<button data-act="mode" data-v="${m}" class="${ui.mode === m ? 'on' : ''}">${m[0].toUpperCase() + m.slice(1)}</button>`).join('')}</div>
      <p class="hint">${MODE_HINT[ui.mode]}</p>
      <div class="qwrap" data-act-zone="quilt"><div class="qinner" style="width:${ui.zoom * 100}%">${quiltSVG(q, { interactive: true, gray: ui.gray })}</div></div>
      <div class="zoombar">
        <button class="ibtn" data-act="zoom" data-v="-1" aria-label="Zoom out">−</button>
        <span class="zv">${ui.zoom}×</span>
        <button class="ibtn" data-act="zoom" data-v="1" aria-label="Zoom in">+</button>
        <span class="grow"></span>
        <label class="toggle"><input type="checkbox" data-bind="gray"${ui.gray ? ' checked' : ''}><span>Value check</span></label>
      </div>
      <div class="ctx">${ctx}</div>
      <div class="card">
        <h3>Layout</h3>
        <div class="btnrow">
          <button data-act="fillAll">Fill all with block</button>
          <button data-act="checker">Alternate two blocks</button>
          <button data-act="turnPat">Turn pattern</button>
          <button data-act="scrappy">Scrappy fill</button>
          <button data-act="valueReport">Value report</button>
        </div>
      </div>
      <div class="card">
        <h3>Size and finishing</h3>
        <div class="facts">
          <div><small>Finished size</small><b>${fmt(d.W)} × ${fmt(d.H)}</b></div>
          <div><small>Blocks</small><b>${QM.blockCount(q)} at ${fmt(q.blockSize)}</b></div>
          <div><small>Layout</small><b>${d.onPoint ? `On point, ${q.cols} across × ${q.rows} down` : `${q.rows} rows × ${q.cols}`}</b></div>
          <div><small>Borders</small><b>${q.borders.filter((b) => b.w > 0).length || 'None'}${d.sw ? ' + sashing' : ''}</b></div>
        </div>
        <button class="primary wide" data-act="sizeSheet">Size, borders, backing and binding</button>
      </div>
    </section>`;
  }

  function vBlocks(q) {
    const inQ = q.blocks.map(block).filter(Boolean);
    const tile = (b) => `<button class="tile" data-act="blockInfo" data-id="${b.id}">${blockSVG(b, q)}<span>${esc(b.name)}</span></button>`;
    return `<section class="view">
      <div class="card"><h3>In this quilt</h3><div class="tilegrid">${inQ.map(tile).join('')}</div></div>
      <div class="card"><h3>My blocks</h3>
        <div class="tilegrid">${S.blocks.map(tile).join('')}<button class="tile add" data-act="newBlock"><span class="plus">+</span><span>Draw a block</span></button></div>
      </div>
      <div class="card"><h3>Library</h3><div class="tilegrid">${QM.LIBRARY.map(tile).join('')}</div></div>
    </section>`;
  }

  const TOOLS = [['sq', 'Square'], ['rect', 'Rectangle'], ['hst', 'Half-square'], ['qst', 'Quarter-square'], ['goose', 'Goose'], ['paint', 'Paint'], ['erase', 'Erase']];
  function editorColors(ed) {
    return (pi, ki, role) => fillOf(ed.map[role], 'ed');
  }
  function vEditor(q) {
    const ed = ui.editor, b = ed.block;
    const cov = QM.blockCoverage(b);
    const clean = QM.is8(q.blockSize / b.n);
    const orient = ed.tool === 'hst' ? ['tl', 'tr', 'br', 'bl'] : ed.tool === 'goose' ? ['u', 'r', 'd', 'l'] : null;
    const oLabel = { tl: '◤', tr: '◥', br: '◢', bl: '◣', u: '▲', r: '▶', d: '▼', l: '◀' };
    const ids = new Set(Object.values(ed.map).filter((x) => x != null));
    const extra = (pi, ki) => ` data-ep="${pi}" data-ek="${ki}"`;
    let pend = '';
    if (ed.tool === 'rect' && ed.start) pend = `<rect x="${ed.start[0]}" y="${ed.start[1]}" width="1" height="1" class="pending"/>`;
    const cellsSvg = (() => { let s = ''; for (let y = 0; y < b.n; y++) for (let x = 0; x < b.n; x++) s += `<rect x="${x}" y="${y}" width="1" height="1" class="ecell" data-ex="${x}" data-ey="${y}"/>`; return s; })();
    const svg = `<svg class="editor" viewBox="-0.05 -0.05 ${b.n + 0.1} ${b.n + 0.1}" xmlns="http://www.w3.org/2000/svg">${defs('ed', ids)}<rect width="${b.n}" height="${b.n}" fill="url(#ed-none)"/>${cellsSvg}${blockPolys(b, editorColors(ed), extra)}${(() => { let s = ''; for (let i = 1; i < b.n; i++) s += `<path d="M${i} 0V${b.n}M0 ${i}H${b.n}" class="grid"/>`; return s; })()}${pend}</svg>`;
    return `<section class="view editorview">
      <div class="edhead"><button data-act="edCancel">Cancel</button><input data-bind="edName" value="${esc(b.name)}" aria-label="Block name"><button class="primary" data-act="edSave">Save</button></div>
      <div class="edgrid">
        <label>Grid <span class="stepper"><button data-act="edN" data-v="-1">−</button><b>${b.n} × ${b.n}</b><button data-act="edN" data-v="1">+</button></span></label>
        <label>Shape size <span class="stepper"><button data-act="edS" data-v="-1">−</button><b>${ed.size}</b><button data-act="edS" data-v="1">+</button></span></label>
      </div>
      ${svg}
      <p class="hint">${ed.tool === 'rect' ? (ed.start ? 'Now tap the opposite corner.' : 'Tap one corner of the rectangle, then the opposite corner.') : ed.tool === 'paint' ? 'Tap a piece to paint it with the main fabric.' : ed.tool === 'erase' ? 'Tap a shape to remove it.' : 'Tap the grid to place the shape. Its top-left corner goes where you tap.'}</p>
      <div class="toolrow">${TOOLS.map(([k, t]) => `<button data-act="edTool" data-v="${k}" class="${ed.tool === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      ${orient ? `<div class="toolrow orient">${orient.map((o) => `<button data-act="edOrient" data-v="${o}" class="${ed.orient[ed.tool] === o ? 'on' : ''}">${oLabel[o]}</button>`).join('')}</div>` : ''}
      <div class="fabpick">
        <div><small>Main fabric</small><div class="strip mini">${S.fabrics.map((f) => `<button class="ftile${f.id === ed.fabA ? ' on' : ''}" data-act="edFab" data-slot="A" data-id="${f.id}">${swatch(f.id)}</button>`).join('')}</div></div>
        <div><small>Second fabric</small><div class="strip mini">${S.fabrics.map((f) => `<button class="ftile${f.id === ed.fabB ? ' on' : ''}" data-act="edFab" data-slot="B" data-id="${f.id}">${swatch(f.id)}</button>`).join('')}</div></div>
      </div>
      ${cov < 0.999 ? `<p class="warn">${Math.round((1 - cov) * 100)}% of this block is still empty.</p>` : ''}
      ${clean ? '' : `<p class="warn">At ${fmt(q.blockSize)} each grid square is ${fmt(q.blockSize / b.n)}, which is hard to cut. Block sizes that cut cleanly: ${QM.cleanSizes(b.n, q.blockSize).map((s) => fmt(s)).join(', ')}.</p>`}
      ${ed.from ? `<label class="toggle"><input type="checkbox" data-bind="edSwap"${ed.swap ? ' checked' : ''}><span>Use this in place of ${esc(block(ed.from) ? block(ed.from).name : 'the original')} in this quilt</span></label>` : ''}
    </section>`;
  }

  function vFabrics(q) {
    const y = QM.yardage(q, S.blocks), short = QM.shortfalls(q, S.fabrics, S.blocks);
    const vr = QM.valueReport(q, S.fabrics, S.blocks);
    const rows = S.fabrics.map((f) => {
      const need = y.find((r) => r.fab === f.id);
      const sh = short.find((s) => s.fab === f.id);
      const L = QM.fabricL(f);
      return `<button class="frow" data-act="editFab" data-id="${f.id}">${swatch(f.id, 'big')}
        <span class="fmain"><b>${esc(f.name)}</b><small>${QM.valueBand(L)} value · ${need ? 'needs ' + QM.fmtYd(need.total) : 'not in this quilt'}${typeof f.have === 'number' ? ' · have ' + QM.fmtYd(f.have) : ''}</small></span>
        ${sh ? `<span class="badge bad">Short ${QM.fmtYd(sh.short)}</span>` : need && typeof f.have === 'number' ? '<span class="badge good">Enough</span>' : ''}</button>`;
    }).join('');
    return `<section class="view">
      <div class="btnrow big">
        <button class="primary" data-act="addPhoto">Add from photo</button>
        <button data-act="addSolid">Add a solid</button>
      </div>
      ${short.length ? `<p class="warn">You’re short on ${short.map((s) => esc(s.name)).join(', ')} for this quilt.</p>` : ''}
      <div class="card list"><h3>Stash</h3>${rows || '<p class="hint">No fabrics yet.</p>'}</div>
      <div class="card"><h3>Value check</h3>
        <p class="hint">Fabrics in this quilt from lightest to darkest, as the eye sees them in gray.</p>
        <div class="vstrip">${vr.list.map((v) => `<div class="vchip"><span class="sw" style="background:hsl(0 0% ${v.L}%)"></span><small>${esc(v.name)}</small><em>${v.band}</em></div>`).join('')}</div>
        ${vr.oneBand ? '<p class="warn">Every fabric sits in the same value range, so the pattern may blur together.</p>' : ''}
        ${vr.warnings.map((w) => `<p class="warn">${esc(w.a)} and ${esc(w.b)} are close in value in ${esc(w.block)}, so that seam may disappear.</p>`).join('')}
      </div>
    </section>`;
  }

  function vCut(q) {
    const d = QM.quiltDims(q), s = q.settings;
    const y = QM.yardage(q, S.blocks), plan = QM.cuttingPlan(q, S.blocks), cl = QM.cutList(q, S.blocks);
    const bat = QM.battingCalc(q), back = QM.backingCalc(q);
    const short = QM.shortfalls(q, S.fabrics, S.blocks);
    let total = 0, done = 0;
    for (const F of plan) { for (const g of F.groups) { total += g.strips; done += Math.min(g.strips, q.checks[g.checkKey] || 0); } for (const l of F.long) { total += l.strips; done += Math.min(l.strips, q.checks[l.checkKey] || 0); } }
    const boxes = (key, n) => {
      const c = q.checks[key] || 0;
      if (n > 24) return `<span class="counter"><button data-act="checkStep" data-key="${esc(key)}" data-v="-1" data-max="${n}">−</button>${c}/${n}<button data-act="checkStep" data-key="${esc(key)}" data-v="1" data-max="${n}">+</button></span>`;
      let h = '<span class="ticks">';
      for (let i = 0; i < n; i++) h += `<button class="tick${i < c ? ' on' : ''}" data-act="check" data-key="${esc(key)}" data-i="${i}" aria-label="Strip ${i + 1}"></button>`;
      return h + '</span>';
    };
    const yrows = y.map((r) => {
      const f = fab(r.fab), sh = short.find((x) => x.fab === r.fab);
      return `<tr><td>${swatch(r.fab)} ${esc(f ? f.name : 'Unassigned')}</td><td>${QM.fmtYd(r.top)}</td><td>${r.backing ? QM.fmtYd(r.backing) : ''}</td><td><b>${QM.fmtYd(r.total)}</b>${sh ? ` <span class="badge bad">short ${QM.fmtYd(sh.short)}</span>` : ''}</td></tr>`;
    }).join('');
    const planHtml = plan.map((F) => {
      const groups = F.groups.map((g) => `<div class="pstep"><div><b>Cut ${g.strips} strip${g.strips > 1 ? 's' : ''} ${fmt(g.w)} × ${fmt(s.wof)}</b>
        <small>From ${g.strips > 1 ? 'each strip' : 'it'}: ${g.parts.map((p) => `${p.n} × ${esc(p.label)}`).join('; ')}${g.left > 3 ? ` · about ${fmt(Math.floor(g.left * 4) / 4)} left over` : ''}</small></div>${boxes(g.checkKey, g.strips)}</div>`).join('');
      const longs = F.long.map((l) => {
        let what;
        if (l.binding) what = `join end to end into one strip about ${Math.ceil(l.len)}″ long for the binding`;
        else if (l.border) what = `join end to end, then cut 2 side strips ${fmt(l.border.sideLen)} and 2 top and bottom strips ${fmt(l.border.topLen)} for ${esc(l.label)}`;
        else what = `join end to end and cut one ${esc(l.label)} ${fmt(l.len)} long`;
        return `<div class="pstep"><div><b>Cut ${l.strips} strip${l.strips > 1 ? 's' : ''} ${fmt(l.w)} × ${fmt(s.wof)}</b><small>${what}</small></div>${boxes(l.checkKey, l.strips)}</div>`;
      }).join('');
      const f = fab(F.fab);
      return `<div class="pfab"><h4>${swatch(F.fab)} ${esc(f ? f.name : 'Unassigned')}</h4>${groups}${longs}</div>`;
    }).join('');
    const cutHtml = cl.map((g) => {
      const f = fab(g.fab);
      return `<div class="pfab"><h4>${swatch(g.fab)} ${esc(f ? f.name : 'Unassigned')}</h4><ul>${g.items.map((it) => `<li>${it.cutCount} × ${esc(it.label)}${it.cut.per > 1 ? ` <small>(${it.pieces} triangles)</small>` : ''}</li>`).join('')}</ul></div>`;
    }).join('');
    return `<section class="view">
      <div class="card">
        <h3>Fabric to buy</h3>
        <p class="hint">Includes a ${s.waste}% cushion. Finished quilt ${fmt(d.W)} × ${fmt(d.H)}.</p>
        <table class="ytab"><thead><tr><th>Fabric</th><th>Top</th><th>Backing</th><th>Total</th></tr></thead><tbody>${yrows}</tbody></table>
        <p class="small">Backing: ${back.seams === 'none' ? `one piece ${fmt(back.w)} × ${fmt(back.h)}` : `${back.panels} panels ${fmt(back.len)} long, ${back.seams} seams`}. Batting: ${bat.pkg ? `${bat.pkg.name} package (${bat.pkg.w}″ × ${bat.pkg.h}″)` : `piece to ${fmt(bat.w)} × ${fmt(bat.h)}`}.</p>
      </div>
      <div class="card">
        <h3>Cutting plan</h3>
        <div class="progress"><span style="width:${total ? Math.round(done / total * 100) : 0}%"></span></div>
        <p class="hint">${done} of ${total} strips cut. Strips run across the fabric from selvage to selvage, ${fmt(s.wof)} usable. Tick each strip as you cut it.</p>
        ${planHtml}
        ${done ? '<button class="wide" data-act="resetChecks">Clear the ticks</button>' : ''}
      </div>
      <div class="card"><h3>Cut list</h3><p class="hint">Every piece by fabric, with ${fmt(s.sa)} seams added.</p>${cutHtml}</div>
      <div class="card"><h3>Cutting settings</h3>
        <div class="form">
          <label>Seam allowance <select data-bind="set.sa">${[0.25, 0.375, 0.5].map((v) => `<option value="${v}"${s.sa === v ? ' selected' : ''}>${fmt(v)}</option>`).join('')}</select></label>
          <label>Usable fabric width <input type="number" inputmode="decimal" step="0.5" min="20" max="120" data-bind="set.wof" value="${s.wof}"></label>
          <label>Extra cushion (%) <input type="number" inputmode="numeric" step="1" min="0" max="50" data-bind="set.waste" value="${s.waste}"></label>
        </div>
      </div>
    </section>`;
  }

  function vPattern(q) {
    const d = QM.quiltDims(q), s = q.settings;
    const y = QM.yardage(q, S.blocks), plan = QM.cuttingPlan(q, S.blocks), bat = QM.battingCalc(q);
    const counts = {};
    for (const c of QM.allCells(q)) counts[c.b] = (counts[c.b] || 0) + 1;
    const anyOverride = QM.allCells(q).some((c) => (c.roles && Object.keys(c.roles).length) || (c.paint && Object.keys(c.paint).length));
    const blocksHtml = Object.keys(counts).map(block).filter(Boolean).map((b) => {
      const st = QM.blockSteps(q, b, fabName);
      return `<div class="pblock"><div class="pbhead">${blockSVG(b, q, { numbers: true, cls: 'pdiag' + (b.n >= 6 ? ' pdiag-big' : '') })}<div><h3>${esc(b.name)}</h3><p>Make ${counts[b.id]}. Finished ${fmt(q.blockSize)} square (${fmt(q.blockSize + 2 * s.sa)} before joining).</p></div></div>
        <ol>${st.steps.map((t) => `<li>${esc(t)}</li>`).join('')}</ol></div>`;
    }).join('');
    return `<section class="view pattern">
      <div class="noprint btnrow big"><button class="primary" data-act="print">Print or save as PDF</button></div>
      <p class="hint noprint">On iPhone, tap Print, then share the preview to Files to keep a PDF.</p>
      <article id="patternDoc">
        <header class="phead"><h1>${esc(q.name)}</h1><p>${fmt(d.W)} × ${fmt(d.H)} quilt · ${QM.blockCount(q)} blocks${d.onPoint ? ' on point' : ''}, ${fmt(q.blockSize)} finished · ${fmt(s.sa)} seams</p></header>
        <div class="pquilt">${quiltSVG(q, { px: 'pp' })}</div>
        ${anyOverride ? '<p class="small">Some blocks use different fabrics than shown in the block diagrams. Follow the quilt picture for those.</p>' : ''}
        <h2>Fabric requirements</h2>
        <table class="ytab"><thead><tr><th>Fabric</th><th>Yardage</th></tr></thead><tbody>${y.map((r) => `<tr><td>${swatch(r.fab)} ${esc(fabName(r.fab))}${r.backing ? ' <small>(includes backing)</small>' : ''}</td><td>${QM.fmtYd(r.total)}</td></tr>`).join('')}
          <tr><td>Batting</td><td>${bat.pkg ? `${bat.pkg.name} (${bat.pkg.w}″ × ${bat.pkg.h}″)` : `${fmt(bat.w)} × ${fmt(bat.h)}`}</td></tr></tbody></table>
        <p class="small">Yardage assumes ${fmt(s.wof)} of usable width and includes a ${s.waste}% cushion.</p>
        <h2>Cutting</h2>
        ${plan.map((F) => `<div class="pfab"><h4>${swatch(F.fab)} ${esc(fabName(F.fab))}</h4><ul>
          ${F.groups.map((g) => `<li>Cut ${g.strips} strip${g.strips > 1 ? 's' : ''} ${fmt(g.w)} wide. From ${g.strips > 1 ? 'each' : 'it'}, cut ${g.parts.map((p) => `${p.n} × ${esc(p.label)}`).join('; ')}.</li>`).join('')}
          ${F.long.map((l) => `<li>Cut ${l.strips} strip${l.strips > 1 ? 's' : ''} ${fmt(l.w)} wide for the ${esc(l.label)}.</li>`).join('')}
        </ul></div>`).join('')}
        <h2>Blocks</h2>
        ${blocksHtml}
        <h2>Putting the quilt together</h2>
        <ol>${QM.quiltSteps(q, fabName).map((t) => `<li>${esc(t)}</li>`).join('')}</ol>
      </article>
    </section>`;
  }

  function onPointForm(q) {
    const t = QM.settingTriangles(q), s = q.settings;
    const wide = Math.max(t.side.cut.a, t.corner.cut.a) > s.wof + 1e-6;
    return `<h4>Setting triangles</h4>
        <label>Side triangle fabric ${fabSelect('q.setting.fab', q.setting.fab)}</label>
        <label>Corner triangle fabric ${fabSelect('q.setting.corner', q.setting.corner, true, 'Same as the sides')}</label>
        <label>Cut them bigger by <select data-bind="set.triExtra">${[0, 0.25, 0.5, 0.75, 1].map((v) => `<option value="${v}"${s.triExtra === v ? ' selected' : ''}>${v ? fmt(v) : 'Nothing (exact)'}</option>`).join('')}</select></label>
        <p class="hint">${t.side.count ? `${t.side.count} side triangles from ${t.side.squares} squares ${fmt(t.side.cut.a)}, cut twice on the diagonals. ` : ''}4 corner triangles from 2 squares ${fmt(t.corner.cut.a)}, cut once. ${t.extra ? `That’s ${fmt(t.extra)} over exact, so you trim the edges to ${fmt(s.sa)} past the block points.` : 'Exact size, with no trimming room.'}</p>
        ${wide ? `<p class="warn">The setting squares are wider than your ${fmt(s.wof)} fabric. Use smaller blocks or wider fabric.</p>` : ''}
        <p class="hint">Sashing works with straight rows only.</p>`;
  }

  // ---------- sheets ----------
  function openSheet(kind, data) { ui.sheet = Object.assign({ kind }, data || {}); renderSheet(); }
  function closeSheet() { ui.sheet = null; $('#sheet').hidden = true; $('#sheetBack').hidden = true; }
  function renderSheet() {
    const sh = ui.sheet; if (!sh) return;
    const q = Q();
    const el = $('#sheet');
    let h = '';
    const head = (t) => `<div class="shead"><h2>${t}</h2><button class="ibtn" data-act="closeSheet" aria-label="Close">✕</button></div>`;
    if (sh.kind === 'size') {
      const d = QM.quiltDims(q), s = q.settings;
      const badBlocks = q.blocks.map(block).filter((b) => b && !QM.is8(q.blockSize / b.n));
      h = head('Size and finishing') + `<div class="form">
        <h4>Blocks</h4>
        <label>Finished block size (inches) <input type="number" inputmode="decimal" step="0.25" min="1" max="36" data-bind="q.blockSize" value="${q.blockSize}"></label>
        ${badBlocks.map((b) => `<p class="warn">${esc(b.name)} doesn’t divide evenly at ${fmt(q.blockSize)}. Try ${QM.cleanSizes(b.n, q.blockSize).map((x) => fmt(x)).join(', ')}.</p>`).join('')}
        <label>Layout <select data-bind="layout"><option value="straight"${d.onPoint ? '' : ' selected'}>Straight rows</option><option value="onpoint"${d.onPoint ? ' selected' : ''}>On point (blocks turned 45°)</option></select></label>
        <label>${d.onPoint ? 'Blocks down each side' : 'Rows'} <span class="stepper"><button data-act="rc" data-k="rows" data-v="-1">−</button><b>${q.rows}</b><button data-act="rc" data-k="rows" data-v="1">+</button></span></label>
        <label>${d.onPoint ? 'Blocks across the top' : 'Columns'} <span class="stepper"><button data-act="rc" data-k="cols" data-v="-1">−</button><b>${q.cols}</b><button data-act="rc" data-k="cols" data-v="1">+</button></span></label>
        ${d.onPoint ? `<p class="hint">${QM.blockCount(q)} blocks in all: ${q.rows * q.cols} touching the edges and ${(q.rows - 1) * (q.cols - 1)} between them. Each block’s diagonal is ${fmt(d.diag)}.</p>` : ''}
        <label>Fit to a bed size <select data-bind="preset"><option value="">Choose…</option>${QM.SIZE_PRESETS.map((p) => `<option value="${p.id}">${p.name} (about ${p.w}″ × ${p.h}″)</option>`).join('')}</select></label>
        <p class="result">Finished quilt: <b>${fmt(d.W)} × ${fmt(d.H)}</b></p>
        ${d.onPoint ? onPointForm(q) : `<h4>Sashing</h4>
        <label>Width between blocks (0 for none) <input type="number" inputmode="decimal" step="0.25" min="0" max="12" data-bind="q.sash.w" value="${q.sash.w}"></label>
        ${q.sash.w > 0 ? `<label>Sashing fabric ${fabSelect('q.sash.fab', q.sash.fab)}</label>
        <label>Cornerstone fabric ${fabSelect('q.sash.corner', q.sash.corner)}</label>
        <label class="toggle"><input type="checkbox" data-bind="q.sash.outer"${q.sash.outer ? ' checked' : ''}><span>Sashing around the outside too</span></label>` : ''}`}
        <h4>Borders <small>(innermost first)</small></h4>
        ${q.borders.map((b, i) => `<div class="borderrow"><label>Width <input type="number" inputmode="decimal" step="0.25" min="0" max="24" data-bind="q.borders.${i}.w" value="${b.w}"></label><label>Fabric ${fabSelect('q.borders.' + i + '.fab', b.fab)}</label><button class="ibtn" data-act="delBorder" data-i="${i}" aria-label="Remove border">✕</button></div>`).join('')}
        <button data-act="addBorder">Add a border</button>
        <h4>Binding</h4>
        <label>Binding fabric ${fabSelect('q.binding.fab', q.binding.fab)}</label>
        <label>Strip width <select data-bind="set.bindW">${[2, 2.25, 2.5, 2.75, 3].map((v) => `<option value="${v}"${s.bindW === v ? ' selected' : ''}>${fmt(v)}</option>`).join('')}</select></label>
        <h4>Backing and batting</h4>
        <label>Backing fabric ${fabSelect('q.backing.fab', q.backing.fab)}</label>
        <label>Backing fabric width <select data-bind="set.backWidth">${[42, 44, 60, 90, 108].map((v) => `<option value="${v}"${s.backWidth === v ? ' selected' : ''}>${v}″${v >= 90 ? ' wide back' : ''}</option>`).join('')}</select></label>
        <label>Extra past the quilt on each side <select data-bind="set.overhang">${[2, 3, 4, 5, 6].map((v) => `<option value="${v}"${s.overhang === v ? ' selected' : ''}>${v}″</option>`).join('')}</select></label>
        <h4>Cutting</h4>
        <label>Seam allowance <select data-bind="set.sa">${[0.25, 0.375, 0.5].map((v) => `<option value="${v}"${s.sa === v ? ' selected' : ''}>${fmt(v)}</option>`).join('')}</select></label>
        <label>Usable fabric width <input type="number" inputmode="decimal" step="0.5" min="20" max="120" data-bind="set.wof" value="${s.wof}"></label>
        <label>Extra cushion (%) <input type="number" inputmode="numeric" step="1" min="0" max="50" data-bind="set.waste" value="${s.waste}"></label>
      </div>`;
    } else if (sh.kind === 'quilts') {
      h = head('Your quilts') + `<div class="qlist">${S.quilts.map((x) => `<div class="qrow${x.id === S.cur ? ' on' : ''}"><button class="qthumb" data-act="openQuilt" data-id="${x.id}">${quiltSVG(x, { px: 'ql' + x.id })}</button>
        <div class="qmeta"><b>${esc(x.name)}</b><small>${fmt(QM.quiltDims(x).W)} × ${fmt(QM.quiltDims(x).H)}</small>
        <div class="btnrow tight"><button data-act="openQuilt" data-id="${x.id}">Open</button><button data-act="renameQuilt" data-id="${x.id}">Rename</button><button data-act="dupQuilt" data-id="${x.id}">Copy</button>${S.quilts.length > 1 ? `<button class="danger" data-act="delQuilt" data-id="${x.id}">Delete</button>` : ''}</div></div></div>`).join('')}</div>
        <h4>Start a new quilt</h4>
        <div class="form">
          <label>Name <input data-bind="nq.name" value="${esc(sh.nq.name)}"></label>
          <label>Block <select data-bind="nq.block">${QM.LIBRARY.concat(S.blocks).map((b) => `<option value="${b.id}"${b.id === sh.nq.block ? ' selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
          <label>Finished block size (inches) <input type="number" inputmode="decimal" step="0.25" min="1" max="36" data-bind="nq.size" value="${sh.nq.size}"></label>
          <label>Bed size <select data-bind="nq.preset">${QM.SIZE_PRESETS.map((p) => `<option value="${p.id}"${p.id === sh.nq.preset ? ' selected' : ''}>${p.name} (about ${p.w}″ × ${p.h}″)</option>`).join('')}</select></label>
          <button class="primary wide" data-act="newQuilt">Create quilt</button>
        </div>
        <h4>Backup</h4>
        <p class="hint">Save everything (quilts, blocks, fabrics and photos) to a file, or load one back.</p>
        <div class="btnrow"><button data-act="exportAll">Save a backup</button><button data-act="importAll">Load a backup</button></div>`;
    } else if (sh.kind === 'fabric') {
      const f = fab(sh.id); if (!f) { closeSheet(); return; }
      h = head('Fabric') + `<div class="fabedit">${swatch(f.id, 'huge')}</div><div class="form">
        <label>Name <input data-bind="f.name" value="${esc(f.name)}"></label>
        <label>Color${photos[f.id] ? ' (picked from the photo, used for the value check)' : ''} <input type="color" data-bind="f.color" value="${f.color}"></label>
        ${photos[f.id] ? `<label>The photo square shows about this many inches of fabric <input type="number" inputmode="decimal" step="0.5" min="1" max="60" data-bind="f.scale" value="${f.scale || 6}"></label>` : ''}
        <label>Yards I have (leave empty if unknown) <input type="number" inputmode="decimal" step="0.125" min="0" data-bind="f.have" value="${typeof f.have === 'number' ? f.have : ''}"></label>
        <div class="btnrow">${photos[f.id] ? `<button class="primary" data-act="recrop" data-id="${f.id}">Zoom and crop</button>` : ''}<button data-act="fabPhoto" data-id="${f.id}">${photos[f.id] ? 'New photo' : 'Add a photo'}</button>${photos[f.id] ? `<button data-act="fabNoPhoto" data-id="${f.id}">Remove photo</button>` : ''}<button class="danger" data-act="delFab" data-id="${f.id}">Delete fabric</button></div>
      </div>`;
    } else if (sh.kind === 'block') {
      const b = block(sh.id); if (!b) { closeSheet(); return; }
      const inQ = q.blocks.includes(b.id);
      const used = QM.allCells(q).some((c) => c.b === b.id);
      h = head(esc(b.name)) + `<div class="bigblock">${blockSVG(b, q, { cls: 'bbig' })}</div>
        <p class="hint">${b.n} × ${b.n} grid · ${b.patches.length} shapes${b.builtIn ? ' · from the library' : ''}</p>
        <div class="btnrow">
          ${inQ ? '' : `<button class="primary" data-act="addToQuilt" data-id="${b.id}">Add to this quilt</button>`}
          <button data-act="useBlock" data-id="${b.id}">Place it</button>
          <button data-act="fillWith" data-id="${b.id}">Fill the quilt with it</button>
          <button data-act="editBlock" data-id="${b.id}">${b.builtIn ? 'Edit a copy' : 'Edit'}</button>
          ${inQ && !used && q.blocks.length > 1 ? `<button data-act="removeFromQuilt" data-id="${b.id}">Remove from this quilt</button>` : ''}
          ${b.builtIn ? '' : `<button class="danger" data-act="delBlock" data-id="${b.id}">Delete</button>`}
        </div>
        ${inQ ? `<h4>Fabrics in this block</h4><div class="rolelist">${QM.blockRoles(b).map((r) => `<label>${swatch(QM.roleFabric(q, b.id, r))}<span>Part ${r}</span>${fabSelect('role.' + b.id + '.' + r, QM.roleFabric(q, b.id, r))}</label>`).join('')}</div>` : ''}`;
    } else if (sh.kind === 'pickBlock') {
      h = head(sh.title) + `<div class="tilegrid">${q.blocks.concat(QM.LIBRARY.map((b) => b.id).filter((id) => !q.blocks.includes(id))).concat(S.blocks.map((b) => b.id).filter((id) => !q.blocks.includes(id))).map((id) => { const b = block(id); return b ? `<button class="tile${(sh.chosen || []).includes(id) ? ' on' : ''}" data-act="pickBlockFor" data-id="${id}">${blockSVG(b, q)}<span>${esc(b.name)}</span></button>` : ''; }).join('')}</div>
        ${sh.need === 2 ? `<p class="hint">${(sh.chosen || []).length ? 'Now pick the second block.' : 'Pick the first block.'}</p>` : ''}`;
    } else if (sh.kind === 'turn') {
      h = head('Turn pattern') + `<div class="btnrow col">
        <button data-act="turnApply" data-v="none">All blocks upright</button>
        <button data-act="turnApply" data-v="alternate">Every other block turned a quarter</button>
        <button data-act="turnApply" data-v="quarters">Groups of four turning around a center</button>
        <button data-act="turnApply" data-v="rows">Each row turned one more quarter</button></div>`;
    } else if (sh.kind === 'recolor') {
      const present = new Set();
      for (const [r, c] of ui.sel) { const cell = QM.cellAt(q, r, c); Object.values(QM.cellRoleMap(q, cell, S.blocks)).forEach((v) => v != null && present.add(v)); if (cell.paint) Object.values(cell.paint).forEach((v) => present.add(v)); }
      if (!sh.from || !present.has(sh.from)) sh.from = Array.from(present)[0];
      h = head('Recolor selected blocks') + `<h4>Replace</h4><div class="strip">${Array.from(present).map((id) => `<button class="ftile${id === sh.from ? ' on' : ''}" data-act="rcFrom" data-id="${id}">${swatch(id)}<span>${esc(fabName(id))}</span></button>`).join('')}</div>
        <h4>With</h4><div class="strip">${S.fabrics.map((f) => `<button class="ftile${f.id === sh.to ? ' on' : ''}" data-act="rcTo" data-id="${f.id}">${swatch(f.id)}<span>${esc(f.name)}</span></button>`).join('')}</div>
        <button class="primary wide" data-act="rcApply"${sh.from && sh.to ? '' : ' disabled'}>Recolor ${ui.sel.length} block${ui.sel.length > 1 ? 's' : ''}</button>`;
    } else if (sh.kind === 'scrappy') {
      const blocksHere = Array.from(new Set(QM.allCells(q).filter((c, i) => !sh.selOnly || ui.sel.some(([r, cc]) => QM.cellAt(q, r, cc) === c)).map((c) => c.b))).map(block).filter(Boolean);
      if (!sh.block || !blocksHere.find((b) => b.id === sh.block)) sh.block = blocksHere[0] && blocksHere[0].id;
      const b = block(sh.block);
      const roles = b ? QM.blockRoles(b) : [];
      if (!sh.role || !roles.includes(sh.role)) sh.role = roles[0];
      h = head('Scrappy fill') + `<p class="hint">Each block gets a random fabric from your picks for one part, and neighbors avoid matching.</p>
        ${blocksHere.length > 1 ? `<h4>Block</h4><div class="strip">${blocksHere.map((x) => `<button class="tile small${x.id === sh.block ? ' on' : ''}" data-act="scBlock" data-id="${x.id}">${blockSVG(x, q)}<span>${esc(x.name)}</span></button>`).join('')}</div>` : ''}
        <h4>Part to scrap</h4><div class="strip">${roles.map((r) => `<button class="ftile${r === sh.role ? ' on' : ''}" data-act="scRole" data-v="${r}">${swatch(QM.roleFabric(q, sh.block, r))}<span>Part ${r}: ${esc(fabName(QM.roleFabric(q, sh.block, r)))}</span></button>`).join('')}</div>
        <h4>Fabrics to mix (${sh.fabs.length} picked)</h4><div class="strip wrap">${S.fabrics.map((f) => `<button class="ftile${sh.fabs.includes(f.id) ? ' on' : ''}" data-act="scFab" data-id="${f.id}">${swatch(f.id)}<span>${esc(f.name)}</span></button>`).join('')}</div>
        <button class="primary wide" data-act="scApply"${sh.fabs.length >= 2 && sh.role ? '' : ' disabled'}>${sh.selOnly ? `Mix into ${ui.sel.length} selected` : 'Mix across the quilt'}</button>`;
    } else if (sh.kind === 'value') {
      const vr = QM.valueReport(q, S.fabrics, S.blocks);
      h = head('Value report') + `<div class="pquilt">${quiltSVG(q, { px: 'vr', gray: true })}</div>
        <div class="vstrip">${vr.list.map((v) => `<div class="vchip"><span class="sw" style="background:hsl(0 0% ${v.L}%)"></span><small>${esc(v.name)}</small><em>${v.band} · ${Math.round(v.L)}</em></div>`).join('')}</div>
        ${vr.oneBand ? '<p class="warn">Every fabric sits in the same value range, so the design may blur together. Add a clear light or dark.</p>' : ''}
        ${vr.warnings.map((w) => `<p class="warn">${esc(w.a)} and ${esc(w.b)} are close in value in ${esc(w.block)}.</p>`).join('') || (vr.oneBand ? '' : '<p class="good">Good contrast: the fabrics in each block read as different values.</p>')}`;
    } else if (sh.kind === 'crop') {
      const P = stageSize();
      h = head('Zoom and crop') + `<p class="hint">Pinch to zoom and drag to move. The square becomes one repeat of the fabric in your quilt.</p>
        <div class="cropstage" id="cropStage" style="width:${P}px;height:${P}px"><img id="cropImg" src="${sh.src}" alt="" draggable="false"></div>
        <div class="btnrow cropbtns"><button data-act="cropZoom" data-v="-1" aria-label="Zoom out">−</button><span id="cropZoomLbl" class="zlbl"></span><button data-act="cropZoom" data-v="1" aria-label="Zoom in">+</button><button data-act="cropWhole">Whole photo</button></div>
        <div class="form"><label>The square shows about this many inches of fabric <input type="number" inputmode="decimal" step="0.5" min="1" max="60" data-bind="crop.inches" value="${sh.inches}"></label></div>
        <p class="hint">Lay a ruler on the fabric when you take the photo, then zoom until the square covers a measured span.</p>
        <div class="croppreview">${cropPreviewSVG(sh)}<small>A 12″ patch of this fabric at that scale</small></div>
        <div class="btnrow"><button data-act="closeSheet">Cancel</button><button class="primary" data-act="cropOk">Use this</button></div>`;
    } else if (sh.kind === 'prompt') {
      h = head(esc(sh.title)) + `<div class="form"><label>${esc(sh.label)} <input id="promptInput" value="${esc(sh.value || '')}"></label><button class="primary wide" data-act="promptOk">Save</button></div>`;
    } else if (sh.kind === 'confirm') {
      h = head(esc(sh.title)) + `<p>${esc(sh.text)}</p><div class="btnrow"><button data-act="closeSheet">Cancel</button><button class="danger" data-act="confirmOk">${esc(sh.ok || 'Delete')}</button></div>`;
    }
    const scroll = el.scrollTop;
    el.innerHTML = h;
    el.scrollTop = scroll;
    el.hidden = false; $('#sheetBack').hidden = false;
    if (sh.kind === 'crop') cropShow();
  }

  // ---------- quilt taps ----------
  function quiltTap(t) {
    const q = Q();
    const r = t.dataset.r != null ? +t.dataset.r : null, c = t.dataset.c != null ? +t.dataset.c : null;
    const part = t.dataset.part;
    if (ui.mode === 'paint') {
      const f = ui.paintFab; if (!f) return;
      if (part === 'border') return commit(() => { q.borders[+t.dataset.i].fab = f; });
      if (part === 'sash') return commit(() => { q.sash.fab = f; });
      if (part === 'corner') return commit(() => { q.sash.corner = f; });
      if (part === 'setting') return commit(() => { q.setting.fab = f; });
      if (part === 'cornerTri') return commit(() => { q.setting.corner = f; });
      if (r == null || t.dataset.p == null) return;
      const cell = QM.cellAt(q, r, c), blk = block(cell.b); if (!blk) return;
      const pi = +t.dataset.p, ki = +t.dataset.k, role = blk.patches[pi].roles[ki];
      commit(() => {
        if (ui.scope === 'all') { q.blockColors[blk.id] = Object.assign({}, q.blockColors[blk.id], { [role]: f }); }
        else if (ui.scope === 'cell') cell.roles = Object.assign({}, cell.roles || {}, { [role]: f });
        else cell.paint = Object.assign({}, cell.paint || {}, { [pi + '.' + ki]: f });
      });
      return;
    }
    if (r == null) return;
    if (ui.mode === 'place') {
      const id = ui.placeBlock; if (!id) return;
      commit(() => {
        const cell = QM.cellAt(q, r, c);
        if (cell.b === id) cell.rot = ((cell.rot || 0) + 1) % 4;
        else QM.setCell(q, r, c, { b: id, rot: 0, flip: false });
      });
      return;
    }
    const i = ui.sel.findIndex(([a, b]) => a === r && b === c);
    if (i >= 0) ui.sel.splice(i, 1); else ui.sel.push([r, c]);
    render();
  }

  // ---------- block editor ----------
  function startEditor(srcId) {
    const q = Q();
    const src = srcId ? block(srcId) : null;
    const b = src ? clone({ id: src.builtIn ? QM.uid('c') : src.id, name: src.builtIn ? src.name + ' (mine)' : src.name, n: src.n, patches: src.patches }) : { id: QM.uid('c'), name: 'My block', n: 4, patches: [] };
    const map = src ? Object.assign({}, q.blockColors[src.id] || {}) : {};
    ui.editor = { block: b, map, from: src && src.builtIn && q.blocks.includes(src.id) ? src.id : null, swap: true, isNew: !src || src.builtIn,
      tool: 'sq', size: 1, orient: { hst: 'tl', goose: 'u' }, fabA: (S.fabrics[0] || {}).id, fabB: (S.fabrics[1] || {}).id, start: null };
    ui.tab = 'blocks'; closeSheet(); render();
  }
  function roleFor(ed, fabId) {
    for (const [r, f] of Object.entries(ed.map)) if (f === fabId) return r;
    const used = new Set(Object.keys(ed.map));
    for (const p of ed.block.patches) for (const r of p.roles) used.add(r);
    const L = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (const ch of L) if (!used.has(ch)) { ed.map[ch] = fabId; return ch; }
    return 'Z';
  }
  function editorTap(t) {
    const ed = ui.editor, b = ed.block;
    if (ed.tool === 'paint') {
      if (t.dataset.ep == null) return;
      const p = b.patches[+t.dataset.ep]; p.roles[+t.dataset.ek] = roleFor(ed, ed.fabA); render(); return;
    }
    // where on the grid
    let x, y;
    if (t.dataset.ex != null) { x = +t.dataset.ex; y = +t.dataset.ey; }
    else if (t.dataset.ep != null) { const bx = QM.patchBox(b.patches[+t.dataset.ep]); x = bx.x; y = bx.y; if (ed.tool === 'erase') { b.patches.splice(+t.dataset.ep, 1); render(); return; } }
    else return;
    if (ed.tool === 'erase') { QM.removeAt(b, x + 0.5, y + 0.5); render(); return; }
    const A = roleFor(ed, ed.fabA), Bf = roleFor(ed, ed.fabB || ed.fabA), s = ed.size;
    let patch = null;
    if (ed.tool === 'sq') patch = QM.R(x, y, s, s, A);
    else if (ed.tool === 'rect') {
      if (!ed.start) { ed.start = [x, y]; render(); return; }
      const [x0, y0] = ed.start; ed.start = null;
      patch = QM.R(Math.min(x0, x), Math.min(y0, y), Math.abs(x - x0) + 1, Math.abs(y - y0) + 1, A);
    } else if (ed.tool === 'hst') patch = QM.Hc(x, y, s, ed.orient.hst, A, Bf);
    else if (ed.tool === 'qst') patch = QM.Q(x, y, s, A, Bf, A, Bf);
    else if (ed.tool === 'goose') {
      const o = ed.orient.goose;
      patch = (o === 'u' || o === 'd') ? QM.G(x, y, 2 * s, s, o, A, Bf) : QM.G(x, y, s, 2 * s, o, A, Bf);
    }
    if (patch && !QM.placePatch(b, patch)) toast('That shape runs off the edge of the block. Tap closer to the top left, or make it smaller.');
    render();
  }
  function saveEditor() {
    const ed = ui.editor, q = Q(), b = ed.block;
    if (!b.patches.length) { toast('Add at least one shape first.'); return; }
    commit(() => {
      const used = new Set(b.patches.flatMap((p) => p.roles));
      const m = {}; for (const r of used) m[r] = ed.map[r] !== undefined ? ed.map[r] : null;
      const i = S.blocks.findIndex((x) => x.id === b.id);
      if (i >= 0) S.blocks[i] = b; else S.blocks.push(b);
      q.blockColors[b.id] = m;
      if (!q.blocks.includes(b.id)) q.blocks.push(b.id);
      if (ed.from && ed.swap) {
        for (const c of QM.allCells(q)) if (c.b === ed.from) { c.b = b.id; c.roles = null; c.paint = null; }
        if (!QM.allCells(q).some((c) => c.b === ed.from)) q.blocks = q.blocks.filter((x) => x !== ed.from);
      }
      ui.placeBlock = b.id;
      ui.editor = null;
    });
    toast('Block saved.');
  }

  // ---------- photos ----------
  function processImage(dataURL, maxSide) {
    return new Promise((res) => {
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        const k = Math.min(1, (maxSide || 480) / Math.max(w, h));
        const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(w * k)); cv.height = Math.max(1, Math.round(h * k));
        const ctx = cv.getContext && cv.getContext('2d');
        if (!ctx) { res({ url: dataURL, color: null, aspect: w / h || 1, w, h }); return; }
        ctx.drawImage(img, 0, 0, cv.width, cv.height);
        const url = cv.toDataURL('image/jpeg', 0.78);
        const sm = document.createElement('canvas'); sm.width = sm.height = 16;
        const c2 = sm.getContext('2d'); c2.drawImage(img, 0, 0, 16, 16);
        const px = c2.getImageData(0, 0, 16, 16).data;
        let r = 0, g = 0, b = 0; const n = px.length / 4;
        for (let i = 0; i < px.length; i += 4) { r += px[i] * px[i]; g += px[i + 1] * px[i + 1]; b += px[i + 2] * px[i + 2]; }
        const hx = (v) => Math.round(Math.sqrt(v / n)).toString(16).padStart(2, '0');
        res({ url, color: '#' + hx(r) + hx(g) + hx(b), aspect: w / h || 1, w: cv.width, h: cv.height });
      };
      img.onerror = () => res(null);
      img.src = dataURL;
    });
  }
  let photoTarget = null;
  function pickPhoto(target) { photoTarget = target; const inp = $('#photoInput'); inp.value = ''; inp.click(); }
  async function onPhoto(file) {
    if (!file) return;
    const dataURL = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(null); fr.readAsDataURL(file); });
    if (!dataURL) { toast('Couldn’t read that photo.'); return; }
    const img = await App.processImage(dataURL, 1000);
    if (!img) { toast('Couldn’t open that photo.'); return; }
    const f = photoTarget ? fab(photoTarget) : null;
    openCrop(photoTarget, img.url, img.w, img.h, null, f ? f.scale || 6 : 6);
  }

  // ---------- zoom and crop ----------
  // crop = {x, y, s}: a square in the photo's own pixels that becomes one repeat of the fabric
  function cropClamp(c, w, h) {
    const max = Math.min(w, h), min = Math.max(8, max / 25);
    const s = Math.max(min, Math.min(max, c.s));
    return { s, x: Math.max(0, Math.min(w - s, c.x)), y: Math.max(0, Math.min(h - s, c.y)) };
  }
  function stageSize() { return Math.max(200, Math.min(320, (window.innerWidth || 360) - 48)); }
  function openCrop(id, src, w, h, crop, inches) {
    const m = Math.min(w, h);
    crop = cropClamp(crop || { x: (w - m) / 2, y: (h - m) / 2, s: m }, w, h);
    openSheet('crop', { id, src, w, h, crop, inches: inches || 6 });
  }
  function cropPreviewSVG(sh) {
    const P = 132, t = P * sh.inches / 12, c = sh.crop;
    return `<svg id="cropPrev" width="${P}" height="${P}" viewBox="0 0 ${P} ${P}" xmlns="http://www.w3.org/2000/svg"><defs><pattern id="cropPat" patternUnits="userSpaceOnUse" width="${t}" height="${t}"><svg id="cropPatSvg" width="${t}" height="${t}" viewBox="${c.x} ${c.y} ${c.s} ${c.s}" preserveAspectRatio="none"><image href="${sh.src}" width="${sh.w}" height="${sh.h}"/></svg></pattern></defs><rect width="${P}" height="${P}" fill="url(#cropPat)"/></svg>`;
  }
  // move the picture without redrawing the sheet, so a gesture stays smooth
  function cropShow() {
    const sh = ui.sheet; if (!sh || sh.kind !== 'crop') return;
    const img = $('#cropImg'); if (!img) return;
    const k = stageSize() / sh.crop.s;
    img.style.width = sh.w * k + 'px'; img.style.height = sh.h * k + 'px';
    img.style.transform = `translate(${-sh.crop.x * k}px, ${-sh.crop.y * k}px)`;
    const ps = $('#cropPatSvg');
    if (ps) ps.setAttribute('viewBox', `${sh.crop.x} ${sh.crop.y} ${sh.crop.s} ${sh.crop.s}`);
    const z = $('#cropZoomLbl'); if (z) z.textContent = Math.round(Math.min(sh.w, sh.h) / sh.crop.s * 100) / 100 + '×';
  }
  function cropZoomAbout(factor, fx, fy) {
    // fx, fy: point on the stage (0..1) that stays put
    const sh = ui.sheet, c = sh.crop;
    const px = c.x + fx * c.s, py = c.y + fy * c.s, s = c.s / factor;
    sh.crop = cropClamp({ s, x: px - fx * s, y: py - fy * s }, sh.w, sh.h);
    cropShow();
  }
  const pointers = new Map();
  function stageXY(e) {
    const st = $('#cropStage'), r = st.getBoundingClientRect(), S2 = stageSize();
    return { x: (e.clientX - r.left) / S2, y: (e.clientY - r.top) / S2 };
  }
  function cropDown(e) {
    if (!ui.sheet || ui.sheet.kind !== 'crop' || !e.target.closest || !e.target.closest('#cropStage')) return;
    e.preventDefault();
    pointers.set(e.pointerId, stageXY(e));
  }
  function cropMove(e) {
    if (!pointers.has(e.pointerId) || !ui.sheet || ui.sheet.kind !== 'crop') return;
    e.preventDefault();
    const sh = ui.sheet, now = stageXY(e);
    if (pointers.size === 1) {
      const was = pointers.get(e.pointerId);
      sh.crop = cropClamp({ s: sh.crop.s, x: sh.crop.x - (now.x - was.x) * sh.crop.s, y: sh.crop.y - (now.y - was.y) * sh.crop.s }, sh.w, sh.h);
    } else {
      const pts = [...pointers.entries()].slice(0, 2);
      const before = pts.map(([, p]) => p), after = pts.map(([id, p]) => (id === e.pointerId ? now : p));
      const mid = (a) => ({ x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 });
      const dist = (a) => Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1e-6;
      const m0 = mid(before), m1 = mid(after), c = sh.crop;
      // the photo point under the fingers' midpoint stays under it
      const px = c.x + m0.x * c.s, py = c.y + m0.y * c.s, s = c.s * dist(before) / dist(after);
      sh.crop = cropClamp({ s, x: px - m1.x * s, y: py - m1.y * s }, sh.w, sh.h);
    }
    pointers.set(e.pointerId, now);
    cropShow();
  }
  function cropUp(e) { pointers.delete(e.pointerId); }
  function cropWheel(e) {
    if (!ui.sheet || ui.sheet.kind !== 'crop' || !e.target.closest || !e.target.closest('#cropStage')) return;
    e.preventDefault();
    const p = stageXY(e); cropZoomAbout(e.deltaY < 0 ? 1.1 : 1 / 1.1, p.x, p.y);
  }
  // cut the chosen square out of the photo as the fabric's swatch
  function cropImage(src, crop) {
    return new Promise((res) => {
      const img = new Image();
      img.onload = () => {
        const N = 480, cv = document.createElement('canvas'); cv.width = cv.height = N;
        const ctx = cv.getContext && cv.getContext('2d'); if (!ctx) { res(null); return; }
        ctx.drawImage(img, crop.x, crop.y, crop.s, crop.s, 0, 0, N, N);
        const url = cv.toDataURL('image/jpeg', 0.8);
        const sm = document.createElement('canvas'); sm.width = sm.height = 16;
        const c2 = sm.getContext('2d'); c2.drawImage(img, crop.x, crop.y, crop.s, crop.s, 0, 0, 16, 16);
        const px = c2.getImageData(0, 0, 16, 16).data;
        let r = 0, g = 0, b = 0; const n = px.length / 4;
        for (let i = 0; i < px.length; i += 4) { r += px[i] * px[i]; g += px[i + 1] * px[i + 1]; b += px[i + 2] * px[i + 2]; }
        const hx = (v) => Math.round(Math.sqrt(v / n)).toString(16).padStart(2, '0');
        res({ url, color: '#' + hx(r) + hx(g) + hx(b) });
      };
      img.onerror = () => res(null);
      img.src = src;
    });
  }
  function imgSize(src) {
    return new Promise((res) => {
      const img = new Image();
      img.onload = () => res({ w: img.naturalWidth || img.width, h: img.naturalHeight || img.height });
      img.onerror = () => res(null);
      img.src = src;
    });
  }
  async function cropOk() {
    const sh = ui.sheet; if (!sh || sh.kind !== 'crop' || sh.busy) return;
    sh.busy = true;
    const r = await App.cropImage(sh.src, sh.crop);
    sh.busy = false;
    if (!r) { toast('Couldn’t crop that photo.'); return; }
    let id = sh.id && fab(sh.id) ? sh.id : null;
    let keptFull = true;
    commit(() => {
      let f;
      if (!id) {
        f = { id: QM.uid('f'), name: 'Fabric ' + (S.fabrics.length + 1), color: '#999999', scale: 6, have: null };
        S.fabrics.push(f); id = f.id;
      } else f = fab(id);
      if (r.color) f.color = r.color;
      f.aspect = 1; f.scale = sh.inches; f.crop = { x: sh.crop.x, y: sh.crop.y, s: sh.crop.s }; f.src = { w: sh.w, h: sh.h };
      photos[id] = r.url;
      if (!savePhotos()) { delete photos[id]; return; }
      origs[id] = sh.src;
      if (!saveOrigs()) { delete origs[id]; saveOrigs(); keptFull = false; }
    });
    if (!photos[id]) return;
    if (!keptFull) toast('Storage is nearly full, so only the cropped square was kept.');
    openSheet('fabric', { id });
  }
  async function recrop(id) {
    const f = fab(id); if (!f || !photos[id]) return;
    if (origs[id] && f.src) { openCrop(id, origs[id], f.src.w, f.src.h, f.crop, f.scale); return; }
    const d = await App.imgSize(photos[id]);
    if (!d || !d.w) { toast('Couldn’t open that photo.'); return; }
    openCrop(id, photos[id], d.w, d.h, null, f.scale);
  }

  // ---------- backup ----------
  function exportAll() {
    const data = JSON.stringify({ app: 'selvage', version: 2, state: S, photos, origs });
    const name = 'selvage-backup-' + new Date().toISOString().slice(0, 10) + '.json';
    const blob = new Blob([data], { type: 'application/json' });
    const file = typeof File === 'function' ? new File([blob], name, { type: 'application/json' }) : null;
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file], title: name }).catch(() => {}); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  }
  function importAll(text) {
    let o; try { o = JSON.parse(text); } catch (e) { o = null; }
    if (!o || o.app !== 'selvage' || !o.state || !Array.isArray(o.state.quilts)) { toast('That file isn’t a Selvage backup.'); return; }
    commit(() => { S = o.state; photos = o.photos || {}; origs = o.origs || {}; savePhotos(); if (!saveOrigs()) { origs = {}; saveOrigs(); } save(true); load(); });
    ui.sel = []; render(); toast('Backup loaded.');
  }

  // ---------- binding inputs ----------
  function num(v, lo, hi, dflt) { const n = parseFloat(v); if (!isFinite(n)) return dflt; return Math.max(lo, Math.min(hi, n)); }
  function onBind(el) {
    const key = el.dataset.bind, q = Q();
    const v = el.type === 'checkbox' ? el.checked : el.value;
    if (key === 'gray') { ui.gray = v; render(); return; }
    if (key === 'edName') { ui.editor.block.name = v || 'My block'; return; }
    if (key === 'edSwap') { ui.editor.swap = v; return; }
    if (key.startsWith('nq.')) { const k = key.slice(3); ui.sheet.nq[k] = k === 'size' ? num(v, 1, 36, 9) : v; return; }
    if (key === 'layout') {
      commit(() => {
        const was = QM.isOnPoint(q);
        QM.setLayout(q, v);
        if (QM.isOnPoint(q) && !was && q.setting.fab == null) {
          // start the triangles in the lightest fabric the quilt already uses
          const ids = Array.from(QM.fabricsInQuilt(q, S.blocks)).filter((id) => fab(id));
          const pickF = (ids.length ? ids.map(fab) : S.fabrics).slice().sort((a, b) => QM.fabricL(b) - QM.fabricL(a))[0];
          q.setting.fab = pickF ? pickF.id : null;
        }
        ui.sel = [];
      });
      toast(QM.isOnPoint(q) ? 'On point: ' + QM.blockCount(q) + ' blocks with setting triangles.' : 'Back to straight rows.');
      return;
    }
    if (key === 'preset') {
      const p = QM.SIZE_PRESETS.find((x) => x.id === v); if (!p) return;
      commit(() => { const f = QM.fitToSize(q, p.w, p.h); QM.resizeQuilt(q, f.rows, f.cols); });
      toast(QM.isOnPoint(q) ? 'Set to ' + q.cols + ' across and ' + q.rows + ' down, on point.' : 'Set to ' + q.rows + ' rows of ' + q.cols + '.');
      return;
    }
    if (key.startsWith('role.')) { const [, bid, role] = key.split('.'); commit(() => { q.blockColors[bid] = Object.assign({}, q.blockColors[bid], { [role]: v || null }); }); return; }
    if (key === 'crop.inches') {
      const sh = ui.sheet; sh.inches = num(v, 1, 60, 6);
      const pv = $('#cropPrev'); if (pv) pv.outerHTML = cropPreviewSVG(sh);
      return;
    }
    if (key.startsWith('f.')) {
      const f = fab(ui.sheet.id), k = key.slice(2);
      commit(() => {
        if (k === 'name') f.name = v || 'Fabric';
        else if (k === 'color') f.color = v;
        else if (k === 'scale') f.scale = num(v, 1, 60, 6);
        else if (k === 'have') f.have = v === '' ? null : num(v, 0, 999, null);
      });
      return;
    }
    if (key.startsWith('set.')) {
      const k = key.slice(4);
      commit(() => {
        const lim = { triExtra: [0, 2, 0.5], sa: [0.125, 1, 0.25], wof: [20, 120, 42], waste: [0, 50, 10], bindW: [1.5, 4, 2.5], backWidth: [20, 120, 42], overhang: [0, 12, 4] }[k];
        q.settings[k] = num(v, lim[0], lim[1], lim[2]);
      });
      return;
    }
    if (key.startsWith('q.')) {
      const path = key.slice(2).split('.');
      commit(() => {
        let o = q; for (let i = 0; i < path.length - 1; i++) o = o[path[i]];
        const last = path[path.length - 1];
        if (last === 'fab' || last === 'corner') o[last] = v || null;
        else if (last === 'outer') o[last] = !!v;
        else if (key === 'q.blockSize') o[last] = num(v, 1, 36, q.blockSize);
        else o[last] = num(v, 0, 24, 0);
      });
    }
  }

  // ---------- actions ----------
  const A = {
    tab(el) { ui.tab = el.dataset.tab; render(); $('#view').scrollTop = 0; },
    mode(el) { ui.mode = el.dataset.v; render(); },
    scope(el) { ui.scope = el.dataset.v; render(); },
    pickBlock(el) { ui.placeBlock = el.dataset.id; render(); },
    pickFab(el) { ui.paintFab = el.dataset.id; render(); },
    zoom(el) { ui.zoom = Math.max(1, Math.min(4, ui.zoom + +el.dataset.v)); render(); },
    undo() { if (!undoStack.length) return; redoStack.push(snapshot()); restore(undoStack.pop()); },
    redo() { if (!redoStack.length) return; undoStack.push(snapshot()); restore(redoStack.pop()); },
    selAll() { const q = Q(); ui.sel = QM.cellKeys(q); render(); },
    selNone() { ui.sel = []; render(); },
    rotSel() { const q = Q(); commit(() => { for (const [r, c] of ui.sel) { const x = QM.cellAt(q, r, c); x.rot = ((x.rot || 0) + 1) % 4; } }); },
    flipSel() { const q = Q(); commit(() => { for (const [r, c] of ui.sel) { const x = QM.cellAt(q, r, c); x.flip = !x.flip; } }); },
    clearSel() { const q = Q(); commit(() => { for (const [r, c] of ui.sel) { const x = QM.cellAt(q, r, c); x.roles = null; x.paint = null; } }); },
    setSel() { openSheet('pickBlock', { title: 'Change selected to', need: 1, then: 'setSel' }); },
    recolor() { openSheet('recolor', { from: null, to: null }); },
    rcFrom(el) { ui.sheet.from = el.dataset.id; renderSheet(); },
    rcTo(el) { ui.sheet.to = el.dataset.id; renderSheet(); },
    rcApply() { const q = Q(), sh = ui.sheet; commit(() => { for (const [r, c] of ui.sel) QM.recolorCell(q, QM.cellAt(q, r, c), sh.from, sh.to, S.blocks); }); closeSheet(); },
    scrappy(el) {
      const q = Q(), selOnly = !!el.dataset.sel;
      const used = Array.from(QM.fabricsInQuilt(q, S.blocks));
      openSheet('scrappy', { selOnly, block: null, role: null, fabs: used.length >= 2 ? used.slice(0, 4) : S.fabrics.slice(0, 3).map((f) => f.id) });
    },
    scBlock(el) { ui.sheet.block = el.dataset.id; ui.sheet.role = null; renderSheet(); },
    scRole(el) { ui.sheet.role = el.dataset.v; renderSheet(); },
    scFab(el) { const a = ui.sheet.fabs, i = a.indexOf(el.dataset.id); if (i >= 0) a.splice(i, 1); else a.push(el.dataset.id); renderSheet(); },
    scApply() {
      const q = Q(), sh = ui.sheet;
      let n = 0;
      commit(() => {
        const cells = sh.selOnly ? ui.sel.filter(([r, c]) => QM.cellAt(q, r, c).b === sh.block) : [];
        if (!sh.selOnly) for (const [r, c] of QM.cellKeys(q)) if (QM.cellAt(q, r, c).b === sh.block) cells.push([r, c]);
        n = QM.scrappyFill(q, sh.role, sh.fabs, cells, App.random, S.blocks);
      });
      toast(n + ' blocks mixed. Tap again for a new shuffle.');
    },
    fillAll() { openSheet('pickBlock', { title: 'Fill the quilt with', need: 1, then: 'fill' }); },
    checker() { openSheet('pickBlock', { title: 'Alternate two blocks', need: 2, then: 'checker', chosen: [] }); },
    pickBlockFor(el) {
      const sh = ui.sheet, q = Q(), id = el.dataset.id;
      const b = block(id);
      if (sh.then === 'fill') { commit(() => { QM.ensureBlockColors(q, b, S.fabrics); QM.fillAll(q, id); ui.placeBlock = id; }); closeSheet(); return; }
      if (sh.then === 'setSel') { commit(() => { QM.ensureBlockColors(q, b, S.fabrics); for (const [r, c] of ui.sel) QM.setCell(q, r, c, { b: id, rot: 0, flip: false }); }); closeSheet(); return; }
      sh.chosen.push(id);
      if (sh.chosen.length < 2) { renderSheet(); return; }
      commit(() => { for (const x of sh.chosen) QM.ensureBlockColors(q, block(x), S.fabrics); QM.checkerboard(q, sh.chosen[0], sh.chosen[1]); });
      closeSheet();
    },
    turnPat() { openSheet('turn'); },
    turnApply(el) { const q = Q(); commit(() => QM.rotatePattern(q, el.dataset.v)); closeSheet(); },
    valueReport() { openSheet('value'); },
    sizeSheet() { openSheet('size'); },
    rc(el) { const q = Q(); const k = el.dataset.k, v = +el.dataset.v; commit(() => QM.resizeQuilt(q, q.rows + (k === 'rows' ? v : 0), q.cols + (k === 'cols' ? v : 0))); },
    addBorder() { const q = Q(); commit(() => q.borders.push({ w: 3, fab: (S.fabrics[0] || {}).id || null })); },
    delBorder(el) { const q = Q(); commit(() => q.borders.splice(+el.dataset.i, 1)); },
    closeSheet() { closeSheet(); },
    quilts() { openSheet('quilts', { nq: { name: 'New quilt', block: 'lib:nine', size: 9, preset: 'lap' } }); },
    openQuilt(el) { S.cur = el.dataset.id; ui.sel = []; ui.editor = null; save(); closeSheet(); render(); },
    renameQuilt(el) { const x = S.quilts.find((q) => q.id === el.dataset.id); openSheet('prompt', { title: 'Rename quilt', label: 'Name', value: x.name, ok: (v) => commit(() => { x.name = v || x.name; }) }); },
    dupQuilt(el) { const x = S.quilts.find((q) => q.id === el.dataset.id); commit(() => { const c = clone(x); c.id = QM.uid('q'); c.name = x.name + ' copy'; c.checks = {}; S.quilts.push(c); S.cur = c.id; }); closeSheet(); toast('Copy made and opened.'); },
    delQuilt(el) { const x = S.quilts.find((q) => q.id === el.dataset.id); openSheet('confirm', { title: 'Delete ' + x.name + '?', text: 'This removes the quilt design. Your fabrics and blocks stay.', ok: 'Delete quilt', yes: () => commit(() => { S.quilts = S.quilts.filter((q) => q.id !== x.id); if (S.cur === x.id) S.cur = S.quilts[0].id; }) }); },
    newQuilt() {
      const nq = ui.sheet.nq, p = QM.SIZE_PRESETS.find((x) => x.id === nq.preset) || QM.SIZE_PRESETS[3];
      commit(() => {
        const q = QM.makeQuilt({ name: nq.name || 'New quilt', blockId: nq.block, blockSize: nq.size });
        const f = QM.fitToSize(q, p.w, p.h); QM.resizeQuilt(q, f.rows, f.cols, nq.block);
        for (const c of QM.allCells(q)) c.b = nq.block;
        QM.ensureBlockColors(q, block(nq.block), S.fabrics);
        q.binding.fab = (S.fabrics[0] || {}).id || null; q.backing.fab = (S.fabrics[1] || S.fabrics[0] || {}).id || null;
        S.quilts.push(q); S.cur = q.id; ui.tab = 'design'; ui.mode = 'place';
      });
      closeSheet();
    },
    promptOk() { const v = $('#promptInput').value.trim(); const fn = ui.sheet.ok; closeSheet(); fn(v); },
    confirmOk() { const fn = ui.sheet.yes; closeSheet(); fn(); },
    exportAll() { exportAll(); },
    importAll() { const inp = $('#importInput'); inp.value = ''; inp.click(); },
    // blocks
    blockInfo(el) { openSheet('block', { id: el.dataset.id }); },
    addToQuilt(el) { const q = Q(), b = block(el.dataset.id); commit(() => QM.ensureBlockColors(q, b, S.fabrics)); toast(b.name + ' added. Find it under Place on the Design tab.'); },
    useBlock(el) { const q = Q(), b = block(el.dataset.id); commit(() => QM.ensureBlockColors(q, b, S.fabrics)); ui.placeBlock = b.id; ui.mode = 'place'; ui.tab = 'design'; closeSheet(); render(); },
    fillWith(el) { const q = Q(), b = block(el.dataset.id); commit(() => { QM.ensureBlockColors(q, b, S.fabrics); QM.fillAll(q, b.id); }); ui.placeBlock = b.id; ui.tab = 'design'; closeSheet(); render(); },
    removeFromQuilt(el) { const q = Q(); commit(() => { q.blocks = q.blocks.filter((x) => x !== el.dataset.id); }); closeSheet(); },
    editBlock(el) { startEditor(el.dataset.id); },
    newBlock() { startEditor(null); },
    delBlock(el) {
      const b = block(el.dataset.id);
      const users = S.quilts.filter((q) => QM.allCells(q).some((c) => c.b === b.id));
      openSheet('confirm', { title: 'Delete ' + b.name + '?', text: users.length ? `It’s used in ${users.map((q) => q.name).join(', ')}. Those squares will show as empty.` : 'This can’t be undone after you leave the app.', ok: 'Delete block',
        yes: () => commit(() => { S.blocks = S.blocks.filter((x) => x.id !== b.id); for (const q of S.quilts) { const keep = q.blocks.filter((x) => x !== b.id); if (keep.length) q.blocks = keep; } }) });
    },
    edCancel() { ui.editor = null; render(); },
    edSave() { saveEditor(); },
    edTool(el) { ui.editor.tool = el.dataset.v; ui.editor.start = null; render(); },
    edOrient(el) { ui.editor.orient[ui.editor.tool] = el.dataset.v; render(); },
    edFab(el) { ui.editor[el.dataset.slot === 'A' ? 'fabA' : 'fabB'] = el.dataset.id; render(); },
    edN(el) {
      const ed = ui.editor, n = Math.max(1, Math.min(12, ed.block.n + +el.dataset.v));
      ed.block.n = n; ed.block.patches = ed.block.patches.filter((p) => { const b = QM.patchBox(p); return b.x + b.w <= n && b.y + b.h <= n; });
      ed.size = Math.min(ed.size, n); render();
    },
    edS(el) { const ed = ui.editor; ed.size = Math.max(1, Math.min(ed.block.n, ed.size + +el.dataset.v)); render(); },
    // fabrics
    addPhoto() { pickPhoto(null); },
    addSolid() { let id; commit(() => { const f = { id: QM.uid('f'), name: 'Fabric ' + (S.fabrics.length + 1), color: '#7a8aa6', scale: 6, have: null }; S.fabrics.push(f); id = f.id; }); openSheet('fabric', { id }); },
    editFab(el) { openSheet('fabric', { id: el.dataset.id }); },
    fabPhoto(el) { pickPhoto(el.dataset.id); },
    fabNoPhoto(el) { commit(() => { const f = fab(el.dataset.id); delete photos[el.dataset.id]; savePhotos(); delete origs[el.dataset.id]; saveOrigs(); if (f) { delete f.crop; delete f.src; } }); },
    recrop(el) { recrop(el.dataset.id); },
    cropZoom(el) { cropZoomAbout(+el.dataset.v > 0 ? 1.25 : 0.8, 0.5, 0.5); },
    cropWhole() { const sh = ui.sheet, m = Math.min(sh.w, sh.h); sh.crop = cropClamp({ x: (sh.w - m) / 2, y: (sh.h - m) / 2, s: m }, sh.w, sh.h); cropShow(); },
    cropOk() { cropOk(); },
    delFab(el) {
      const f = fab(el.dataset.id);
      const users = S.quilts.filter((q) => QM.fabricsInQuilt(q, S.blocks).has(f.id));
      openSheet('confirm', { title: 'Delete ' + f.name + '?', text: users.length ? `It’s used in ${users.map((q) => q.name).join(', ')}. Those pieces will show as unassigned.` : 'It isn’t used in any quilt.', ok: 'Delete fabric',
        yes: () => commit(() => { S.fabrics = S.fabrics.filter((x) => x.id !== f.id); delete photos[f.id]; savePhotos(); delete origs[f.id]; saveOrigs(); }) });
    },
    // cut
    check(el) { const q = Q(), k = el.dataset.key, i = +el.dataset.i; q.checks[k] = (q.checks[k] || 0) === i + 1 ? i : i + 1; save(); render(); },
    checkStep(el) { const q = Q(), k = el.dataset.key; q.checks[k] = Math.max(0, Math.min(+el.dataset.max, (q.checks[k] || 0) + +el.dataset.v)); save(); render(); },
    resetChecks() { const q = Q(); openSheet('confirm', { title: 'Clear the ticks?', text: 'This unticks every strip in the cutting plan.', ok: 'Clear', yes: () => { q.checks = {}; save(); render(); } }); },
    print() { window.print(); },
  };

  // ---------- wiring ----------
  function wire() {
    document.addEventListener('click', (e) => {
      const t = e.target;
      if (t.closest && t.closest('#sheetBack')) { closeSheet(); return; }
      const actEl = t.closest && t.closest('[data-act]');
      if (actEl && !actEl.disabled) { e.preventDefault(); const fn = A[actEl.dataset.act]; if (fn) fn(actEl); return; }
      if (ui.tab === 'design' && t.closest && t.closest('.qwrap')) { const hit = t.closest('[data-r],[data-part]'); if (hit) quiltTap(hit); return; }
      if (ui.tab === 'blocks' && ui.editor && t.closest && t.closest('svg.editor')) { const hit = t.closest('[data-ex],[data-ep]'); if (hit) editorTap(hit); }
    });
    document.addEventListener('change', (e) => { const el = e.target; if (el.dataset && el.dataset.bind) onBind(el); });
    $('#photoInput').addEventListener('change', (e) => onPhoto(e.target.files && e.target.files[0]));
    $('#importInput').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0]; if (!f) return;
      const fr = new FileReader(); fr.onload = () => importAll(fr.result); fr.readAsText(f);
    });
    document.addEventListener('pointerdown', cropDown, { passive: false });
    document.addEventListener('pointermove', cropMove, { passive: false });
    document.addEventListener('pointerup', cropUp);
    document.addEventListener('pointercancel', cropUp);
    document.addEventListener('wheel', cropWheel, { passive: false });
    // no double-tap or pinch zoom of the page itself
    document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });
    document.addEventListener('gesturestart', (e) => e.preventDefault());
  }

  const App = { processImage, cropImage, imgSize, random: Math.random, get state() { return S; }, get ui() { return ui; }, get photos() { return photos; }, get origs() { return origs; }, A, render, onPhoto, importAll };
  window.__selvage = App;
  load(); wire(); render();
})();

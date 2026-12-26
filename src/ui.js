/* UI controller: live fast run, slow replay, thinking visualizations, manual mode. */
(function () {
  'use strict';
  var G = window.G2048;
  var AI = G.AI;
  var NEG = -1e9;
  var BASE_STEP_MS = 700;
  var DIRS = G.DIRS;
  var DIR_CLASS = ['up', 'right', 'down', 'left'];
  var PRESETS = {
    lightning: { label: '\u95ea\u7535', budgetMs: 1, maxDepth: 3 },
    balanced: { label: '\u5747\u8861', budgetMs: 4, maxDepth: 4 },
    deep: { label: '\u6df1\u5ea6', budgetMs: 12, maxDepth: 5 },
    learned: { label: '\u5b66\u4e60', budgetMs: 12, maxDepth: 5 }
  };

  function $(id) { return document.getElementById(id); }
  var els = {
    workerB64: $('worker-b64'),
    statScore: $('stat-score'), statMax: $('stat-max'), statMaxSub: $('stat-max-sub'),
    statMoves: $('stat-moves'), statSpeed: $('stat-speed'), statSpeedUnit: $('stat-speed-unit'),
    btnPrimary: $('btn-primary'), btnNew: $('btn-new'),
    board: $('board'), boardBg: $('board-bg'), tileLayer: $('tile-layer'), overlay: $('board-overlay'),
    liveStatus: $('live-status'), liveStatusText: $('live-status-text'), seedLabel: $('seed-label'),
    presetGroup: $('preset-group'), seedInput: $('seed-input'), btnManual: $('btn-manual'),
    thinkTitle: $('think-title'), badgeDepth: $('badge-depth'), badgeNodes: $('badge-nodes'),
    badgeTime: $('badge-time'), thinkSummary: $('think-summary'), thinkValue: $('think-value'),
    candidates: $('candidates'), evalBars: $('eval-bars'), spawnNote: $('spawn-note'),
    spawnHeat: $('spawn-heat'), tree: $('tree'), vizBlock: $('viz-block'),
    tabHeat: $('tab-heat'), tabTree: $('tab-tree'),
    timelineBar: $('timeline-bar'), btnReplayPlay: $('btn-replay-play'), btnStepPrev: $('btn-step-prev'),
    btnStepNext: $('btn-step-next'), timeline: $('timeline'), timelineMarkers: $('timeline-markers'),
    tlStep: $('tl-step'), btnHighlight: $('btn-highlight'), btnFull: $('btn-full'),
    speedGroup: $('speed-group'), toast: $('toast')
  };

  var phase = 'idle'; // idle | running | paused | replaying | manual
  var preset = 'lightning';
  var worker = null;
  var workerSrc = '';
  var fallbackTried = false;
  var workerBooted = false;
  var workerGen = 0;
  var bootTimer = 0;
  var backendMode = false;
  var learnedAvailable = false;
  var lastSnapshot = null;
  var replay = null;
  var manual = null;
  var toastTimer = 0;
  var layout = { W: 480, pad: 16, gap: 9, cell: 90 };

  // ---------- small utilities ----------
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function arrowOf(d) { return d >= 0 && d < 4 ? DIRS[d].arrow : '\u2014'; }
  function labelOf(d) { return d >= 0 && d < 4 ? DIRS[d].label : '\u2014'; }
  function intFmt(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function msFmt(ms) {
    if (!isFinite(ms)) return '\u2014';
    if (ms < 1) return '<1';
    if (ms < 10) return ms.toFixed(1);
    return String(Math.round(ms));
  }
  function fmtVal(v) {
    if (!isFinite(v)) return '\u2014';
    var a = Math.abs(v);
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e4) return (v / 1e3).toFixed(2) + 'k';
    if (a >= 1e3) return (v / 1e3).toFixed(2) + 'k';
    if (a >= 100) return v.toFixed(1);
    return v.toFixed(2);
  }
  function eDetailed(board) {
    return backendMode ? AI.evaluateNneonDetailed(board) : AI.evaluateDetailed(board);
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function showToast(text, ms) {
    els.toast.textContent = text;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.remove('show'); }, ms || 2200);
  }
  function setStatus(cls, text) {
    els.liveStatus.className = 'live-status ' + (cls || '');
    els.liveStatusText.textContent = text || '';
  }
  function setStats(score, maxExp, moves, speed, unit) {
    els.statScore.textContent = G.formatScore(score == null ? '0' : score);
    var ft = G.formatTile(maxExp || 0);
    els.statMax.textContent = ft.main || '\u2014';
    els.statMaxSub.textContent = ft.sub || '';
    els.statMoves.textContent = String(moves || 0);
    els.statSpeed.textContent = speed == null ? '0' : String(speed);
    els.statSpeedUnit.textContent = unit || '\u6b65/\u79d2';
  }
  function parseSeed() {
    var v = els.seedInput.value.trim();
    if (!v) return undefined;
    var n = Number(v);
    if (!Number.isFinite(n)) return undefined;
    return (n >>> 0);
  }
  function randomSeed() { return ((Math.random() * 0xffffffff) >>> 0) || 1; }
  function seedLabelText(seed) { return (backendMode ? 'Go \u540e\u7aef \u00b7 ' : '') + '\u79cd\u5b50 ' + seed; }
  function syncPresetButtons() {
    var all = els.presetGroup.querySelectorAll('button');
    for (var i = 0; i < all.length; i++) all[i].classList.toggle('active', all[i].dataset.preset === preset);
  }
  function learnAvailability(ok) {
    learnedAvailable = !!ok;
    var all = els.presetGroup.querySelectorAll('button');
    for (var i = 0; i < all.length; i++) {
      if (all[i].dataset.preset === 'learned') all[i].disabled = !learnedAvailable;
    }
    if (!learnedAvailable && preset === 'learned') {
      preset = 'balanced';
      syncPresetButtons();
    }
  }
  function updateTopUI() {
    if (phase === 'running') els.btnPrimary.textContent = '\u6682\u505c';
    else if (phase === 'paused') els.btnPrimary.textContent = '\u7ee7\u7eed\u6781\u901f';
    else if (phase === 'replaying') els.btnPrimary.textContent = '\u518d\u8dd1\u4e00\u5c40';
    else els.btnPrimary.textContent = '\u5f00\u59cb\u6781\u901f';
    els.btnManual.textContent = phase === 'manual' ? '\u9000\u51fa\u624b\u52a8' : '\u624b\u52a8\u8bd5\u73a9';
  }

  // ---------- board rendering ----------
  var PALETTE = {
    1: ['linear-gradient(145deg,#153d45,#1c5660)', '#dcfbff'],
    2: ['linear-gradient(145deg,#154a5c,#1f6f84)', '#e3fcff'],
    3: ['linear-gradient(145deg,#174b78,#257fb4)', '#e9fdff'],
    4: ['linear-gradient(145deg,#283f93,#4568d0)', '#f1f6ff'],
    5: ['linear-gradient(145deg,#463594,#6f5ade)', '#f4f0ff'],
    6: ['linear-gradient(145deg,#6b2e92,#a14fd0)', '#fbf2ff'],
    7: ['linear-gradient(145deg,#8a2b72,#c84fa1)', '#fff2fb'],
    8: ['linear-gradient(145deg,#9e304e,#dd5a78)', '#fff3f6'],
    9: ['linear-gradient(145deg,#a8462a,#e57d40)', '#fff7ef'],
    10: ['linear-gradient(145deg,#a96b1c,#f3aa3d)', '#1d1403'],
    11: ['linear-gradient(145deg,#f3c45a,#ff8d42)', '#251403'],
    12: ['linear-gradient(145deg,#f7d67a,#ff9f5a)', '#261603']
  };

  function tileTheme(exp) {
    var p = PALETTE[exp];
    if (p) return { bg: p[0], fg: p[1], glow: 'rgba(255,255,255,.16)' };
    var hue = (168 + (exp - 12) * 31) % 360;
    var bg = 'linear-gradient(145deg,hsl(' + hue + ',62%,26%),hsl(' + ((hue + 36) % 360) + ',74%,42%))';
    return { bg: bg, fg: '#f4fdff', glow: 'hsla(' + hue + ', 90%, 65%, .45)' };
  }
  function fontClass(main) {
    var n = main.length;
    if (n <= 2) return 'sz-2';
    if (n <= 3) return 'sz-3';
    if (n <= 4) return 'sz-4';
    if (n <= 5) return 'sz-5';
    return 'sz-6';
  }
  function buildBoardBg() {
    var frag = document.createDocumentFragment();
    for (var i = 0; i < 25; i++) {
      var d = document.createElement('div');
      d.className = 'bg-cell';
      frag.appendChild(d);
    }
    els.boardBg.appendChild(frag);
  }
  function measureBoard() {
    var W = els.board.clientWidth || 480;
    var pad = Math.round(W * 0.032);
    var gap = Math.round(W * 0.018);
    var cell = (W - pad * 2 - gap * 4) / 5;
    layout = { W: W, pad: pad, gap: gap, cell: cell };
    els.board.style.setProperty('--pad', pad + 'px');
    els.board.style.setProperty('--gap', gap + 'px');
    els.board.style.setProperty('--cell', cell + 'px');
  }
  function cellXY(cell) {
    var r = Math.floor(cell / 5), c = cell % 5;
    return {
      x: layout.pad + c * (layout.cell + layout.gap),
      y: layout.pad + r * (layout.cell + layout.gap)
    };
  }
  function makeTile(exp, cell, opts) {
    opts = opts || {};
    var el = document.createElement('div');
    var ft = G.formatTile(exp);
    var th = tileTheme(exp);
    el.className = 'tile ' + fontClass(ft.main);
    if (opts.ghost) el.className += ' tile-ghost';
    if (opts.popCells && opts.popCells[cell]) el.className += ' tile-pop';
    if (opts.spawnCell === cell) el.className += ' tile-spawn';
    el.dataset.from = String(cell);
    el.style.transform = 'translate(' + cellXY(cell).x.toFixed(2) + 'px,' + cellXY(cell).y.toFixed(2) + 'px)';
    el.style.background = th.bg;
    el.style.color = th.fg;
    el.style.borderColor = th.glow;
    var main = document.createElement('div');
    main.className = 'tile-main';
    main.textContent = ft.main;
    el.appendChild(main);
    if (ft.sub) {
      var sub = document.createElement('div');
      sub.className = 'tile-sub';
      sub.textContent = ft.sub;
      el.appendChild(sub);
    }
    return el;
  }
  function renderBoard(board, opts) {
    opts = opts || {};
    measureBoard();
    els.overlay.innerHTML = '';
    els.tileLayer.innerHTML = '';
    var frag = document.createDocumentFragment();
    for (var i = 0; i < 25; i++) {
      var exp = board[i] || 0;
      if (!exp) continue;
      var ghost = opts.ghostCell === i;
      var tileOpts = {
        ghost: ghost,
        popCells: opts.popCells,
        spawnCell: opts.spawnCell === i ? i : -1
      };
      if (ghost && opts.popCells) delete tileOpts.popCells;
      frag.appendChild(makeTile(exp, i, tileOpts));
    }
    els.tileLayer.appendChild(frag);
  }
  function renderOverlays(record, selectedDir, preview) {
    els.overlay.innerHTML = '';
    if (!record) return;
    for (var d = 0; d < 4; d++) {
      var v = record.candVals[d];
      if (v <= NEG / 2) continue;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dir-pill ' + DIR_CLASS[d] + (d === record.dir ? ' chosen' : '') + (d === selectedDir ? ' selected' : '');
      btn.dataset.dir = String(d);
      btn.innerHTML = '<span class="pill-arrow">' + DIRS[d].arrow + '</span><span>' + fmtVal(v) + '</span>';
      btn.title = labelOf(d) + ' \u00b7 \u671f\u671b\u8bc4\u5206 ' + v.toFixed(3);
      els.overlay.appendChild(btn);
    }
    if (preview) {
      var reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'preview-reset';
      reset.id = 'preview-reset';
      reset.textContent = '\u8fd4\u56de\u5b9e\u9645\u76d8\u9762';
      els.overlay.appendChild(reset);
    }
  }
  function clearOverlay() { els.overlay.innerHTML = ''; }

  // ---------- thinking panel ----------
  function candidateList(vals) {
    var out = [];
    for (var d = 0; d < 4; d++) {
      if (vals[d] != null && vals[d] > NEG / 2) out.push({ dir: d, value: vals[d] });
    }
    out.sort(function (a, b) { return b.value - a.value; });
    return out;
  }

  function setHeatNote(text) {
    els.vizBlock.dataset.heatNote = text;
    if (!els.vizBlock.classList.contains('show-tree')) els.spawnNote.textContent = text;
  }
  function setVizTab(tab) {
    var tree = tab === 'tree';
    els.vizBlock.classList.toggle('show-tree', tree);
    els.tabHeat.classList.toggle('active', !tree);
    els.tabTree.classList.toggle('active', tree);
    els.spawnNote.textContent = tree ? 'MAX \u2192 CHANCE \u2192 MAX' : (els.vizBlock.dataset.heatNote || '\u6162\u653e\u65f6\u5c55\u5f00');
  }

  function renderCandidates(vals, chosenDir, selectedDir, interactive) {
    var list = candidateList(vals);
    if (!list.length) {
      els.candidates.innerHTML = '<div class="tree-empty">\u6ca1\u6709\u5408\u6cd5\u65b9\u5411</div>';
      return;
    }
    var min = list[list.length - 1].value;
    var max = list[0].value;
    var legal = {};
    var html = '';
    var i, c;
    for (i = 0; i < list.length; i++) legal[list[i].dir] = true;
    for (i = 0; i < list.length; i++) {
      c = list[i];
      var pct = max > min ? 42 + 58 * ((c.value - min) / (max - min)) : 100;
      var chosen = c.dir === chosenDir;
      var selected = c.dir === selectedDir;
      html += '<div class="cand' + (chosen ? ' chosen' : '') + (selected ? ' selected' : '') +
        '" data-dir="' + c.dir + '"' + (interactive ? ' role="button" tabindex="0"' : '') + '>' +
        '<div class="cand-arrow">' + DIRS[c.dir].arrow + '</div>' +
        '<div class="cand-name">' + DIRS[c.dir].label + (chosen ? ' \u00b7 \u9996\u9009' : '') + '</div>' +
        '<div class="cand-score">' + fmtVal(c.value) + '</div>' +
        '<div class="cand-track"><div class="cand-fill" style="width:' + pct.toFixed(1) + '%"></div></div></div>';
    }
    for (i = 0; i < 4; i++) {
      if (legal[i]) continue;
      html += '<div class="cand disabled">' +
        '<div class="cand-arrow">' + DIRS[i].arrow + '</div>' +
        '<div class="cand-name">' + DIRS[i].label + '</div>' +
        '<div class="cand-score">\u2014</div>' +
        '<div class="cand-track"></div></div>';
    }
    els.candidates.innerHTML = html;
  }

  function signed(v) {
    if (Math.abs(v) < 0.005) return '0.0';
    return (v > 0 ? '+' : '') + fmtVal(v);
  }

  function renderEvalBars(e) {
    if (!e) {
      els.evalBars.innerHTML = '<div class="tree-empty">\u6682\u65e0\u8bc4\u4f30\u6570\u636e</div>';
      return;
    }
    if (e.learned) {
      var lparts = [
        { label: '\u884c\u6a21\u5f0f', value: e.learnRows || 0 },
        { label: '\u5217\u6a21\u5f0f', value: e.learnCols || 0 },
        { label: '\u5757\u6a21\u5f0f', value: e.learnBlocks || 0 }
      ];
      var lmax = 0, li;
      for (li = 0; li < lparts.length; li++) lmax = Math.max(lmax, Math.abs(lparts[li].value));
      if (lmax < 0.001) lmax = 1;
      var lhtml = '';
      for (li = 0; li < lparts.length; li++) {
        var lp = lparts[li];
        var lw = Math.abs(lp.value) / lmax * 100;
        lhtml += '<div class="eval-row"><span class="eval-label">' + lp.label + '</span>' +
          '<div class="eval-track"><div class="eval-fill' + (lp.value < 0 ? ' neg' : '') + '" style="width:' + lw.toFixed(1) + '%"></div></div>' +
          '<span class="eval-val">' + signed(lp.value) + '</span></div>';
      }
      lhtml += '<div class="eval-total"><span>\u5b66\u4e60\u7f51\u7edc\u8bc4\u4f30</span><b>' + fmtVal(Number(e.total || 0)) + '</b></div>';
      lhtml += '<div class="eval-hint">\u81ea\u5bf9\u5f08\u5b66\u4e60\u5f97\u5230\u7684\u672a\u6765\u5f97\u5206\u9884\u6d4b\uff08\u00f71000\uff09\uff1b\u8d8a\u5927\u8d8a\u597d\u3002</div>';
      els.evalBars.innerHTML = lhtml;
      return;
    }
    var parts = [
      { label: '\u7a7a\u95f4', value: (e.empty || 0) + (e.low || 0) },
      { label: '\u5e73\u6ed1', value: e.smooth || 0 },
      { label: '\u5355\u8c03', value: e.mono || 0 },
      { label: '\u86c7\u5f62', value: e.snake || 0 },
      { label: '\u89d2\u843d', value: (e.corner || 0) + (e.edge || 0) },
      { label: '\u5408\u5e76', value: e.merge || 0 }
    ];
    if (e.sum) parts.push({ label: '\u603b\u5e42\u7f5a', value: e.sum });
    var maxAbs = 0, i;
    for (i = 0; i < parts.length; i++) maxAbs = Math.max(maxAbs, Math.abs(parts[i].value));
    if (maxAbs < 0.001) maxAbs = 1;
    var html = '';
    for (i = 0; i < parts.length; i++) {
      var p = parts[i];
      var w = Math.abs(p.value) / maxAbs * 100;
      html += '<div class="eval-row"><span class="eval-label">' + p.label + '</span>' +
        '<div class="eval-track"><div class="eval-fill' + (p.value < 0 ? ' neg' : '') + '" style="width:' + w.toFixed(1) + '%"></div></div>' +
        '<span class="eval-val">' + signed(p.value) + '</span></div>';
    }
    html += '<div class="eval-total"><span>\u9759\u6001\u8bc4\u5206\u5408\u8ba1</span><b>' + fmtVal(Number(e.total || 0)) + '</b></div>';
    html += '<div class="eval-hint">\u6b63\u9879\u52a0\u5206\u3001\u8d1f\u9879\u6263\u5206\uff1b\u5408\u8ba1\u8d8a\u5927\u8d8a\u597d\u3002\u5f53\u524d\u8bc4\u4f30\u5668\u672a\u4f7f\u7528\u7684\u5206\u9879\u663e\u793a\u4e3a 0\u3002</div>';
    els.evalBars.innerHTML = html;
  }

  function findSpawn(rec, cell, exp) {
    for (var i = 0; i < rec.spawns.length; i++) {
      var s = rec.spawns[i];
      if (s.cell === cell && s.exp === exp) return s;
    }
    return null;
  }

  function renderHeatmap(rec, preview, interactive) {
    if (!rec || !rec.spawns || !rec.spawns.length) {
      els.spawnHeat.innerHTML = '<div class="spawn-cell empty-msg">\u6682\u65e0\u65b0\u5757\u9884\u5224\u6570\u636e</div>';
      setHeatNote('\u6682\u65e0');
      return;
    }
    var after = G.move(rec.before, rec.dir, false).board;
    var map = {};
    var min = Infinity, max = -Infinity, i;
    for (i = 0; i < rec.spawns.length; i++) {
      var s = rec.spawns[i];
      map[s.cell + ':' + s.exp] = s;
      if (s.value < min) min = s.value;
      if (s.value > max) max = s.value;
    }
    var range = max - min;
    if (!isFinite(range) || range < 0.0001) range = 1;
    var sel = preview && preview.type === 'spawn' ? preview : null;
    var html = '<div class="spawn-grid">';
    for (var cell = 0; cell < 25; cell++) {
      if (after[cell]) {
        html += '<div class="spawn-cell filled" title="\u5df2\u88ab\u65b9\u5757\u5360\u7528"></div>';
        continue;
      }
      var s1 = map[cell + ':1'];
      var s2 = map[cell + ':2'];
      if (!s1 && !s2) {
        html += '<div class="spawn-cell filled"></div>';
        continue;
      }
      var avg = (s1 ? 0.9 * s1.value : 0) + (s2 ? 0.1 * s2.value : 0);
      var pct = clamp((avg - min) / range, 0, 1);
      var hue = 350 - pct * 165;
      var bg = 'hsla(' + hue.toFixed(0) + ', 82%, 56%, ' + (0.08 + pct * 0.18).toFixed(3) + ')';
      var cellSel = sel && sel.cell === cell;
      html += '<div class="spawn-cell' + (cellSel ? ' selected' : '') + '" style="background:' + bg + '">';
      for (var t = 0; t < 2; t++) {
        var sp = t === 0 ? s1 : s2;
        if (!sp) continue;
        var outSel = cellSel && sel.exp === sp.exp;
        var nextTxt = sp.nextDir >= 0 ? ' \u00b7 \u9884\u8ba1\u4e0b\u4e00\u6b65 ' + arrowOf(sp.nextDir) : '';
        var title = (sp.exp === 1 ? '2' : '4') + ' @ (' + (Math.floor(cell / 5) + 1) + ',' + (cell % 5 + 1) + ')' +
          ' \u00b7 \u6982\u7387 ' + (sp.prob * 100).toFixed(1) + '% \u00b7 \u8bc4\u5206 ' + sp.value.toFixed(2) + nextTxt;
        html += '<button type="button" class="spawn-out' + (outSel ? ' selected' : '') + '" data-cell="' + cell +
          '" data-exp="' + sp.exp + '" title="' + esc(title) + '"' + (interactive ? '' : ' disabled') + '>' +
          '<span class="o-exp">' + (sp.exp === 1 ? '2' : '4') + '</span><span>' + fmtVal(sp.value) + '</span></button>';
      }
      html += '</div>';
    }
    html += '</div>';
    var emptyCount = rec.spawns.length / 2;
    html += '<div class="spawn-legend"><span>2 \u6982\u7387 <b>90%</b> \u00b7 4 \u6982\u7387 <b>10%</b></span><span>' + emptyCount + ' \u4e2a\u7a7a\u683c \u00b7 \u70b9\u51fb\u9884\u89c8</span></div>';
    els.spawnHeat.innerHTML = html;
    setHeatNote('\u4e3b\u5206\u652f \u00b7 ' + emptyCount + ' \u4e2a\u7a7a\u683c');
  }

  function spreadY(count, top, bottom) {
    var out = [];
    if (count <= 0) return out;
    if (count === 1) { out.push((top + bottom) / 2); return out; }
    for (var i = 0; i < count; i++) out.push(top + (bottom - top) * i / (count - 1));
    return out;
  }

  function renderTree(rec, selectedDir, selectedSpawn) {
    if (!rec || !rec.candVals) {
      els.tree.innerHTML = '<div class="tree-empty">\u6682\u65e0\u641c\u7d22\u6811\u6570\u636e</div>';
      return;
    }
    var moves = candidateList(rec.candVals);
    if (!moves.length || !rec.spawns || !rec.spawns.length) {
      els.tree.innerHTML = '<div class="tree-empty">\u8be5\u5c40\u9762\u6682\u65e0\u53ef\u5c55\u793a\u7684\u641c\u7d22\u5206\u652f</div>';
      return;
    }
    var sorted = rec.spawns.slice().sort(function (a, b) { return a.value - b.value; });
    var picks = [];
    function addPick(s) {
      if (!s) return;
      for (var k = 0; k < picks.length; k++) {
        if (picks[k].cell === s.cell && picks[k].exp === s.exp) return;
      }
      picks.push(s);
    }
    addPick(sorted[0]);
    for (var s4 = 0; s4 < sorted.length; s4++) { if (sorted[s4].exp === 2) { addPick(sorted[s4]); break; } }
    addPick(sorted[sorted.length - 1]);
    picks = picks.slice(0, 3).sort(function (a, b) { return a.value - b.value; });

    var W = 360, H = 152;
    var rootX = 20, rootY = H / 2;
    var moveX = 64, moveW = 64;
    var spawnX = 158, spawnW = 88;
    var leafX = 272, leafW = 80;
    var moveYs = spreadY(moves.length, 30, H - 22);
    var spawnYs = spreadY(picks.length, 34, H - 24);
    var chosenDir = rec.dir;
    var html = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="\u641c\u7d22\u6811\u6458\u5f55">';
    html += '<text x="' + (moveX + moveW / 2) + '" y="11" text-anchor="middle" class="t-text dim">\u65b9\u5411</text>';
    html += '<text x="' + (spawnX + spawnW / 2) + '" y="11" text-anchor="middle" class="t-text dim">\u65b0\u5757</text>';
    html += '<text x="' + (leafX + leafW / 2) + '" y="11" text-anchor="middle" class="t-text dim">\u5e94\u5bf9</text>';

    // edges first
    for (var i = 0; i < moves.length; i++) {
      var m = moves[i], y = moveYs[i];
      html += '<path class="t-edge' + (m.dir === chosenDir ? ' hot' : '') + '" d="M ' + (rootX + 20) + ' ' + rootY +
        ' C ' + (rootX + 30) + ' ' + rootY + ', ' + (moveX - 5) + ' ' + y + ', ' + moveX + ' ' + y + '"/>';
    }
    var chosenIdx = 0;
    for (var mi = 0; mi < moves.length; mi++) if (moves[mi].dir === chosenDir) chosenIdx = mi;
    var chosenY = moveYs[chosenIdx];
    for (var k = 0; k < picks.length; k++) {
      var sy = spawnYs[k];
      html += '<path class="t-edge hot" d="M ' + (moveX + moveW) + ' ' + chosenY +
        ' C ' + (moveX + moveW + 12) + ' ' + chosenY + ', ' + (spawnX - 12) + ' ' + sy + ', ' + spawnX + ' ' + sy + '"/>';
      html += '<path class="t-edge" d="M ' + (spawnX + spawnW) + ' ' + sy + ' L ' + leafX + ' ' + sy + '"/>';
    }

    html += '<rect x="0" y="' + (rootY - 13) + '" width="42" height="26" rx="9" class="t-node root"/>' +
      '<text x="21" y="' + (rootY + 3) + '" text-anchor="middle" class="t-text">\u5c40\u9762</text>';

    for (var j = 0; j < moves.length; j++) {
      var mv = moves[j], my = moveYs[j];
      var mSel = mv.dir === selectedDir;
      var mChosen = mv.dir === chosenDir;
      html += '<g data-move-dir="' + mv.dir + '"><rect x="' + moveX + '" y="' + (my - 11) + '" width="' + moveW +
        '" height="22" rx="7" class="t-node' + (mChosen ? ' chosen' : '') + (mSel ? ' selected' : '') + '"/>' +
        '<text x="' + (moveX + moveW / 2) + '" y="' + (my + 3) + '" text-anchor="middle" class="t-text' +
        (mChosen ? ' gold' : '') + '">' + DIRS[mv.dir].arrow + ' ' + fmtVal(mv.value) + '</text></g>';
    }

    for (var q = 0; q < picks.length; q++) {
      var sp = picks[q], py = spawnYs[q];
      var pSel = selectedSpawn && selectedSpawn.cell === sp.cell && selectedSpawn.exp === sp.exp;
      var r = Math.floor(sp.cell / 5) + 1, c = sp.cell % 5 + 1;
      var label = (sp.exp === 1 ? '2' : '4') + '@' + r + ',' + c + ' ' + fmtVal(sp.value);
      html += '<g data-spawn-cell="' + sp.cell + '" data-spawn-exp="' + sp.exp + '">' +
        '<rect x="' + spawnX + '" y="' + (py - 13) + '" width="' + spawnW + '" height="26" rx="7" class="t-node' +
        (pSel ? ' selected' : '') + '"/>' +
        '<text x="' + (spawnX + spawnW / 2) + '" y="' + (py - 1) + '" text-anchor="middle" class="t-text' + (pSel ? ' gold' : '') + '">' + label + '</text>' +
        '<text x="' + (spawnX + spawnW / 2) + '" y="' + (py + 9) + '" text-anchor="middle" class="t-text dim">' + (sp.prob * 100).toFixed(1) + '%</text></g>';
      var nextLabel = (sp.nextDir >= 0 ? DIRS[sp.nextDir].arrow : '\u2014') + ' ' + fmtVal(sp.value);
      html += '<g data-spawn-cell="' + sp.cell + '" data-spawn-exp="' + sp.exp + '">' +
        '<rect x="' + leafX + '" y="' + (py - 11) + '" width="' + leafW + '" height="22" rx="7" class="t-node leaf' +
        (pSel ? ' selected' : '') + '"/>' +
        '<text x="' + (leafX + leafW / 2) + '" y="' + (py + 3) + '" text-anchor="middle" class="t-text' + (pSel ? ' cyan' : '') + '">' + nextLabel + '</text></g>';
    }
    html += '</svg>';
    els.tree.innerHTML = html;
  }

  function replayEvalForDir(rec, dir) {
    var tr = replay && replay.trace;
    if (tr && tr.evalMode === 2 && tr.candEval) {
      var base = rec.index * 16 + dir * 4;
      return {
        learned: true,
        total: tr.candEval[base],
        learnRows: tr.candEval[base + 1],
        learnCols: tr.candEval[base + 2],
        learnBlocks: tr.candEval[base + 3]
      };
    }
    var mv = G.move(rec.before, dir, false);
    return eDetailed(mv.board);
  }

  function buildReplaySummary(rec, preview) {
    var list = candidateList(rec.candVals);
    var s = '\u7b2c ' + (rec.index + 1) + ' \u6b65\uff1a\u9009\u62e9 ' + arrowOf(rec.dir) +
      '\uff08\u671f\u671b\u8bc4\u5206 ' + fmtVal(rec.value) + '\uff09';
    var runner = null;
    for (var i = 0; i < list.length; i++) if (list[i].dir !== rec.dir) { runner = list[i]; break; }
    if (runner) s += '\uff0c\u9886\u5148\u6b21\u9009 ' + arrowOf(runner.dir) + ' ' + fmtVal(Math.abs(rec.value - runner.value));
    s += '\u3002\u641c\u7d22\u6df1\u5ea6 ' + rec.depth + '\uff0c\u68c0\u67e5 ' + intFmt(rec.nodes) +
      ' \u4e2a\u8282\u70b9\uff0c\u7528\u65f6 ' + msFmt(rec.ms) + ' ms\u3002';
    if (preview && preview.type === 'candidate') {
      var det = replayEvalForDir(rec, preview.dir);
      s += ' \u6b63\u5728\u9884\u89c8\u65b9\u5411 ' + arrowOf(preview.dir) + ' \u7684\u8d70\u540e\u76d8\u9762\uff08\u9759\u6001\u8bc4\u4f30 ' + fmtVal(det.total) + '\uff09\u3002';
    } else if (preview && preview.type === 'spawn') {
      var sp = findSpawn(rec, preview.cell, preview.exp);
      if (sp) {
        var r = Math.floor(sp.cell / 5) + 1, c = sp.cell % 5 + 1;
        s += ' \u6b63\u5728\u9884\u89c8\u65b0\u5757 ' + (sp.exp === 1 ? '2' : '4') + ' \u843d\u5728\u7b2c ' + r + ' \u884c\u7b2c ' + c +
          ' \u5217\uff1a\u6982\u7387 ' + (sp.prob * 100).toFixed(1) + '%\uff0c\u843d\u70b9\u540e\u8bc4\u5206 ' + fmtVal(sp.value) +
          (sp.nextDir >= 0 ? '\uff0cAI \u9884\u8ba1\u4e0b\u4e00\u6b65 ' + arrowOf(sp.nextDir) : '') + '\u3002';
      }
    } else {
      var worst = null;
      for (var k = 0; k < rec.spawns.length; k++) {
        if (!worst || rec.spawns[k].value < worst.value) worst = rec.spawns[k];
      }
      if (worst) {
        var wr = Math.floor(worst.cell / 5) + 1, wc = worst.cell % 5 + 1;
        s += ' \u6700\u5927\u98ce\u9669\uff1a' + (worst.exp === 1 ? '2' : '4') + ' \u843d\u5728\u7b2c ' + wr + ' \u884c\u7b2c ' + wc +
          ' \u5217\uff08\u6982\u7387 ' + (worst.prob * 100).toFixed(1) + '%\uff0c\u843d\u70b9\u540e\u8bc4\u5206 ' + fmtVal(worst.value) +
          (worst.nextDir >= 0 ? '\uff0cAI \u9884\u8ba1\u4e0b\u4e00\u6b65 ' + arrowOf(worst.nextDir) : '') + '\uff09\u3002';
      }
    }
    return s;
  }

  function buildLiveSummary(think, moves) {
    if (!think) return '\u6b63\u5728\u542f\u52a8 AI \u5bf9\u5c40\u2026';
    var s = '\u7b2c ' + moves + ' \u6b65\uff1a\u9009\u62e9 ' + arrowOf(think.dir) + '\uff08\u671f\u671b\u8bc4\u5206 ' + fmtVal(Number(think.value)) + '\uff09\u3002';
    s += '\u641c\u7d22\u6df1\u5ea6 ' + think.depth + '\uff0c\u68c0\u67e5 ' + intFmt(think.nodes) + ' \u4e2a\u8282\u70b9\uff0c\u7528\u65f6 ' + msFmt(think.elapsedMs) + ' ms\u3002';
    s += ' \u6781\u901f\u9636\u6bb5\u53ea\u663e\u793a\u6700\u65b0\u4e00\u6b65\uff1b\u7ed3\u675f\u540e\u81ea\u52a8\u6162\u653e\u5c55\u5f00\u5b8c\u6574\u65b0\u5757\u9884\u5224\u4e0e\u641c\u7d22\u6811\u3002';
    return s;
  }

  function showLiveThinking(think, moves) {
    if (!think) {
      resetPanel();
      return;
    }
    els.thinkTitle.textContent = '\u7b2c ' + moves + ' \u6b65 \u00b7 \u9009\u62e9 ' + arrowOf(think.dir);
    els.badgeDepth.textContent = '\u6df1\u5ea6 ' + think.depth;
    els.badgeNodes.textContent = '\u8282\u70b9 ' + intFmt(think.nodes);
    els.badgeTime.textContent = '\u7528\u65f6 ' + msFmt(think.elapsedMs) + ' ms';
    els.thinkValue.textContent = '\u8bc4\u5206 ' + fmtVal(Number(think.value));
    els.thinkSummary.textContent = buildLiveSummary(think, moves);
    var vals = [NEG, NEG, NEG, NEG];
    for (var i = 0; i < think.candidates.length; i++) {
      var c = think.candidates[i];
      if (c.dir >= 0 && c.dir < 4) vals[c.dir] = c.value;
    }
    renderCandidates(vals, think.dir, think.dir, false);
    renderEvalBars(think.eval);
    setHeatNote('\u6162\u653e\u590d\u76d8\u65f6\u5c55\u5f00');
    els.spawnHeat.innerHTML = '<div class="spawn-cell empty-msg">\u6781\u901f\u8fd0\u884c\u4e2d\u4ec5\u663e\u793a\u6700\u65b0\u51b3\u7b56\uff1b\u6162\u653e\u590d\u76d8\u65f6\u5c55\u5f00\u6bcf\u4e2a\u7a7a\u683c\u7684\u65b0\u5757\u6982\u7387\u4e0e\u540e\u7eed\u8bc4\u5206</div>';
    els.tree.innerHTML = '<div class="tree-empty">\u6162\u653e\u590d\u76d8\u65f6\u5c55\u5f00\u641c\u7d22\u6811\u6458\u5f55</div>';
  }

  function showManualPanel() {
    if (!manual) return;
    els.thinkTitle.textContent = '\u624b\u52a8\u8bd5\u73a9';
    els.badgeDepth.textContent = '\u6df1\u5ea6 \u2014';
    els.badgeNodes.textContent = '\u8282\u70b9 \u2014';
    els.badgeTime.textContent = '\u7528\u65f6 \u2014';
    els.thinkValue.textContent = '';
    els.thinkSummary.textContent = manual.ended
      ? '\u624b\u52a8\u5bf9\u5c40\u7ed3\u675f\u3002\u70b9\u51fb\u201c\u5f00\u59cb\u6781\u901f\u201d\u8fd4\u56de AI \u6f14\u793a\uff0c\u6216\u70b9\u51fb\u201c\u9000\u51fa\u624b\u52a8\u201d\u91cd\u7f6e\u3002'
      : '\u4f7f\u7528\u65b9\u5411\u952e\u6216 WASD \u79fb\u52a8\u65b9\u5757\u3002\u624b\u52a8\u6a21\u5f0f\u4e0d\u8bb0\u5f55 AI \u601d\u8003\uff1b\u70b9\u51fb\u201c\u5f00\u59cb\u6781\u901f\u201d\u8fd4\u56de\u81ea\u52a8\u6f14\u793a\u3002';
    els.candidates.innerHTML = '<div class="tree-empty">\u624b\u52a8\u6a21\u5f0f\u4e0d\u663e\u793a\u5019\u9009\u65b9\u5411</div>';
    renderEvalBars(eDetailed(manual.board));
    setHeatNote('\u624b\u52a8\u6a21\u5f0f');
    els.spawnHeat.innerHTML = '<div class="spawn-cell empty-msg">\u4ec5 AI \u6f14\u793a\u6a21\u5f0f\u63d0\u4f9b\u65b0\u5757\u9884\u5224</div>';
    els.tree.innerHTML = '<div class="tree-empty">\u4ec5 AI \u6f14\u793a\u6a21\u5f0f\u63d0\u4f9b\u641c\u7d22\u6811</div>';
  }

  function showFinalPanel(board, maxExp, n, score, finalEval) {
    els.thinkTitle.textContent = '\u672c\u5c40\u7ec8\u5c40';
    els.badgeDepth.textContent = '\u6df1\u5ea6 \u2014';
    els.badgeNodes.textContent = '\u8282\u70b9 \u2014';
    els.badgeTime.textContent = '\u7528\u65f6 \u2014';
    els.thinkValue.textContent = '';
    els.thinkSummary.textContent = '\u5171 ' + n + ' \u6b65\uff0c\u6700\u5927\u65b9\u5757 ' + (G.formatTile(maxExp).main || '\u2014') +
      '\uff0c\u6700\u7ec8\u5206\u6570 ' + G.formatScore(score) + '\u3002\u7ec8\u5c40\u76d8\u9762\u5df2\u65e0\u5408\u6cd5\u79fb\u52a8\uff1b\u53ef\u62d6\u52a8\u65f6\u95f4\u8f74\u6216\u5207\u6362\u201c\u5b8c\u6574\u5bf9\u5c40\u201d\u56de\u770b\u5168\u90e8\u601d\u8003\u3002';
    els.candidates.innerHTML = '<div class="tree-empty">\u7ec8\u5c40\uff1a\u6ca1\u6709\u5408\u6cd5\u65b9\u5411</div>';
    renderEvalBars(finalEval || eDetailed(board));
    setHeatNote('\u7ec8\u5c40');
    els.spawnHeat.innerHTML = '<div class="spawn-cell empty-msg">\u5bf9\u5c40\u5df2\u7ed3\u675f</div>';
    els.tree.innerHTML = '<div class="tree-empty">\u5bf9\u5c40\u5df2\u7ed3\u675f</div>';
  }

  function showReplayThinking(rec, preview, selectedDir, selectedSpawn) {
    els.thinkTitle.textContent = '\u7b2c ' + (rec.index + 1) + ' \u6b65 \u00b7 \u9009\u62e9 ' + arrowOf(rec.dir);
    els.badgeDepth.textContent = '\u6df1\u5ea6 ' + rec.depth;
    els.badgeNodes.textContent = '\u8282\u70b9 ' + intFmt(rec.nodes);
    els.badgeTime.textContent = '\u7528\u65f6 ' + msFmt(rec.ms) + ' ms';
    els.thinkValue.textContent = '\u8bc4\u5206 ' + fmtVal(rec.value);
    els.thinkSummary.textContent = buildReplaySummary(rec, preview);
    renderCandidates(rec.candVals, rec.dir, selectedDir, true);
    var learnedTrace = replay && replay.trace && replay.trace.evalMode === 2;
    if (learnedTrace) {
      var evalDir = (preview && preview.type === 'candidate') ? preview.dir : rec.dir;
      renderEvalBars(replayEvalForDir(rec, evalDir));
    } else {
      var evalBoard;
      if (preview && preview.type === 'candidate') {
        evalBoard = G.move(rec.before, preview.dir, false).board;
      } else if (preview && preview.type === 'spawn') {
        evalBoard = G.move(rec.before, rec.dir, false).board.slice();
        evalBoard[preview.cell] = preview.exp;
      } else {
        evalBoard = G.move(rec.before, rec.dir, false).board;
      }
      renderEvalBars(eDetailed(evalBoard));
    }
    renderHeatmap(rec, preview, true);
    renderTree(rec, selectedDir, selectedSpawn);
  }

  function resetPanel() {
    els.thinkTitle.textContent = '\u7b49\u5f85\u5bf9\u5c40';
    els.badgeDepth.textContent = '\u6df1\u5ea6 \u2014';
    els.badgeNodes.textContent = '\u8282\u70b9 \u2014';
    els.badgeTime.textContent = '\u7528\u65f6 \u2014';
    els.thinkValue.textContent = '';
    els.thinkSummary.textContent = '\u70b9\u51fb\u201c\u5f00\u59cb\u6781\u901f\u201d\uff0cAI \u4f1a\u4ee5\u6bcf\u79d2\u6570\u767e\u6b65\u7684\u901f\u5ea6\u4e0b\u5b8c\u6574\u5c40\uff1b\u7ed3\u675f\u540e\u81ea\u52a8\u8fdb\u5165\u6162\u653e\u590d\u76d8\uff0c\u8fd9\u91cc\u4f1a\u5c55\u793a\u6bcf\u4e00\u6b65\u7684\u5019\u9009\u8bc4\u5206\u3001\u9759\u6001\u8bc4\u4f30\u3001\u65b0\u5757\u9884\u5224\u548c\u641c\u7d22\u6811\u3002';
    els.candidates.innerHTML = '<div class="tree-empty">\u5f00\u59cb\u540e\u663e\u793a\u5019\u9009\u65b9\u5411</div>';
    els.evalBars.innerHTML = '<div class="tree-empty">\u6682\u65e0\u8bc4\u4f30\u6570\u636e</div>';
    setHeatNote('\u6162\u653e\u65f6\u5c55\u5f00');
    els.spawnHeat.innerHTML = '<div class="spawn-cell empty-msg">\u6162\u653e\u590d\u76d8\u65f6\u5c55\u5f00\u65b0\u5757\u9884\u5224</div>';
    els.tree.innerHTML = '<div class="tree-empty">\u6162\u653e\u590d\u76d8\u65f6\u5c55\u5f00\u641c\u7d22\u6811</div>';
  }

  // ---------- replay trace helpers ----------
  function traceBoard(arr, i) {
    var out = new Array(25);
    var off = i * 25;
    for (var j = 0; j < 25; j++) out[j] = arr[off + j];
    return out;
  }
  function traceBefore(i) { return traceBoard(replay.trace.before, i); }
  function traceAfter(i) { return traceBoard(replay.trace.after, i); }
  function traceAfterMove(i) { return traceBoard(replay.trace.afterMove, i); }
  function getInitialMax() {
    var b = traceBefore(0), m = 0;
    for (var i = 0; i < 25; i++) if (b[i] > m) m = b[i];
    return m;
  }
  function getMaxBefore(i) { return i <= 0 ? replay.initialMax : replay.trace.maxExp[i - 1]; }
  function getScoreBefore(i) { return i <= 0 ? '0' : replay.trace.scores[i - 1]; }
  function traceCandVals(i) {
    var tr = replay.trace, off = i * 4;
    return [tr.cand[off], tr.cand[off + 1], tr.cand[off + 2], tr.cand[off + 3]];
  }
  function traceRecord(i) {
    var tr = replay.trace;
    var spawns = [];
    var start = tr.spawnOffset[i], end = tr.spawnOffset[i + 1];
    var emptyN = Math.max(1, (end - start) / 2);
    for (var k = start; k < end; k++) {
      var exp = tr.spExp[k];
      spawns.push({
        cell: tr.spCell[k], exp: exp, value: tr.spVal[k], nextDir: tr.spNext[k],
        prob: (exp === 1 ? 0.9 : 0.1) / emptyN
      });
    }
    var sc = tr.spawnCell[i];
    return {
      index: i,
      before: traceBefore(i),
      afterMove: traceAfterMove(i),
      after: traceAfter(i),
      dir: tr.dir[i],
      spawn: sc === 255 ? null : { cell: sc, exp: tr.spawnExp[i] },
      score: tr.scores[i],
      gain: tr.gains[i],
      maxExp: tr.maxExp[i],
      candVals: traceCandVals(i),
      depth: tr.depth[i],
      nodes: tr.nodes[i],
      ms: tr.ms[i],
      value: tr.value[i],
      spawns: spawns
    };
  }

  function computeHighlights(tr) {
    var n = tr.count;
    if (!n) return [];
    var set = {};
    function add(i) { if (i >= 0 && i < n) set[i] = 1; }
    add(0);
    var prevMax = 0, j;
    for (j = 0; j < 25; j++) if (tr.before[j] > prevMax) prevMax = tr.before[j];
    for (var i = 0; i < n; i++) {
      if (tr.maxExp[i] > prevMax) { add(i); prevMax = tr.maxExp[i]; }
    }
    var dangers = 0, lastDanger = -999;
    for (var d = 0; d < n; d++) {
      var empt = 0, off = d * 25;
      for (j = 0; j < 25; j++) if (!tr.after[off + j]) empt++;
      if (empt <= 3 && d - lastDanger > 28 && dangers < 3) {
        add(d); dangers++; lastDanger = d;
      }
    }
    var tail = Math.min(9, n);
    for (var t = n - tail; t < n; t++) add(t);
    var out = [];
    for (var q = 0; q < n; q++) if (set[q]) out.push(q);
    return out;
  }

  function computeMarkers(tr) {
    var n = tr.count, out = [], j;
    var prevMax = 0;
    for (j = 0; j < 25; j++) if (tr.before[j] > prevMax) prevMax = tr.before[j];
    for (var i = 0; i < n; i++) {
      if (tr.maxExp[i] > prevMax) {
        out.push({ i: i, type: 'max', label: '\u7b2c ' + (i + 1) + ' \u6b65 \u00b7 \u65b0\u6700\u5927\u65b9\u5757 ' + G.formatTile(tr.maxExp[i]).main });
        prevMax = tr.maxExp[i];
      }
    }
    var dangers = 0;
    for (var d = 0; d < n && dangers < 8; d++) {
      var empt = 0, off = d * 25;
      for (j = 0; j < 25; j++) if (!tr.after[off + j]) empt++;
      if (empt <= 3) {
        out.push({ i: d, type: 'danger', label: '\u7b2c ' + (d + 1) + ' \u6b65 \u00b7 \u4ec5\u4f59 ' + empt + ' \u4e2a\u7a7a\u683c' });
        dangers++;
      }
    }
    return out;
  }

  function renderTimelineMarkers() {
    if (!replay) { els.timelineMarkers.innerHTML = ''; return; }
    var n = Math.max(1, replay.n);
    var html = '';
    for (var i = 0; i < replay.highlights.length; i++) {
      var pct = ((replay.highlights[i] + 1) / n * 100).toFixed(2);
      html += '<span class="tl-marker hl" style="left:' + pct + '%"></span>';
    }
    for (var k = 0; k < replay.markers.length; k++) {
      var m = replay.markers[k];
      var p = ((m.i + 1) / n * 100).toFixed(2);
      html += '<span class="tl-marker' + (m.type === 'danger' ? ' danger' : '') + '" style="left:' + p + '%" title="' + esc(m.label) + '"></span>';
    }
    els.timelineMarkers.innerHTML = html;
  }

  function updateSpeedUI(speed) {
    var btns = els.speedGroup.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', Number(btns[i].dataset.speed) === speed);
    }
  }

  function tlStepText() {
    if (!replay) return '\u7b2c 0 / 0 \u6b65';
    if (replay.current >= replay.n) return '\u5df2\u8d70 ' + replay.n + ' / ' + replay.n + ' \u6b65 \u00b7 \u7ec8\u5c40';
    if (replay.mode === 'highlight') {
      var hi = replay.highlights.indexOf(replay.current);
      return '\u5df2\u8d70 ' + replay.current + ' / ' + replay.n + ' \u6b65 \u00b7 \u7cbe\u5f69 ' +
        (hi >= 0 ? hi + 1 : '\u2014') + '/' + replay.highlights.length;
    }
    return '\u5df2\u8d70 ' + replay.current + ' / ' + replay.n + ' \u6b65 \u00b7 \u5b8c\u6574\u5bf9\u5c40';
  }

  function updateReplayControls() {
    var on = phase === 'replaying' && !!replay;
    els.btnReplayPlay.disabled = !on;
    els.timeline.disabled = !on;
    els.btnHighlight.disabled = !on;
    els.btnFull.disabled = !on;
    if (!on) {
      els.btnReplayPlay.textContent = '\u25b6';
      els.btnStepPrev.disabled = true;
      els.btnStepNext.disabled = true;
      return;
    }
    els.btnReplayPlay.textContent = replay.playing ? '\u23f8' : '\u25b6';
    els.btnStepPrev.disabled = replay.current <= 0;
    els.btnStepNext.disabled = replay.current >= replay.n;
    els.btnHighlight.classList.toggle('active', replay.mode === 'highlight');
    els.btnFull.classList.toggle('active', replay.mode === 'full');
    els.timeline.max = String(replay.n);
    els.timeline.value = String(replay.current);
    els.tlStep.textContent = tlStepText();
  }

  // ---------- replay playback ----------
  function cancelReplayTimers() {
    if (!replay) return;
    replay.token++;
    for (var i = 0; i < replay.timers.length; i++) clearTimeout(replay.timers[i]);
    replay.timers = [];
  }
  function later(ms, fn) {
    if (!replay) return 0;
    var token = replay.token;
    var id = setTimeout(function () {
      if (!replay) return;
      var idx = replay.timers.indexOf(id);
      if (idx >= 0) replay.timers.splice(idx, 1);
      if (replay.token === token) fn();
    }, Math.max(0, ms));
    replay.timers.push(id);
    return id;
  }
  function stopPlayback() {
    if (!replay) return;
    cancelReplayTimers();
    replay.playing = false;
    replay.phase = 'idle';
  }
  function nextHighlightAfter(cur) {
    for (var i = 0; i < replay.highlights.length; i++) {
      if (replay.highlights[i] > cur) return replay.highlights[i];
    }
    return replay.n;
  }
  function prevHighlightBefore(cur) {
    var best = 0;
    for (var i = 0; i < replay.highlights.length; i++) {
      if (replay.highlights[i] < cur) best = replay.highlights[i];
    }
    return best;
  }
  function seekReplay(index) {
    if (!replay) return;
    stopPlayback();
    replay.current = clamp(index, 0, replay.n);
    replay.preview = null;
    replay.selectedDir = null;
    replay.selectedSpawn = null;
    replay.phase = 'idle';
    renderReplayView();
  }
  function startPlayback() {
    if (!replay || phase !== 'replaying') return;
    cancelReplayTimers();
    if (replay.current >= replay.n) {
      replay.current = replay.mode === 'highlight' ? (replay.highlights.length ? replay.highlights[0] : 0) : 0;
      replay.preview = null;
      replay.selectedDir = null;
      replay.selectedSpawn = null;
      renderReplayView();
    }
    replay.playing = true;
    var token = replay.token;
    runPlayback(token);
  }
  function runPlayback(token) {
    if (!replay || phase !== 'replaying' || !replay.playing || replay.token !== token) return;
    if (replay.current >= replay.n) {
      replay.playing = false;
      renderReplayView();
      return;
    }
    var rec = traceRecord(replay.current);
    replay.preview = null;
    replay.selectedDir = rec.dir;
    replay.selectedSpawn = null;
    replay.phase = 'think';
    renderReplayView();
    var stepMs = BASE_STEP_MS / replay.speed;
    var thinkMs = Math.max(70, stepMs * 0.44);
    var moveMs = Math.max(90, stepMs * 0.56);
    later(thinkMs, function () {
      if (!replay || replay.token !== token || !replay.playing) return;
      replay.phase = 'move';
      animateCurrentMove(moveMs, token, function () {
        if (!replay || replay.token !== token || !replay.playing) return;
        advanceAfterMove(token);
      });
    });
  }
  function animateCurrentMove(moveMs, token, done) {
    if (!replay || replay.token !== token) return;
    var rec = traceRecord(replay.current);
    var mv = G.move(rec.before, rec.dir, true);
    var slideMs = Math.max(50, Math.round(moveMs * 0.64));
    var popMs = Math.max(50, moveMs - slideMs);
    els.board.style.setProperty('--slide-ms', slideMs + 'ms');
    els.board.style.setProperty('--pop-ms', popMs + 'ms');
    renderBoard(rec.before);
    var destByFrom = {};
    for (var i = 0; i < mv.transitions.length; i++) destByFrom[mv.transitions[i].from] = mv.transitions[i].to;
    void els.tileLayer.offsetWidth;
    var tiles = els.tileLayer.children;
    for (var t = 0; t < tiles.length; t++) {
      var el = tiles[t];
      var from = Number(el.dataset.from);
      var to = destByFrom[from];
      if (to == null) continue;
      el.classList.add('sliding');
      el.style.transform = 'translate(' + cellXY(to).x.toFixed(2) + 'px,' + cellXY(to).y.toFixed(2) + 'px)';
    }
    later(slideMs, function () {
      if (!replay || replay.token !== token) return;
      var popCells = {};
      for (var k = 0; k < mv.transitions.length; k++) {
        if (mv.transitions[k].merged) popCells[mv.transitions[k].to] = true;
      }
      renderBoard(rec.after, {
        popCells: popCells,
        spawnCell: rec.spawn && rec.spawn.cell >= 0 ? rec.spawn.cell : -1,
        ghostCell: -1
      });
      later(popMs, function () {
        if (!replay || replay.token !== token) return;
        done();
      });
    });
  }
  function advanceAfterMove(token) {
    if (!replay || replay.token !== token || !replay.playing) return;
    var old = replay.current;
    var next = replay.mode === 'highlight' ? nextHighlightAfter(old) : Math.min(replay.n, old + 1);
    replay.current = next;
    replay.phase = 'idle';
    replay.preview = null;
    replay.selectedDir = null;
    replay.selectedSpawn = null;
    if (next > old + 1 && next < replay.n) showToast('\u8df3\u8f6c\u81f3\u7b2c ' + (next + 1) + ' \u6b65\u7684\u7cbe\u5f69\u7247\u6bb5');
    if (next >= replay.n) replay.playing = false;
    renderReplayView();
    if (replay.playing) runPlayback(token);
  }

  function renderReplayView() {
    if (!replay) { updateReplayControls(); return; }
    var cur = replay.current, n = replay.n;
    if (cur >= n) {
      var fb = n > 0 ? traceAfter(n - 1) : (lastSnapshot ? lastSnapshot.board : G.createBoard());
      var fMax = n > 0 ? replay.trace.maxExp[n - 1] : G.maxExp(fb);
      var fScore = n > 0 ? replay.trace.scores[n - 1] : '0';
      clearOverlay();
      renderBoard(fb);
      setStats(fScore, fMax, n, replay.speed + '\u00d7', '\u6162\u653e');
      setStatus('replay', '\u672c\u5c40\u7ed3\u675f \u00b7 \u53ef\u62d6\u52a8\u65f6\u95f4\u8f74\u6216\u5207\u6362\u5b8c\u6574\u5bf9\u5c40');
      var fEval = null;
      if (n > 0 && replay.trace.evalMode === 2 && replay.trace.candEval) {
        var lr = n - 1;
        var lb = lr * 16 + replay.trace.dir[lr] * 4;
        fEval = {
          learned: true,
          total: replay.trace.candEval[lb],
          learnRows: replay.trace.candEval[lb + 1],
          learnCols: replay.trace.candEval[lb + 2],
          learnBlocks: replay.trace.candEval[lb + 3]
        };
      }
      showFinalPanel(fb, fMax, n, fScore, fEval);
      updateReplayControls();
      return;
    }
    var rec = traceRecord(cur);
    var viewBoard = rec.before;
    var ghostCell = -1;
    if (replay.preview) {
      if (replay.preview.type === 'candidate') {
        viewBoard = G.move(rec.before, replay.preview.dir, false).board;
      } else if (replay.preview.type === 'spawn') {
        viewBoard = G.move(rec.before, rec.dir, false).board.slice();
        viewBoard[replay.preview.cell] = replay.preview.exp;
        ghostCell = replay.preview.cell;
      }
    }
    renderBoard(viewBoard, { ghostCell: ghostCell });
    var selDir = replay.selectedDir != null ? replay.selectedDir : rec.dir;
    renderOverlays(rec, selDir, replay.preview);
    setStats(getScoreBefore(cur), getMaxBefore(cur), cur, replay.speed + '\u00d7', '\u6162\u653e');
    setStatus('replay', replay.playing ? '\u6162\u653e\u590d\u76d8\u4e2d \u00b7 \u7b2c ' + (cur + 1) + ' \u6b65' : '\u6162\u653e\u590d\u76d8 \u00b7 \u5df2\u8d70 ' + cur + ' / ' + n + ' \u6b65');
    showReplayThinking(rec, replay.preview, selDir, replay.selectedSpawn);
    updateReplayControls();
  }

  function clearReplay() {
    if (replay) {
      cancelReplayTimers();
      replay.playing = false;
    }
    replay = null;
    els.timelineMarkers.innerHTML = '';
    els.timeline.max = '0';
    els.timeline.value = '0';
    els.tlStep.textContent = '\u7b2c 0 / 0 \u6b65';
  }

  function startReplay(trace, snap, reason) {
    clearReplay();
    phase = 'replaying';
    replay = {
      trace: trace,
      n: trace.count,
      highlights: [],
      markers: [],
      mode: 'highlight',
      speed: 0.5,
      current: 0,
      playing: false,
      phase: 'idle',
      token: 0,
      timers: [],
      preview: null,
      selectedDir: null,
      selectedSpawn: null,
      initialMax: 0
    };
    replay.initialMax = trace.count ? getInitialMax() : 0;
    replay.highlights = computeHighlights(trace);
    replay.markers = computeMarkers(trace);
    replay.current = replay.highlights.length ? replay.highlights[0] : 0;
    updateSpeedUI(0.5);
    renderTimelineMarkers();
    updateTopUI();
    var maxLabel = snap && snap.maxTile && snap.maxTile.main ? snap.maxTile.main : (snap && snap.maxExp ? G.formatTile(snap.maxExp).main : '\u2014');
    setStatus('replay', '\u6781\u901f\u5bf9\u5c40\u7ed3\u675f \u00b7 \u6700\u5927\u65b9\u5757 ' + maxLabel + ' \u00b7 \u6b63\u5728\u51c6\u5907\u6162\u653e\u590d\u76d8');
    if (reason === 'stopped') showToast('\u5df2\u8fdb\u5165\u5f53\u524d\u8fdb\u5ea6\u7684\u6162\u653e\u590d\u76d8');
    else showToast('\u6781\u901f\u5bf9\u5c40\u7ed3\u675f\uff0c\u81ea\u52a8\u8fdb\u5165\u6162\u653e\u590d\u76d8');
    renderReplayView();
    later(650, function () {
      if (replay && phase === 'replaying' && !replay.playing) startPlayback();
    });
  }

  function onCandidateClick(dir) {
    if (phase !== 'replaying' || !replay || replay.current >= replay.n) return;
    stopPlayback();
    var rec = traceRecord(replay.current);
    replay.selectedDir = dir;
    replay.selectedSpawn = null;
    replay.preview = dir === rec.dir ? null : { type: 'candidate', dir: dir };
    renderReplayView();
  }
  function onSpawnClick(cell, exp) {
    if (phase !== 'replaying' || !replay || replay.current >= replay.n) return;
    stopPlayback();
    var rec = traceRecord(replay.current);
    replay.selectedDir = rec.dir;
    replay.selectedSpawn = { cell: cell, exp: exp };
    replay.preview = { type: 'spawn', cell: cell, exp: exp };
    renderReplayView();
  }
  function resetPreview() {
    if (!replay || replay.current >= replay.n) return;
    stopPlayback();
    var rec = traceRecord(replay.current);
    replay.preview = null;
    replay.selectedSpawn = null;
    replay.selectedDir = rec.dir;
    renderReplayView();
  }

  // ---------- live mode / worker ----------
  function renderLiveSnapshot(snap) {
    if (!snap) return;
    lastSnapshot = snap;
    els.seedLabel.textContent = seedLabelText(snap.seed);
    if (phase === 'manual' || phase === 'replaying') return;
    setStats(snap.score, snap.maxExp, snap.moves, snap.movesPerSec, '\u6b65/\u79d2');
    clearOverlay();
    renderBoard(snap.board);
    if (phase === 'running') {
      setStatus('running', '\u6781\u901f\u8fd0\u884c\u4e2d \u00b7 \u7b2c ' + snap.moves + ' \u6b65');
      showLiveThinking(snap.lastThink, snap.moves);
    } else if (phase === 'paused') {
      setStatus('paused', '\u5df2\u6682\u505c \u00b7 \u7b2c ' + snap.moves + ' \u6b65');
      showLiveThinking(snap.lastThink, snap.moves);
    } else {
      setStatus('', snap.moves > 0 ? '\u51c6\u5907\u7ee7\u7eed' : '\u51c6\u5907\u5f00\u59cb');
      resetPanel();
    }
    updateTopUI();
  }

  function onWorkerMessage(e) {
    var msg = e.data || {};
    if (msg.type === 'snapshot') {
      if (phase === 'manual' || phase === 'replaying') return;
      renderLiveSnapshot(msg.snapshot);
    } else if (msg.type === 'ended') {
      if (phase !== 'running' && phase !== 'paused') return;
      lastSnapshot = msg.snapshot;
      els.seedLabel.textContent = seedLabelText(msg.snapshot.seed);
      startReplay(msg.trace, msg.snapshot, msg.reason);
    }
  }

  function createFallbackWorker(src) {
    var api = { onmessage: null, onerror: null, postMessage: null, terminate: function () {} };
    var scope = {
      onmessage: null,
      postMessage: function (data) {
        setTimeout(function () { if (api.onmessage) api.onmessage({ data: data }); }, 0);
      }
    };
    scope.self = scope;
    (new Function('self', src))(scope);
    api.postMessage = function (msg) {
      setTimeout(function () { if (scope.onmessage) scope.onmessage({ data: msg }); }, 0);
    };
    return api;
  }

  function switchToFallback(message) {
    if (fallbackTried) return;
    fallbackTried = true;
    clearTimeout(bootTimer);
    try {
      if (worker && worker.terminate) worker.terminate();
      workerGen++;
      attachWorker(createFallbackWorker(workerSrc), true);
      worker.postMessage({ type: 'newGame', preset: preset, seed: parseSeed() });
      if (message) showToast(message, 3200);
    } catch (err) {
      showToast('\u65e0\u6cd5\u542f\u52a8\u6a21\u62df\u5668\uff1a' + (err.message || '\u672a\u77e5\u9519\u8bef'), 4000);
    }
  }

  function decodeTrace(buf) {
    var dv = new DataView(buf);
    var magic = new TextDecoder('utf-8').decode(new Uint8Array(buf, 0, 8));
    var v2 = magic === 'G2048T02';
    if (magic !== 'G2048T01' && !v2) throw new Error('bad trace format');
    var off = 8;
    var count = dv.getUint32(off, true); off += 4;
    var totalSpawns = dv.getUint32(off, true); off += 4;
    var evalMode = 1;
    if (v2) {
      evalMode = dv.getUint8(off);
      off += 4;
    }
    function align4() { off = (off + 3) & ~3; }
    function take(Ctor, len) {
      if (!len) return new Ctor(0);
      var arr = new Ctor(buf, off, len);
      off += len * Ctor.BYTES_PER_ELEMENT;
      return arr;
    }
    align4(); var before = take(Uint16Array, count * 25);
    align4(); var afterMove = take(Uint16Array, count * 25);
    align4(); var after = take(Uint16Array, count * 25);
    align4();
    var dir = take(Uint8Array, count);
    var spawnCell = take(Uint8Array, count);
    var spawnExp = take(Uint8Array, count);
    var depth = take(Uint8Array, count);
    var maxExp = take(Uint16Array, count);
    align4(); var nodes = take(Uint32Array, count);
    var ms = take(Float32Array, count);
    var value = take(Float32Array, count);
    var cand = take(Float32Array, count * 4);
    var candEval = v2 ? take(Float32Array, count * 16) : null;
    var spawnOffset = take(Uint32Array, count + 1);
    var spCell = take(Uint8Array, totalSpawns);
    var spExp = take(Uint8Array, totalSpawns);
    align4(); var spVal = take(Float32Array, totalSpawns);
    var spNext = take(Int8Array, totalSpawns);
    align4();
    var dec = new TextDecoder('utf-8');
    function readStrings(n) {
      var out = new Array(n);
      for (var i = 0; i < n; i++) {
        var len = dv.getUint32(off, true); off += 4;
        out[i] = dec.decode(new Uint8Array(buf, off, len));
        off += len;
      }
      return out;
    }
    var gains = readStrings(count);
    var scores = readStrings(count);
    return {
      count: count, before: before, afterMove: afterMove, after: after,
      dir: dir, spawnCell: spawnCell, spawnExp: spawnExp, depth: depth,
      maxExp: maxExp, nodes: nodes, ms: ms, value: value, cand: cand,
      evalMode: evalMode, candEval: candEval,
      spawnOffset: spawnOffset, spCell: spCell, spExp: spExp, spVal: spVal, spNext: spNext,
      gains: gains, scores: scores
    };
  }

  function createBackendClient() {
    var client = { onmessage: null, onerror: null, terminate: function () { try { es.close(); } catch (e) {} } };
    var es = new EventSource('/api/events');
    var errShown = false;
    es.addEventListener('snapshot', function (ev) {
      if (!client.onmessage) return;
      try {
        client.onmessage({ data: { type: 'snapshot', snapshot: JSON.parse(ev.data) } });
      } catch (e) { showToast('后端快照解析失败', 2600); }
    });
    es.addEventListener('ended', function (ev) {
      var meta;
      try { meta = JSON.parse(ev.data); } catch (e) { return; }
      fetch('/api/trace/' + encodeURIComponent(meta.traceId), { cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw new Error('trace ' + r.status); return r.arrayBuffer(); })
        .then(function (buf) {
          var trace = decodeTrace(buf);
          if (client.onmessage) client.onmessage({ data: { type: 'ended', reason: meta.reason, snapshot: meta.snapshot, trace: trace } });
        })
        .catch(function (err) { showToast('回放数据读取失败：' + (err && err.message ? err.message : err), 3200); });
    });
    es.onopen = function () { errShown = false; };
    es.onerror = function () {
      if (!errShown) { errShown = true; showToast('后端连接中断，正在重连…', 3000); }
    };
    var chain = Promise.resolve();
    client.postMessage = function (msg) {
      var body = JSON.stringify(msg);
      chain = chain.then(function () {
        return fetch('/api/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body });
      }).then(function (r) {
        if (!r.ok) throw new Error('cmd ' + r.status);
      }).catch(function (err) {
        showToast('后端命令发送失败：' + (err && err.message ? err.message : err), 3000);
      });
    };
    return client;
  }

  function setupTransport() {
    if (location.protocol === 'file:' || location.protocol === 'about:') {
      setupWorker();
      return;
    }
    fetch('/api/health', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('health ' + r.status);
      return r.json();
    }).then(function (j) {
      if (!j || j.backend !== 'go') throw new Error('not go backend');
      backendMode = true;
      learnAvailability(!!j.learned);
      fallbackTried = true;
      attachWorker(createBackendClient(), true);
      worker.onerror = function (err) {
        showToast('后端通信异常：' + (err && err.message ? err.message : err), 3000);
      };
      worker.postMessage({ type: 'newGame', preset: preset, seed: parseSeed() });
      showToast('已连接本机 Go 后端 · 多核加速', 2800);
    }).catch(function () {
      backendMode = false;
      setupWorker();
    });
  }

  function attachWorker(w, isFallback) {
    var gen = ++workerGen;
    worker = w;
    workerBooted = false;
    worker.onmessage = function (ev) {
      if (gen !== workerGen) return;
      workerBooted = true;
      clearTimeout(bootTimer);
      onWorkerMessage(ev);
    };
    worker.onerror = function (ev) {
      if (gen !== workerGen) return;
      switchToFallback('Worker \u542f\u52a8\u5931\u8d25\uff0c\u5df2\u5207\u6362\u4e3a\u4e3b\u7ebf\u7a0b\u6a21\u62df');
    };
    if (!isFallback) {
      clearTimeout(bootTimer);
      bootTimer = setTimeout(function () {
        if (gen === workerGen && !workerBooted && !fallbackTried) {
          switchToFallback('Worker \u54cd\u5e94\u8d85\u65f6\uff0c\u5df2\u5207\u6362\u4e3a\u4e3b\u7ebf\u7a0b\u6a21\u62df');
        }
      }, 1000);
    }
  }

  function setupWorker() {
    var b64 = (els.workerB64.textContent || '').trim();
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    workerSrc = new TextDecoder('utf-8').decode(bytes);
    if (location.protocol === 'file:') {
      // file:// pages have inconsistent Worker support across browsers; run inline.
      fallbackTried = true;
      attachWorker(createFallbackWorker(workerSrc), true);
    } else {
      try {
        var blob = new Blob([workerSrc], { type: 'text/javascript' });
        var url = URL.createObjectURL(blob);
        attachWorker(new Worker(url), false);
      } catch (err) {
        fallbackTried = true;
        attachWorker(createFallbackWorker(workerSrc), true);
        showToast('Worker \u4e0d\u53ef\u7528\uff0c\u5df2\u5207\u6362\u4e3a\u4e3b\u7ebf\u7a0b\u6a21\u62df', 3200);
      }
    }
    worker.postMessage({ type: 'newGame', preset: preset, seed: parseSeed() });
  }

  function startNewLive() {
    manual = null;
    clearReplay();
    phase = 'running';
    clearOverlay();
    resetPanel();
    var seed = parseSeed();
    worker.postMessage({ type: 'newGame', preset: preset, seed: seed });
    worker.postMessage({ type: 'start', preset: preset, seed: seed });
    setStatus('running', '\u6b63\u5728\u542f\u52a8\u6781\u901f\u5bf9\u5c40\u2026');
    updateTopUI();
    updateReplayControls();
    els.seedInput.blur();
  }

  function resetToNewGame() {
    manual = null;
    clearReplay();
    phase = 'idle';
    worker.postMessage({ type: 'newGame', preset: preset, seed: parseSeed() });
    clearOverlay();
    setStatus('', '\u51c6\u5907\u5f00\u59cb');
    resetPanel();
    setStats('0', 0, 0, 0, '\u6b65/\u79d2');
    updateTopUI();
    updateReplayControls();
  }

  // ---------- manual mode ----------
  function enterManual() {
    clearReplay();
    phase = 'manual';
    worker.postMessage({ type: 'pause' });
    var seed = parseSeed();
    if (seed === undefined) seed = randomSeed();
    var game = G.newGame(seed);
    manual = {
      board: game.board, rng: game.rng, score: 0n, moves: 0,
      maxExp: G.maxExp(game.board), seed: seed, ended: false
    };
    els.seedLabel.textContent = seedLabelText(seed);
    clearOverlay();
    renderBoard(manual.board);
    setStats('0', manual.maxExp, 0, 0, '\u624b\u52a8');
    setStatus('manual', '\u624b\u52a8\u8bd5\u73a9 \u00b7 \u65b9\u5411\u952e / WASD \u79fb\u52a8');
    showManualPanel();
    updateTopUI();
    updateReplayControls();
  }

  function exitManualToIdle() {
    manual = null;
    phase = 'idle';
    worker.postMessage({ type: 'newGame', preset: preset, seed: parseSeed() });
    clearOverlay();
    resetPanel();
    updateTopUI();
    updateReplayControls();
  }

  function handleManualMove(dir) {
    if (phase !== 'manual' || !manual || manual.ended) return;
    var res = G.applyMove(manual.board, dir, manual.rng);
    if (!res.moved) return;
    manual.board = res.board;
    manual.score += res.gained;
    manual.moves++;
    manual.maxExp = Math.max(manual.maxExp, G.maxExp(res.board));
    var popCells = {};
    for (var i = 0; i < res.transitions.length; i++) {
      if (res.transitions[i].merged) popCells[res.transitions[i].to] = true;
    }
    els.board.style.setProperty('--pop-ms', '170ms');
    renderBoard(manual.board, {
      popCells: popCells,
      spawnCell: res.spawn && res.spawn.cell >= 0 ? res.spawn.cell : -1
    });
    setStats(manual.score.toString(), manual.maxExp, manual.moves, 0, '\u624b\u52a8');
    if (!G.hasMoves(manual.board)) {
      manual.ended = true;
      setStatus('manual', '\u624b\u52a8\u5bf9\u5c40\u7ed3\u675f');
      showToast('\u624b\u52a8\u5bf9\u5c40\u7ed3\u675f');
    }
    showManualPanel();
  }

  // ---------- event bindings ----------
  function togglePlayButton() {
    if (!replay) return;
    if (replay.playing) {
      stopPlayback();
      renderReplayView();
    } else {
      startPlayback();
    }
  }

  function onTimelineInput() {
    if (!replay) return;
    stopPlayback();
    replay.mode = 'full';
    replay.current = clamp(Number(els.timeline.value) || 0, 0, replay.n);
    replay.preview = null;
    replay.selectedDir = null;
    replay.selectedSpawn = null;
    replay.phase = 'idle';
    renderReplayView();
  }

  function stepReplay(delta) {
    if (!replay) return;
    var target;
    if (replay.mode === 'highlight') {
      target = delta > 0 ? nextHighlightAfter(replay.current) : prevHighlightBefore(replay.current);
    } else {
      target = clamp(replay.current + delta, 0, replay.n);
    }
    seekReplay(target);
  }

  function switchReplayMode(mode) {
    if (!replay) return;
    stopPlayback();
    replay.mode = mode;
    replay.preview = null;
    replay.selectedDir = null;
    replay.selectedSpawn = null;
    if (mode === 'highlight' && replay.current < replay.n) {
      if (replay.highlights.indexOf(replay.current) < 0) {
        var found = null;
        for (var i = 0; i < replay.highlights.length; i++) {
          if (replay.highlights[i] >= replay.current) { found = replay.highlights[i]; break; }
        }
        if (found == null) found = replay.highlights.length ? replay.highlights[replay.highlights.length - 1] : 0;
        replay.current = found;
      }
      showToast('\u5df2\u5207\u6362\u4e3a\u7cbe\u5f69\u7247\u6bb5');
    }
    replay.phase = 'idle';
    renderReplayView();
  }

  function setReplaySpeed(speed) {
    updateSpeedUI(speed);
    if (!replay) return;
    replay.speed = speed;
    if (phase === 'replaying' && replay.playing) {
      cancelReplayTimers();
      var token = replay.token;
      replay.phase = 'think';
      runPlayback(token);
    } else if (phase === 'replaying') {
      renderReplayView();
    }
  }

  function bindEvents() {
    els.btnPrimary.addEventListener('click', function () {
      if (phase === 'running') {
        worker.postMessage({ type: 'pause' });
        phase = 'paused';
        setStatus('paused', '\u5df2\u6682\u505c' + (lastSnapshot ? ' \u00b7 \u7b2c ' + lastSnapshot.moves + ' \u6b65' : ''));
        if (lastSnapshot) showLiveThinking(lastSnapshot.lastThink, lastSnapshot.moves);
        updateTopUI();
      } else if (phase === 'paused') {
        worker.postMessage({ type: 'resume' });
        phase = 'running';
        setStatus('running', '\u6781\u901f\u8fd0\u884c\u4e2d');
        updateTopUI();
      } else {
        startNewLive();
      }
    });

    els.btnNew.addEventListener('click', resetToNewGame);

    els.btnManual.addEventListener('click', function () {
      if (phase === 'manual') exitManualToIdle();
      else enterManual();
    });

    els.presetGroup.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-preset]') : null;
      if (!btn) return;
      preset = btn.dataset.preset;
      var all = els.presetGroup.querySelectorAll('button');
      for (var i = 0; i < all.length; i++) all[i].classList.toggle('active', all[i].dataset.preset === preset);
      worker.postMessage({ type: 'setPreset', preset: preset });
      showToast('\u5df2\u5207\u6362\u4e3a\u201c' + PRESETS[preset].label + '\u201d\u6863\uff0c\u5b9e\u65f6\u751f\u6548');
    });

    els.seedInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && phase !== 'running' && phase !== 'paused' && phase !== 'manual') startNewLive();
    });

    els.btnReplayPlay.addEventListener('click', togglePlayButton);
    els.btnStepPrev.addEventListener('click', function () { stepReplay(-1); });
    els.btnStepNext.addEventListener('click', function () { stepReplay(1); });
    els.timeline.addEventListener('input', onTimelineInput);
    els.btnHighlight.addEventListener('click', function () { switchReplayMode('highlight'); });
    els.btnFull.addEventListener('click', function () { switchReplayMode('full'); });

    els.speedGroup.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('button[data-speed]') : null;
      if (!btn) return;
      setReplaySpeed(Number(btn.dataset.speed));
    });

    els.tabHeat.addEventListener('click', function () { setVizTab('heat'); });
    els.tabTree.addEventListener('click', function () { setVizTab('tree'); });

    els.candidates.addEventListener('click', function (e) {
      if (phase !== 'replaying') return;
      var el = e.target.closest ? e.target.closest('.cand') : null;
      if (!el || el.classList.contains('disabled')) return;
      onCandidateClick(Number(el.dataset.dir));
    });

    els.spawnHeat.addEventListener('click', function (e) {
      if (phase !== 'replaying') return;
      var btn = e.target.closest ? e.target.closest('.spawn-out') : null;
      if (!btn || btn.disabled) return;
      onSpawnClick(Number(btn.dataset.cell), Number(btn.dataset.exp));
    });

    els.tree.addEventListener('click', function (e) {
      if (phase !== 'replaying') return;
      var sp = e.target.closest ? e.target.closest('[data-spawn-cell]') : null;
      if (sp) { onSpawnClick(Number(sp.dataset.spawnCell), Number(sp.dataset.spawnExp)); return; }
      var mv = e.target.closest ? e.target.closest('[data-move-dir]') : null;
      if (mv) onCandidateClick(Number(mv.dataset.moveDir));
    });

    els.overlay.addEventListener('click', function (e) {
      if (phase !== 'replaying') return;
      var reset = e.target.closest ? e.target.closest('#preview-reset') : null;
      if (reset) { resetPreview(); return; }
      var btn = e.target.closest ? e.target.closest('.dir-pill') : null;
      if (btn) onCandidateClick(Number(btn.dataset.dir));
    });

    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
      if (phase === 'manual') {
        var map = {
          ArrowUp: 0, w: 0, W: 0, ArrowRight: 1, d: 1, D: 1,
          ArrowDown: 2, s: 2, S: 2, ArrowLeft: 3, a: 3, A: 3
        };
        if (Object.prototype.hasOwnProperty.call(map, e.key)) {
          e.preventDefault();
          handleManualMove(map[e.key]);
        }
        return;
      }
      if (phase === 'replaying' && e.key === ' ') {
        e.preventDefault();
        togglePlayButton();
      }
    });

    if (window.ResizeObserver) {
      var ro = new ResizeObserver(function () {
        if (phase === 'replaying' && replay) renderReplayView();
        else if (phase === 'manual' && manual) renderBoard(manual.board);
        else if (lastSnapshot) { clearOverlay(); renderBoard(lastSnapshot.board); }
      });
      ro.observe(els.board);
    }
  }

  // ---------- init ----------
  buildBoardBg();
  resetPanel();
  setStats('0', 0, 0, 0, '\u6b65/\u79d2');
  updateTopUI();
  updateReplayControls();
  bindEvents();
  var saved = null;
  try { saved = localStorage.getItem('g2048-preset'); } catch (e) { saved = null; }
  if (saved && PRESETS[saved]) {
    preset = saved;
    var pbtns = els.presetGroup.querySelectorAll('button');
    for (var pi = 0; pi < pbtns.length; pi++) pbtns[pi].classList.toggle('active', pbtns[pi].dataset.preset === preset);
  }
  try {
    els.presetGroup.addEventListener('click', function () { try { localStorage.setItem('g2048-preset', preset); } catch (e) {} });
  } catch (e) {}
  setupTransport();
})();

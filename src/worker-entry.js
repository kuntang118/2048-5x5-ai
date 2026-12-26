/* Web Worker: runs continuous 5x5 AI games and records compact replay traces. */
(function () {
  'use strict';
  var G = self.G2048;
  var NEG = -1e9;

  var PRESETS = {
    lightning: { budgetMs: 1, maxDepth: 3 },
    balanced: { budgetMs: 4, maxDepth: 4 },
    deep: { budgetMs: 12, maxDepth: 5 },
    learned: { budgetMs: 12, maxDepth: 5 }
  };

  var now = (typeof performance !== 'undefined' && performance.now)
    ? function () { return performance.now(); }
    : function () { return Date.now(); };

  var state = null;
  var running = false;
  var loopScheduled = false;
  var activeStart = 0;
  var activeMs = 0;
  var lastSnapshotSent = 0;

  function randomSeed() {
    return ((Math.random() * 0xffffffff) >>> 0) || 1;
  }

  function createState(seed, preset) {
    var p = PRESETS[preset] ? preset : 'lightning';
    var s = (seed === undefined || seed === null || seed === '') ? randomSeed() : (Number(seed) >>> 0);
    var game = G.newGame(s);
    return {
      board: game.board,
      rng: game.rng,
      score: 0n,
      moves: 0,
      maxExp: G.maxExp(game.board),
      seed: s,
      preset: p,
      ended: false,
      sentTrace: false,
      records: [],
      lastThink: null
    };
  }

  function currentElapsed() {
    return activeMs + (activeStart ? now() - activeStart : 0);
  }

  function resumeClock() {
    if (!activeStart) activeStart = now();
  }

  function pauseClock() {
    if (activeStart) {
      activeMs += now() - activeStart;
      activeStart = 0;
    }
  }

  function compactThink(dec) {
    var tr = dec.trace || {};
    var src = tr.candidates || dec.candidates || [];
    var cand = [];
    for (var i = 0; i < src.length; i++) {
      cand.push({
        dir: src[i].dir,
        value: src[i].value,
        gain: src[i].gain || '0'
      });
    }
    return {
      dir: dec.dir,
      value: dec.value,
      depth: tr.depth != null ? tr.depth : (dec.depth || 0),
      nodes: tr.nodes != null ? tr.nodes : (dec.nodes || 0),
      elapsedMs: tr.elapsedMs != null ? tr.elapsedMs : (dec.searchMs || 0),
      nps: tr.nps || 0,
      candidates: cand,
      eval: tr.eval || null,
      emptyCount: tr.emptyCount != null ? tr.emptyCount : null
    };
  }

  function snapshot() {
    if (!state) return null;
    var el = currentElapsed();
    return {
      running: running,
      ended: state.ended,
      seed: state.seed,
      preset: state.preset,
      board: state.board.slice(),
      score: state.score.toString(),
      moves: state.moves,
      maxExp: state.maxExp,
      maxTile: G.formatTile(state.maxExp),
      elapsedMs: Math.round(el),
      movesPerSec: el > 0 ? Math.round(state.moves / (el / 1000)) : 0,
      lastThink: state.lastThink
    };
  }

  function postSnapshot() {
    var s = snapshot();
    if (s) {
      lastSnapshotSent = now();
      self.postMessage({ type: 'snapshot', snapshot: s });
    }
  }
  function maybeSnapshot() {
    if (now() - lastSnapshotSent >= 42) postSnapshot();
  }

  function packTrace(records) {
    var n = records.length;
    var before = new Uint16Array(n * 25);
    var afterMove = new Uint16Array(n * 25);
    var after = new Uint16Array(n * 25);
    var dirs = new Uint8Array(n);
    var spawnCell = new Uint8Array(n);
    var spawnExp = new Uint8Array(n);
    var depth = new Uint8Array(n);
    var maxExp = new Uint16Array(n);
    var nodes = new Uint32Array(n);
    var ms = new Float32Array(n);
    var value = new Float32Array(n);
    var cand = new Float32Array(n * 4);
    var spawnOffset = new Uint32Array(n + 1);
    var gains = new Array(n);
    var scores = new Array(n);
    var totalSpawns = 0, i, j;
    for (i = 0; i < n; i++) totalSpawns += records[i].spawns.length / 4;
    var spCell = new Uint8Array(totalSpawns);
    var spExp = new Uint8Array(totalSpawns);
    var spVal = new Float32Array(totalSpawns);
    var spNext = new Int8Array(totalSpawns);
    var si = 0;
    for (i = 0; i < n; i++) {
      var r = records[i];
      for (j = 0; j < 25; j++) {
        before[i * 25 + j] = r.before[j];
        afterMove[i * 25 + j] = r.afterMove[j];
        after[i * 25 + j] = r.after[j];
      }
      dirs[i] = r.dir;
      spawnCell[i] = r.spawn && r.spawn.cell >= 0 ? r.spawn.cell : 255;
      spawnExp[i] = r.spawn ? r.spawn.exp : 0;
      depth[i] = r.depth;
      maxExp[i] = r.maxExp;
      nodes[i] = r.nodes;
      ms[i] = r.ms;
      value[i] = r.value;
      for (j = 0; j < 4; j++) cand[i * 4 + j] = r.candVals[j];
      gains[i] = r.gained;
      scores[i] = r.score;
      spawnOffset[i] = si;
      for (j = 0; j < r.spawns.length; j += 4) {
        spCell[si] = r.spawns[j];
        spExp[si] = r.spawns[j + 1];
        spVal[si] = r.spawns[j + 2];
        spNext[si] = r.spawns[j + 3];
        si++;
      }
    }
    spawnOffset[n] = si;
    return {
      count: n, before: before, afterMove: afterMove, after: after,
      dir: dirs, spawnCell: spawnCell, spawnExp: spawnExp, depth: depth,
      maxExp: maxExp, nodes: nodes, ms: ms, value: value, cand: cand,
      spawnOffset: spawnOffset, spCell: spCell, spExp: spExp, spVal: spVal, spNext: spNext,
      gains: gains, scores: scores
    };
  }

  function transferList(trace) {
    return [
      trace.before.buffer, trace.afterMove.buffer, trace.after.buffer,
      trace.dir.buffer, trace.spawnCell.buffer, trace.spawnExp.buffer,
      trace.depth.buffer, trace.maxExp.buffer, trace.nodes.buffer,
      trace.ms.buffer, trace.value.buffer, trace.cand.buffer,
      trace.spawnOffset.buffer, trace.spCell.buffer, trace.spExp.buffer,
      trace.spVal.buffer, trace.spNext.buffer
    ];
  }

  function finishTrace(reason) {
    if (!state || state.sentTrace) return;
    state.sentTrace = true;
    running = false;
    pauseClock();
    var tr = packTrace(state.records);
    state.records = [];
    var snap = snapshot();
    snap.movesPerSec = currentElapsed() > 0 ? Math.round(state.moves / (currentElapsed() / 1000)) : 0;
    self.postMessage({ type: 'ended', reason: reason, snapshot: snap, trace: tr }, transferList(tr));
  }

  function step() {
    if (!state || state.ended) return;
    if (!G.hasMoves(state.board)) {
      state.ended = true;
      return;
    }
    var p = PRESETS[state.preset] || PRESETS.lightning;
    var before = state.board;
    var dec = G.AI.chooseMove(before, {
      budgetMs: p.budgetMs, maxDepth: p.maxDepth, trace: true
    });
    if (!dec || dec.dir < 0) {
      state.ended = true;
      return;
    }
    var mv = G.move(before, dec.dir, false);
    var res = G.applyMove(before, dec.dir, state.rng);
    if (!res.moved) {
      state.ended = true;
      return;
    }
    var tr = dec.trace || {};
    var candVals = [NEG, NEG, NEG, NEG];
    var src = tr.candidates || dec.candidates || [];
    for (var i = 0; i < src.length; i++) {
      if (src[i].dir >= 0 && src[i].dir < 4) candVals[src[i].dir] = src[i].value;
    }
    var spawns = [];
    var sp = tr.spawns || [];
    for (var k = 0; k < sp.length; k++) {
      spawns.push(sp[k].cell, sp[k].exp, sp[k].value, sp[k].nextDir);
    }
    var rec = {
      before: before,
      afterMove: mv.board,
      after: res.board,
      dir: dec.dir,
      spawn: res.spawn,
      gained: res.gained.toString(),
      score: (state.score + res.gained).toString(),
      maxExp: Math.max(state.maxExp, G.maxExp(res.board)),
      candVals: candVals,
      depth: tr.depth != null ? tr.depth : (dec.depth || 0),
      nodes: tr.nodes != null ? tr.nodes : (dec.nodes || 0),
      ms: tr.elapsedMs != null ? tr.elapsedMs : (dec.searchMs || 0),
      value: dec.value,
      spawns: spawns
    };
    state.records.push(rec);
    state.board = res.board;
    state.score += res.gained;
    state.moves++;
    state.maxExp = rec.maxExp;
    state.lastThink = compactThink(dec);
    if (!G.hasMoves(state.board)) state.ended = true;
  }

  function schedule() {
    if (loopScheduled) return;
    loopScheduled = true;
    setTimeout(tick, 0);
  }

  function tick() {
    loopScheduled = false;
    if (!running || !state || state.ended) return;
    resumeClock();
    var chunkEnd = now() + 20;
    while (running && state && !state.ended && now() < chunkEnd) {
      step();
    }
    maybeSnapshot();
    if (state && state.ended) {
      finishTrace('gameover');
    } else if (running) {
      schedule();
    }
  }

  self.onmessage = function (e) {
    var msg = e.data || {};
    if (msg.type === 'newGame') {
      running = false;
      activeStart = 0;
      activeMs = 0;
      state = createState(msg.seed, msg.preset);
      postSnapshot();
      return;
    }
    if (msg.type === 'start') {
      if (!state || state.ended || state.sentTrace) {
        activeMs = 0;
        activeStart = 0;
        state = createState(msg.seed, msg.preset);
      }
      if (msg.preset && PRESETS[msg.preset]) state.preset = msg.preset;
      if (state.ended) return;
      running = true;
      resumeClock();
      postSnapshot();
      schedule();
      return;
    }
    if (msg.type === 'pause') {
      running = false;
      pauseClock();
      postSnapshot();
      return;
    }
    if (msg.type === 'resume') {
      if (!state || state.ended || state.sentTrace) return;
      running = true;
      resumeClock();
      postSnapshot();
      schedule();
      return;
    }
    if (msg.type === 'setPreset') {
      if (state && PRESETS[msg.preset]) state.preset = msg.preset;
      return;
    }
    if (msg.type === 'stop') {
      if (state && !state.sentTrace) {
        if (state.records.length) finishTrace('stopped');
        else {
          running = false;
          pauseClock();
          postSnapshot();
        }
      }
      return;
    }
  };
})();

/* Expectimax AI for 5x5 2048. Search uses 5x5 rows packed as 5 x 6-bit cells. */
(function (root) {
  'use strict';
  var G = root.G2048;
  var N = 5;
  var ROW_MASK = 63;
  var ABORT = {};

  var now = (typeof performance !== 'undefined' && performance.now)
    ? function () { return performance.now(); }
    : function () { return Date.now(); };

  // ---------- row / board transforms (packed rows) ----------
  var CACHE_BITS = 18;
  var CACHE_SIZE = 1 << CACHE_BITS;
  var CACHE_MASK = CACHE_SIZE - 1;
  var cKL = new Int32Array(CACHE_SIZE).fill(-1);
  var cVL = new Int32Array(CACHE_SIZE);
  var cKR = new Int32Array(CACHE_SIZE).fill(-1);
  var cVR = new Int32Array(CACHE_SIZE);

  function calcSlideLeft(row) {
    var out = 0, pos = 0, prev = 0, prevPos = -1, i, e;
    for (i = 0; i < 5; i++) {
      e = (row >>> (6 * i)) & ROW_MASK;
      if (!e) continue;
      if (prev && prev === e && e < 63) {
        out = (out & ~(63 << (6 * prevPos))) | ((e + 1) << (6 * prevPos));
        prev = 0;
        prevPos = -1;
      } else {
        out |= e << (6 * pos);
        prev = e === 63 ? 0 : e;
        prevPos = pos;
        pos++;
      }
    }
    return out >>> 0;
  }

  function calcSlideRight(row) {
    var out = 0, pos = 4, prev = 0, prevPos = -1, i, e;
    for (i = 4; i >= 0; i--) {
      e = (row >>> (6 * i)) & ROW_MASK;
      if (!e) continue;
      if (prev && prev === e && e < 63) {
        out = (out & ~(63 << (6 * prevPos))) | ((e + 1) << (6 * prevPos));
        prev = 0;
        prevPos = -1;
      } else {
        out |= e << (6 * pos);
        prev = e === 63 ? 0 : e;
        prevPos = pos;
        pos--;
      }
    }
    return out >>> 0;
  }

  function slideLeft(row) {
    var h = Math.imul(row, 2654435761) >>> (32 - CACHE_BITS);
    if (cKL[h] === row) return cVL[h];
    var v = calcSlideLeft(row);
    cKL[h] = row;
    cVL[h] = v;
    return v;
  }

  function slideRight(row) {
    var h = Math.imul(row, 2654435761) >>> (32 - CACHE_BITS);
    if (cKR[h] === row) return cVR[h];
    var v = calcSlideRight(row);
    cKR[h] = row;
    cVR[h] = v;
    return v;
  }

  var transBuf = [0, 0, 0, 0, 0];
  function transposeInto(src, dst) {
    for (var c = 0; c < 5; c++) {
      var sh = 6 * c;
      dst[c] = (((src[0] >>> sh) & 63) |
        (((src[1] >>> sh) & 63) << 6) |
        (((src[2] >>> sh) & 63) << 12) |
        (((src[3] >>> sh) & 63) << 18) |
        (((src[4] >>> sh) & 63) << 24)) >>> 0;
    }
  }

  // dirs: 0=up, 1=right, 2=down, 3=left. Writes out; returns whether anything moved.
  function moveInto(rows, dir, out) {
    var a = rows[0], b = rows[1], c = rows[2], d = rows[3], e = rows[4], i;
    if (dir === 3) {
      out[0] = slideLeft(a); out[1] = slideLeft(b); out[2] = slideLeft(c);
      out[3] = slideLeft(d); out[4] = slideLeft(e);
    } else if (dir === 1) {
      out[0] = slideRight(a); out[1] = slideRight(b); out[2] = slideRight(c);
      out[3] = slideRight(d); out[4] = slideRight(e);
    } else {
      transposeInto(rows, transBuf);
      if (dir === 0) {
        for (i = 0; i < 5; i++) transBuf[i] = slideLeft(transBuf[i]);
      } else {
        for (i = 0; i < 5; i++) transBuf[i] = slideRight(transBuf[i]);
      }
      transposeInto(transBuf, out);
    }
    return out[0] !== a || out[1] !== b || out[2] !== c || out[3] !== d || out[4] !== e;
  }

  function packInto(board, rows) {
    for (var r = 0; r < 5; r++) {
      var v = 0;
      for (var c = 0; c < 5; c++) {
        var e = board[r * 5 + c] || 0;
        if (e > 63) e = 63;
        v |= e << (6 * c);
      }
      rows[r] = v >>> 0;
    }
  }

  function packBoard(board) {
    var rows = [0, 0, 0, 0, 0];
    packInto(board, rows);
    return rows;
  }

  function canPack(board) {
    for (var i = 0; i < 25; i++) if (board[i] > 60) return false;
    return true;
  }

  // ---------- heuristic ----------
  var SNAKE_PATHS = [];
  (function buildSnakes() {
    var base = [];
    for (var r = 0; r < 5; r++) {
      for (var k = 0; k < 5; k++) {
        var c = (r & 1) ? 4 - k : k;
        base.push(r * 5 + c);
      }
    }
    function rot(idx, times) {
      var r = Math.floor(idx / 5), c = idx % 5, t;
      for (t = 0; t < times; t++) { var nr = c; var nc = 4 - r; r = nr; c = nc; }
      return r * 5 + c;
    }
    for (var t = 0; t < 4; t++) {
      var p = [];
      for (var i = 0; i < 25; i++) p.push(rot(base[i], t));
      SNAKE_PATHS.push(p);
    }
  })();

  var SNAKE_W = new Float64Array(25);
  (function buildWeights() {
    var sum = 0, i;
    for (i = 0; i < 25; i++) { SNAKE_W[i] = Math.pow(0.9, i); sum += SNAKE_W[i]; }
    for (i = 0; i < 25; i++) SNAKE_W[i] /= sum;
  })();

  var W_EMPTY = 3.2;
  var W_LOW_EMPTY = 8.0;
  var W_SMOOTH = 0.25;
  var W_MONO = 0.75;
  var W_SNAKE = 2.2;
  var W_CORNER = 0.9;
  var W_EDGE = 0.15;
  var W_MERGE = 0.7;

  var evalCells = new Int16Array(25);

  function unpack(rows, dst) {
    for (var r = 0; r < 5; r++) {
      var row = rows[r];
      for (var c = 0; c < 5; c++) dst[r * 5 + c] = (row >>> (6 * c)) & 63;
    }
  }

  var metricsScratch = {
    total: 0, empty: 0, low: 0, smooth: 0, mono: 0, snake: 0,
    corner: 0, edge: 0, merge: 0, empties: 0, maxExp: 0, maxCell: 0
  };

  function computeMetrics(cells, out) {
    var empties = 0, maxE = 0, maxIdx = 0;
    var smooth = 0, merges = 0, mono = 0;
    var r, c, i, e, e2, d;
    for (i = 0; i < 25; i++) {
      e = cells[i];
      if (!e) empties++;
      if (e > maxE) { maxE = e; maxIdx = i; }
    }
    for (r = 0; r < 5; r++) {
      var inc = 0, dec = 0;
      for (c = 0; c < 5; c++) {
        i = r * 5 + c;
        e = cells[i];
        if (c < 4) {
          e2 = cells[i + 1];
          if (e && e2) {
            d = e > e2 ? e - e2 : e2 - e;
            smooth += d;
            if (e === e2) merges++;
          }
          if (e > e2) dec += e - e2; else inc += e2 - e;
        }
      }
      mono += inc < dec ? inc : dec;
    }
    for (c = 0; c < 5; c++) {
      var incC = 0, decC = 0;
      for (r = 0; r < 5; r++) {
        i = r * 5 + c;
        e = cells[i];
        if (r < 4) {
          e2 = cells[i + 5];
          if (e && e2) {
            d = e > e2 ? e - e2 : e2 - e;
            smooth += d;
            if (e === e2) merges++;
          }
          if (e > e2) decC += e - e2; else incC += e2 - e;
        }
      }
      mono += incC < decC ? incC : decC;
    }
    var bestSnake = -Infinity;
    for (var p = 0; p < SNAKE_PATHS.length; p++) {
      var path = SNAKE_PATHS[p], s = 0;
      for (i = 0; i < 25; i++) s += cells[path[i]] * SNAKE_W[i];
      if (s > bestSnake) bestSnake = s;
    }
    var mr = Math.floor(maxIdx / 5), mc = maxIdx % 5;
    var corner = (mr === 0 || mr === 4) && (mc === 0 || mc === 4) ? maxE : 0;
    var edge = (mr === 0 || mr === 4 || mc === 0 || mc === 4) ? maxE : 0;
    var low = empties < 3 ? (3 - empties) * W_LOW_EMPTY : 0;
    out.total = empties * W_EMPTY + low - smooth * W_SMOOTH - mono * W_MONO +
      bestSnake * W_SNAKE + corner * W_CORNER + edge * W_EDGE + merges * W_MERGE;
    out.empty = empties * W_EMPTY;
    out.low = low;
    out.smooth = -smooth * W_SMOOTH;
    out.mono = -mono * W_MONO;
    out.snake = bestSnake * W_SNAKE;
    out.corner = corner * W_CORNER;
    out.edge = edge * W_EDGE;
    out.merge = merges * W_MERGE;
    out.empties = empties;
    out.maxExp = maxE;
    out.maxCell = maxIdx;
    return out;
  }

  function evaluateRows(rows) {
    unpack(rows, evalCells);
    computeMetrics(evalCells, metricsScratch);
    return metricsScratch.total;
  }

  function evaluateDetailed(rows) {
    unpack(rows, evalCells);
    return computeMetrics(evalCells, {
      total: 0, empty: 0, low: 0, smooth: 0, mono: 0, snake: 0,
      corner: 0, edge: 0, merge: 0, empties: 0, maxExp: 0, maxCell: 0
    });
  }

  // Mirrors the Go backend's nneonneo-style row heuristic (used for replay bars).
  var nnPow35 = new Float64Array(64);
  var nnPow4 = new Float64Array(64);
  for (var nnI = 0; nnI < 64; nnI++) {
    nnPow35[nnI] = Math.pow(nnI, 3.5);
    nnPow4[nnI] = Math.pow(nnI, 4);
  }
  function evaluateNneonDetailed(board) {
    var i, r, c, e, prev, cur, a, b, monoL, monoR, mono = 0;
    var empties = 0, merges = 0, sumPow = 0, maxE = 0, maxIdx = 0;
    for (i = 0; i < 25; i++) {
      e = board[i] || 0;
      if (!e) empties++;
      else sumPow += e < 64 ? nnPow35[e] : Math.pow(e, 3.5);
      if (e > maxE) { maxE = e; maxIdx = i; }
    }
    for (r = 0; r < 5; r++) {
      monoL = 0; monoR = 0;
      prev = board[r * 5] || 0;
      for (c = 1; c < 5; c++) {
        cur = board[r * 5 + c] || 0;
        if (cur && cur === prev) merges++;
        a = prev < 64 ? nnPow4[prev] : Math.pow(prev, 4);
        b = cur < 64 ? nnPow4[cur] : Math.pow(cur, 4);
        if (prev > cur) monoL += a - b; else monoR += b - a;
        prev = cur;
      }
      mono += monoL < monoR ? monoL : monoR;
    }
    for (c = 0; c < 5; c++) {
      monoL = 0; monoR = 0;
      prev = board[c] || 0;
      for (r = 1; r < 5; r++) {
        cur = board[r * 5 + c] || 0;
        if (cur && cur === prev) merges++;
        a = prev < 64 ? nnPow4[prev] : Math.pow(prev, 4);
        b = cur < 64 ? nnPow4[cur] : Math.pow(cur, 4);
        if (prev > cur) monoL += a - b; else monoR += b - a;
        prev = cur;
      }
      mono += monoL < monoR ? monoL : monoR;
    }
    var emptyPart = 270 * empties;
    var mergePart = 700 * merges;
    var monoPart = -47 * mono;
    var sumPart = -11 * sumPow;
    return {
      total: emptyPart + mergePart + monoPart + sumPart,
      empty: emptyPart, low: 0, smooth: 0, mono: monoPart, snake: 0,
      corner: 0, edge: 0, merge: mergePart, sum: sumPart,
      empties: empties, maxExp: maxE, maxCell: maxIdx
    };
  }

  // ---------- transposition table + search ----------
  var TT_BITS = 20;
  var TT_SIZE = 1 << TT_BITS;
  var TT_MASK = TT_SIZE - 1;
  var ttKey = new Uint32Array(TT_SIZE);
  var ttVal = new Float64Array(TT_SIZE);
  var ttUsed = new Uint8Array(TT_SIZE);
  var ttMove = new Int8Array(TT_SIZE).fill(-1);

  function hashRows(rows) {
    var h = 0x9e3779b9;
    h = Math.imul(h ^ rows[0], 0x85ebca6b);
    h = Math.imul(h ^ rows[1], 0xc2b2ae35);
    h = Math.imul(h ^ rows[2], 0x27d4eb2f);
    h = Math.imul(h ^ rows[3], 0x165667b1);
    h = Math.imul(h ^ rows[4], 0x9e3779b1);
    h ^= h >>> 16;
    h = Math.imul(h, 0x7feb352d);
    h ^= h >>> 15;
    return h >>> 0;
  }

  function ttHash(h, depth, type) {
    var k = (h ^ Math.imul(((depth << 1) | type) + 1, 0x9e3779b1)) >>> 0;
    k ^= k >>> 16;
    k = Math.imul(k, 0x7feb352d);
    k ^= k >>> 15;
    return k >>> 0;
  }

  var pool = [];
  (function buildPool() {
    for (var i = 0; i < 48; i++) pool.push([0, 0, 0, 0, 0]);
  })();

  var nodes = 0;
  var deadline = Infinity;
  var NEG_INF = -1e9;

  function tick() {
    if ((nodes & 255) === 0 && now() >= deadline) throw ABORT;
  }

  function setCell(rows, cell, exp) {
    var r = Math.floor(cell / 5);
    var sh = 6 * (cell - r * 5);
    rows[r] = ((rows[r] & ~(63 << sh)) | (exp << sh)) >>> 0;
  }

  function playerValue(rows, depth, lvl) {
    nodes++;
    tick();
    var h = hashRows(rows);
    var key = ttHash(h, depth, 0);
    var idx = key & TT_MASK;
    if (ttUsed[idx] && ttKey[idx] === key) return ttVal[idx];
    if (depth <= 0) {
      var ev = evaluateRows(rows);
      ttUsed[idx] = 1; ttKey[idx] = key; ttVal[idx] = ev; ttMove[idx] = -1;
      return ev;
    }
    var after = pool[lvl + 1];
    var best = NEG_INF;
    var bestDir = -1;
    for (var d = 0; d < 4; d++) {
      if (!moveInto(rows, d, after)) continue;
      var v = chanceValue(after, depth, lvl + 1);
      if (v > best) { best = v; bestDir = d; }
    }
    if (bestDir < 0) best = NEG_INF - (depth * 0); // no legal moves
    ttUsed[idx] = 1; ttKey[idx] = key; ttVal[idx] = best; ttMove[idx] = bestDir;
    return best;
  }

  function countEmptiesRows(rows) {
    var n = 0, r, c, row, e;
    for (r = 0; r < 5; r++) {
      row = rows[r];
      for (c = 0; c < 5; c++) {
        e = (row >>> (6 * c)) & 63;
        if (!e) n++;
      }
    }
    return n;
  }

  function chanceValue(afterRows, depth, lvl) {
    nodes++;
    tick();
    var h = hashRows(afterRows);
    var key = ttHash(h, depth, 1);
    var idx = key & TT_MASK;
    if (ttUsed[idx] && ttKey[idx] === key) return ttVal[idx];
    var ecount = countEmptiesRows(afterRows);
    if (ecount === 0) {
      var vv = playerValue(afterRows, depth - 1, lvl);
      ttUsed[idx] = 1; ttKey[idx] = key; ttVal[idx] = vv; ttMove[idx] = -1;
      return vv;
    }
    var p2 = 0.9 / ecount;
    var p4 = 0.1 / ecount;
    var sum = 0;
    var child = pool[lvl + 1];
    var r, c, row, e, cell;
    for (r = 0; r < 5; r++) {
      row = afterRows[r];
      for (c = 0; c < 5; c++) {
        e = (row >>> (6 * c)) & 63;
        if (e) continue;
        cell = r * 5 + c;
        child[0] = afterRows[0]; child[1] = afterRows[1]; child[2] = afterRows[2];
        child[3] = afterRows[3]; child[4] = afterRows[4];
        setCell(child, cell, 1);
        sum += p2 * playerValue(child, depth - 1, lvl + 1);
        child[0] = afterRows[0]; child[1] = afterRows[1]; child[2] = afterRows[2];
        child[3] = afterRows[3]; child[4] = afterRows[4];
        setCell(child, cell, 2);
        sum += p4 * playerValue(child, depth - 1, lvl + 1);
      }
    }
    ttUsed[idx] = 1; ttKey[idx] = key; ttVal[idx] = sum; ttMove[idx] = -1;
    return sum;
  }

  function runRoot(rootRows, depth) {
    var vals = [NEG_INF, NEG_INF, NEG_INF, NEG_INF];
    var after = pool[1];
    for (var d = 0; d < 4; d++) {
      if (moveInto(rootRows, d, after)) vals[d] = chanceValue(after, depth, 1);
    }
    return vals;
  }

  function pickBest(vals) {
    var best = NEG_INF, dir = -1;
    for (var d = 0; d < 4; d++) {
      if (vals[d] > best) { best = vals[d]; dir = d; }
    }
    return { dir: dir, value: best };
  }

  function bestDirAt(rows, depth, lvl) {
    if (depth <= 0) return -1;
    var after = pool[lvl + 1];
    var best = NEG_INF, bestDir = -1;
    for (var d = 0; d < 4; d++) {
      if (!moveInto(rows, d, after)) continue;
      var v = chanceValue(after, depth, lvl + 1);
      if (v > best) { best = v; bestDir = d; }
    }
    return bestDir;
  }

  function scoreGainForDir(board, dir) {
    var mv = G.move(board, dir, false);
    return mv.moved ? mv.gained.toString() : '0';
  }

  function buildTrace(rootBoard, rootRows, vals, chosen, depth, searchNodes, searchMs, meta) {
    var candidates = [];
    var afterBoards = [];
    for (var d = 0; d < 4; d++) {
      if (vals[d] <= NEG_INF / 2) continue;
      var mv = G.move(rootBoard, d, false);
      if (!mv.moved) continue;
      var afterBoard = mv.board;
      afterBoards[d] = afterBoard;
      var afterRows = packBoard(afterBoard);
      var det = evaluateDetailed(afterRows);
      candidates.push({
        dir: d,
        value: vals[d],
        gain: mv.gained.toString(),
        after: afterBoard,
        eval: det
      });
    }
    candidates.sort(function (a, b) { return b.value - a.value; });
    var chosenAfter = afterBoards[chosen];
    var spawns = [];
    var emptyCells = [];
    for (var i = 0; i < 25; i++) if (chosenAfter && !chosenAfter[i]) emptyCells.push(i);
    if (chosenAfter) {
      var afterRows2 = pool[20];
      packInto(chosenAfter, afterRows2);
      var childRows = pool[21];
      var traceLevel = 21;
      for (var k = 0; k < emptyCells.length; k++) {
        var cell = emptyCells[k];
        for (var t = 0; t < 2; t++) {
          var exp = t === 0 ? 1 : 2;
          childRows[0] = afterRows2[0]; childRows[1] = afterRows2[1]; childRows[2] = afterRows2[2];
          childRows[3] = afterRows2[3]; childRows[4] = afterRows2[4];
          setCell(childRows, cell, exp);
          var v = playerValue(childRows, depth - 1, traceLevel);
          var nd = bestDirAt(childRows, depth - 1, traceLevel);
          spawns.push({
            cell: cell,
            exp: exp,
            prob: (exp === 1 ? 0.9 : 0.1) / emptyCells.length,
            value: v,
            nextDir: nd
          });
        }
      }
    }
    var chosenCand = null;
    for (var ci = 0; ci < candidates.length; ci++) {
      if (candidates[ci].dir === chosen) { chosenCand = candidates[ci]; break; }
    }
    return {
      version: 1,
      dir: chosen,
      value: chosenCand ? chosenCand.value : NEG_INF,
      depth: depth,
      nodes: searchNodes,
      elapsedMs: searchMs,
      nps: searchMs > 0 ? Math.round(searchNodes / (searchMs / 1000)) : 0,
      candidates: candidates,
      spawns: spawns,
      emptyCount: emptyCells.length,
      eval: chosenCand ? chosenCand.eval : null
    };
  }

  // Slow fallback used only when a cell exponent is too large for the 6-bit hot path.
  function chooseMoveFallback(board, opts) {
    var t0 = now();
    var nodesF = 0;
    var candidates = [];
    var vals = [NEG_INF, NEG_INF, NEG_INF, NEG_INF];
    var afterBoards = [];
    for (var d = 0; d < 4; d++) {
      var mv = G.move(board, d, false);
      if (!mv.moved) continue;
      var after = mv.board;
      afterBoards[d] = after;
      var rows = packBoard(after);
      var det = evaluateDetailed(rows);
      var empties = [];
      for (var i = 0; i < 25; i++) if (!after[i]) empties.push(i);
      var expVal = 0;
      if (empties.length) {
        for (var k = 0; k < empties.length; k++) {
          for (var t = 0; t < 2; t++) {
            var exp = t === 0 ? 1 : 2;
            var child = after.slice();
            child[empties[k]] = exp;
            var crows = packBoard(child);
            expVal += (exp === 1 ? 0.9 : 0.1) / empties.length * evaluateRows(crows);
            nodesF++;
          }
        }
      } else {
        expVal = det.total;
      }
      vals[d] = expVal;
      candidates.push({ dir: d, value: expVal, gain: mv.gained.toString(), after: after, eval: det });
    }
    candidates.sort(function (a, b) { return b.value - a.value; });
    var best = pickBest(vals);
    var spawns = [];
    var chosenAfter = afterBoards[best.dir];
    if (chosenAfter) {
      var empties2 = [];
      for (var j = 0; j < 25; j++) if (!chosenAfter[j]) empties2.push(j);
      for (var m = 0; m < empties2.length; m++) {
        for (var u = 0; u < 2; u++) {
          var ex = u === 0 ? 1 : 2;
          var ch = chosenAfter.slice();
          ch[empties2[m]] = ex;
          spawns.push({
            cell: empties2[m], exp: ex,
            prob: (ex === 1 ? 0.9 : 0.1) / empties2.length,
            value: evaluateRows(packBoard(ch)), nextDir: -1
          });
        }
      }
    }
    var elapsed = now() - t0;
    var chosenEval = null;
    for (var c = 0; c < candidates.length; c++) if (candidates[c].dir === best.dir) chosenEval = candidates[c].eval;
    var trace = {
      version: 1, dir: best.dir, value: best.value, depth: 1, nodes: nodesF,
      elapsedMs: elapsed, nps: elapsed > 0 ? Math.round(nodesF / (elapsed / 1000)) : 0,
      candidates: candidates, spawns: spawns, emptyCount: chosenAfter ? chosenAfter.filter(function (x) { return !x; }).length : 0,
      eval: chosenEval
    };
    return { dir: best.dir, value: best.value, candidates: candidates, trace: trace, elapsedMs: elapsed, searchMs: elapsed, fallback: true };
  }

  function chooseMove(board, opts) {
    opts = opts || {};
    if (!canPack(board)) return chooseMoveFallback(board, opts);
    var traceWanted = opts.trace !== false;
    var t0 = now();
    var fixed = opts.fixedDepth || 0;
    var budget = typeof opts.budgetMs === 'number' ? opts.budgetMs : 10;
    var maxDepth = opts.maxDepth || 4;
    nodes = 0;
    deadline = fixed ? Infinity : t0 + budget;

    var rootRows = pool[0];
    packInto(board, rootRows);
    var lastVals = null, lastDepth = 0, lastBest = null;
    var completed = 0;

    var startDepth = fixed || 1;
    var endDepth = fixed || maxDepth;
    for (var depth = startDepth; depth <= endDepth; depth++) {
      try {
        var vals = runRoot(rootRows, depth);
        lastVals = vals;
        lastDepth = depth;
        lastBest = pickBest(vals);
        completed = depth;
        if (fixed) break;
        if (now() >= deadline) break;
      } catch (err) {
        if (err === ABORT) break;
        throw err;
      }
    }
    if (!lastVals) {
      deadline = Infinity;
      lastVals = runRoot(rootRows, 1);
      lastDepth = 1;
      lastBest = pickBest(lastVals);
      completed = 1;
    }
    // If every legal move is impossible, let caller handle dir < 0.
    if (!lastBest || lastBest.dir < 0) {
      var elapsed0 = now() - t0;
      return { dir: -1, value: NEG_INF, candidates: [], trace: null, elapsedMs: elapsed0, searchMs: elapsed0 };
    }

    var searchNodes = nodes;
    var searchMs = now() - t0;
    var result = {
      dir: lastBest.dir,
      value: lastBest.value,
      candidates: [],
      trace: null,
      elapsedMs: searchMs,
      searchMs: searchMs,
      depth: completed
    };

    if (traceWanted) {
      deadline = Infinity;
      var traceStart = now();
      var trace = buildTrace(board, rootRows, lastVals, lastBest.dir, lastDepth, searchNodes, searchMs, opts);
      var traceMs = now() - traceStart;
      result.trace = trace;
      result.candidates = trace.candidates;
      result.elapsedMs = now() - t0;
      result.traceMs = traceMs;
      result.nodes = nodes;
    } else {
      var simpleCandidates = [];
      for (var d = 0; d < 4; d++) {
        if (lastVals[d] > NEG_INF / 2) simpleCandidates.push({ dir: d, value: lastVals[d] });
      }
      simpleCandidates.sort(function (a, b) { return b.value - a.value; });
      result.candidates = simpleCandidates;
      result.nodes = searchNodes;
    }
    return result;
  }

  function resetCaches() {
    cKL.fill(-1); cKR.fill(-1);
    ttUsed.fill(0);
  }

  var api = {
    chooseMove: chooseMove,
    evaluateBoard: function (board) { return evaluateRows(packBoard(board)); },
    evaluateDetailed: function (board) { return evaluateDetailed(packBoard(board)); },
    evaluateNneonDetailed: function (board) { return evaluateNneonDetailed(board); },
    packBoard: packBoard,
    resetCaches: resetCaches,
    WEIGHTS: {
      empty: W_EMPTY, lowEmpty: W_LOW_EMPTY, smooth: W_SMOOTH, mono: W_MONO,
      snake: W_SNAKE, corner: W_CORNER, edge: W_EDGE, merge: W_MERGE
    }
  };
  G.AI = api;
})(typeof self !== 'undefined' ? self : this);

/* 5x5 endless 2048 core rules. Exponents represent tiles: k => 2^k. */
(function (root) {
  'use strict';

  var SIZE = 5;
  var CELLS = SIZE * SIZE;
  var DIRS = [
    { id: 0, key: 'up', label: '\u4e0a', arrow: '\u2191' },
    { id: 1, key: 'right', label: '\u53f3', arrow: '\u2192' },
    { id: 2, key: 'down', label: '\u4e0b', arrow: '\u2193' },
    { id: 3, key: 'left', label: '\u5de6', arrow: '\u2190' }
  ];

  function RNG(seed) {
    var s = Number(seed);
    if (!Number.isFinite(s)) s = 1;
    this.state = (Math.floor(s) >>> 0) || 0x9e3779b9;
  }
  RNG.prototype.next = function () {
    var t = (this.state = (this.state + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  RNG.prototype.nextInt = function (n) {
    return Math.floor(this.next() * n);
  };

  function createBoard() {
    var b = new Array(CELLS);
    for (var i = 0; i < CELLS; i++) b[i] = 0;
    return b;
  }

  function cloneBoard(b) {
    return b.slice();
  }

  function indexOf(r, c) {
    return r * SIZE + c;
  }

  function expToBigInt(exp) {
    return 1n << BigInt(exp);
  }

  function cellValue(exp) {
    return exp > 0 ? Math.pow(2, exp) : 0;
  }

  function maxExp(board) {
    var m = 0;
    for (var i = 0; i < CELLS; i++) if (board[i] > m) m = board[i];
    return m;
  }

  function emptyCells(board) {
    var out = [];
    for (var i = 0; i < CELLS; i++) if (!board[i]) out.push(i);
    return out;
  }

  function countEmpty(board) {
    var n = 0;
    for (var i = 0; i < CELLS; i++) if (!board[i]) n++;
    return n;
  }

  // lineIdxs lists cells from the edge toward which tiles move.
  function lineFor(dir, n) {
    var cells = [], r, c, k;
    if (dir === 3) { // left
      for (k = 0; k < SIZE; k++) cells.push(indexOf(n, k));
    } else if (dir === 1) { // right
      for (k = SIZE - 1; k >= 0; k--) cells.push(indexOf(n, k));
    } else if (dir === 0) { // up
      for (k = 0; k < SIZE; k++) cells.push(indexOf(k, n));
    } else { // down
      for (k = SIZE - 1; k >= 0; k--) cells.push(indexOf(k, n));
    }
    return cells;
  }

  function move(board, dir, keepTransitions) {
    var out = new Array(CELLS);
    var transitions = keepTransitions ? [] : null;
    var moved = false;
    var gained = 0n;
    var n, k, idx;
    for (n = 0; n < SIZE; n++) {
      var cells = lineFor(dir, n);
      var items = [];
      for (k = 0; k < SIZE; k++) {
        idx = cells[k];
        var e = board[idx];
        if (e) items.push({ exp: e, from: idx });
      }
      var pos = 0;
      var i = 0;
      while (i < items.length) {
        var a = items[i];
        if (i + 1 < items.length && items[i + 1].exp === a.exp) {
          var b = items[i + 1];
          var mergedExp = a.exp + 1;
          var dest = cells[pos];
          gained += expToBigInt(mergedExp);
          out[dest] = mergedExp;
          if (keepTransitions) {
            transitions.push({ from: a.from, to: dest, exp: a.exp, merged: true, resultExp: mergedExp });
            transitions.push({ from: b.from, to: dest, exp: b.exp, merged: true, resultExp: mergedExp });
          }
          moved = true;
          pos++;
          i += 2;
        } else {
          var dest2 = cells[pos];
          out[dest2] = a.exp;
          if (keepTransitions) {
            transitions.push({ from: a.from, to: dest2, exp: a.exp, merged: false, resultExp: a.exp });
          }
          if (a.from !== dest2) moved = true;
          pos++;
          i++;
        }
      }
      for (; pos < SIZE; pos++) out[cells[pos]] = 0;
    }
    // Fill any cells not written by lines (defensive; all are covered).
    for (k = 0; k < CELLS; k++) if (out[k] === undefined) out[k] = 0;
    return { moved: moved, board: out, gained: gained, transitions: transitions };
  }

  function hasMoves(board) {
    for (var r = 0; r < SIZE; r++) {
      for (var c = 0; c < SIZE; c++) {
        var e = board[r * SIZE + c];
        if (!e) return true;
        if (c + 1 < SIZE && board[r * SIZE + c + 1] === e) return true;
        if (r + 1 < SIZE && board[(r + 1) * SIZE + c] === e) return true;
      }
    }
    return false;
  }

  function addRandomTile(board, rng) {
    var empties = emptyCells(board);
    if (!empties.length) return null;
    var cell = empties[rng.nextInt(empties.length)];
    var exp = rng.next() < 0.9 ? 1 : 2;
    board[cell] = exp;
    return { cell: cell, exp: exp };
  }

  function newGame(seed) {
    var rng = new RNG(seed);
    var board = createBoard();
    addRandomTile(board, rng);
    addRandomTile(board, rng);
    return { board: board, score: 0n, moves: 0, rng: rng, maxExp: maxExp(board) };
  }

  // Apply a move and spawn a new tile when the move is legal.
  function applyMove(board, dir, rng) {
    var res = move(board, dir, true);
    if (!res.moved) {
      return { moved: false, board: board.slice(), gained: 0n, transitions: [], spawn: null };
    }
    var spawn = addRandomTile(res.board, rng);
    return { moved: true, board: res.board, gained: res.gained, transitions: res.transitions, spawn: spawn };
  }

  function serializeBoard(board) {
    return board.join(',');
  }

  function parseBoard(str) {
    if (!str) return createBoard();
    return String(str).split(',').map(function (x) { return Math.max(0, parseInt(x, 10) || 0); });
  }

  function bigToStr(v) {
    return typeof v === 'bigint' ? v.toString() : String(v);
  }

  function formatScore(value) {
    var s = bigToStr(value);
    if (s.length <= 15) {
      var n = BigInt(s);
      return n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }
    var lead = s.slice(0, 3);
    var exp = s.length - 1;
    return lead[0] + '.' + lead.slice(1) + 'e' + exp;
  }

  // BigInt-safe scientific approximation from decimal digits.
  function sciFromExp(exp) {
    if (exp <= 0) return '0';
    var digits = Math.floor(exp * Math.LOG10E * Math.LN2) + 1;
    var mant = Math.pow(2, exp - (digits - 1) * Math.log2(10));
    // pow may lose precision for huge exponents, but it is only a display hint.
    if (!Number.isFinite(mant)) return '2^' + exp;
    return mant.toFixed(2).replace(/\.?0+$/, '') + 'e' + (digits - 1);
  }

  function formatTile(exp) {
    if (!exp) return { main: '', sub: '' };
    if (exp <= 16) {
      var v = Math.pow(2, exp);
      return { main: String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ','), sub: '' };
    }
    return { main: '2^' + exp, sub: sciFromExp(exp) };
  }

  function boardFromTiles(tiles) {
    var b = createBoard();
    for (var i = 0; i < tiles.length && i < CELLS; i++) b[i] = tiles[i] || 0;
    return b;
  }

  function boardFromValues(values) {
    var b = createBoard();
    for (var i = 0; i < values.length && i < CELLS; i++) {
      var v = values[i] || 0;
      if (v > 0) b[i] = Math.round(Math.log2(v));
    }
    return b;
  }

  var api = {
    SIZE: SIZE,
    CELLS: CELLS,
    DIRS: DIRS,
    RNG: RNG,
    createBoard: createBoard,
    cloneBoard: cloneBoard,
    indexOf: indexOf,
    expToBigInt: expToBigInt,
    cellValue: cellValue,
    maxExp: maxExp,
    emptyCells: emptyCells,
    countEmpty: countEmpty,
    move: move,
    hasMoves: hasMoves,
    addRandomTile: addRandomTile,
    newGame: newGame,
    applyMove: applyMove,
    serializeBoard: serializeBoard,
    parseBoard: parseBoard,
    formatScore: formatScore,
    formatTile: formatTile,
    sciFromExp: sciFromExp,
    boardFromTiles: boardFromTiles,
    boardFromValues: boardFromValues
  };

  root.G2048 = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);

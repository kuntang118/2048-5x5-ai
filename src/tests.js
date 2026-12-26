/* Browser test suite for core + AI. Results are rendered into #results. */
(function () {
  'use strict';
  var G = window.G2048;
  var results = [];
  var passed = 0;
  var failed = 0;

  function eq(actual, expected, name) {
    var a = typeof actual === 'bigint' ? actual.toString() : JSON.stringify(actual);
    var e = typeof expected === 'bigint' ? expected.toString() : JSON.stringify(expected);
    if (a === e) { passed++; results.push('PASS ' + name); }
    else { failed++; results.push('FAIL ' + name + ' | expected ' + e + ' | got ' + a); }
  }
  function ok(cond, name, detail) {
    if (cond) { passed++; results.push('PASS ' + name); }
    else { failed++; results.push('FAIL ' + name + (detail ? ' | ' + detail : '')); }
  }
  function row(vals) {
    var b = G.createBoard();
    for (var i = 0; i < vals.length; i++) b[i] = vals[i] || 0;
    return b;
  }
  function rowVals(board, r) {
    var out = [];
    for (var c = 0; c < G.SIZE; c++) {
      var e = board[r * G.SIZE + c];
      out.push(e ? Math.pow(2, e) : 0);
    }
    return out;
  }
  function colVals(board, c) {
    var out = [];
    for (var r = 0; r < G.SIZE; r++) {
      var e = board[r * G.SIZE + c];
      out.push(e ? Math.pow(2, e) : 0);
    }
    return out;
  }
  function boardFromRows(rows) {
    var b = G.createBoard();
    for (var r = 0; r < rows.length; r++) {
      for (var c = 0; c < rows[r].length; c++) {
        var v = rows[r][c] || 0;
        b[r * G.SIZE + c] = v ? Math.round(Math.log2(v)) : 0;
      }
    }
    return b;
  }

  // ---- merge rules ----
  var r1 = G.move(row([1, 1, 1, 1, 0]), 3);
  eq(rowVals(r1.board, 0), [4, 4, 0, 0, 0], 'left: 2 2 2 2 -> 4 4');
  eq(r1.gained, 8n, 'left: score gain is 8');
  eq(r1.moved, true, 'left: moved');

  var r2 = G.move(row([1, 1, 2, 0, 0]), 3);
  eq(rowVals(r2.board, 0), [4, 4, 0, 0, 0], 'one merge per tile: 2 2 4 -> 4 4');
  eq(r2.gained, 4n, 'one merge per tile: gain is 4');

  var r3 = G.move(row([1, 0, 1, 1, 0]), 3);
  eq(rowVals(r3.board, 0), [4, 2, 0, 0, 0], 'gap: 2 0 2 2 -> 4 2');
  eq(r3.gained, 4n, 'gap: gain is 4');

  var r4 = G.move(row([2, 2, 2, 2, 2]), 3);
  eq(rowVals(r4.board, 0), [8, 8, 4, 0, 0], 'five 4s -> 8 8 4');

  var r5 = G.move(row([1, 1, 1, 1, 0]), 1);
  eq(rowVals(r5.board, 0), [0, 0, 0, 4, 4], 'right: 2 2 2 2 -> 0 0 0 4 4');

  var r6 = G.move(row([1, 0, 0, 0, 0]), 3);
  eq(r6.moved, false, 'invalid move does not move');
  eq(r6.gained, 0n, 'invalid move gains 0');

  // ---- vertical moves ----
  var vb = G.createBoard();
  vb[0 * 5 + 2] = 1; vb[2 * 5 + 2] = 1; vb[3 * 5 + 2] = 2; // column 2: 2,0,2,4,0
  var up = G.move(vb, 0);
  eq(colVals(up.board, 2), [4, 4, 0, 0, 0], 'up: vertical merge column');
  var down = G.move(vb, 2);
  eq(colVals(down.board, 2), [0, 0, 0, 4, 4], 'down: vertical merge column');

  // ---- spawn / RNG ----
  var g1 = G.newGame(12345);
  var g2 = G.newGame(12345);
  eq(g1.board, g2.board, 'same seed gives same opening board');
  ok(g1.board.filter(function (x) { return x > 0; }).length === 2, 'new game spawns exactly two tiles');
  var rng = new G.RNG(7);
  var twos = 0, fours = 0;
  for (var i = 0; i < 4000; i++) { var e = rng.next() < 0.9 ? 1 : 2; if (e === 1) twos++; else fours++; }
  ok(twos / 4000 > 0.87 && twos / 4000 < 0.93, 'spawn ratio ~90% twos', (twos / 4000).toFixed(3));
  ok(fours > 0, 'spawn 4 occurs');

  var sb = boardFromRows([[2, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]]);
  var srng = new G.RNG(99);
  var ap = G.applyMove(sb, 3, srng);
  eq(ap.moved, false, 'applyMove invalid stays invalid');
  ok(ap.spawn === null, 'invalid move spawns nothing');
  var ab = boardFromRows([[0, 0, 2, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]]);
  var ap2 = G.applyMove(ab, 3, new G.RNG(99));
  ok(ap2.moved && ap2.spawn && ap2.board[ap2.spawn.cell] === ap2.spawn.exp, 'valid move spawns one tile in an empty cell');

  // ---- game over ----
  var fullNoMerge = boardFromRows([
    [2, 4, 2, 4, 2], [4, 2, 4, 2, 4], [2, 4, 2, 4, 2], [4, 2, 4, 2, 4], [2, 4, 2, 4, 8]
  ]);
  eq(G.hasMoves(fullNoMerge), false, 'full board without adjacent equal is game over');
  var fullMerge = boardFromRows([
    [2, 2, 4, 2, 4], [4, 2, 4, 2, 4], [2, 4, 2, 4, 2], [4, 2, 4, 2, 4], [2, 4, 2, 4, 8]
  ]);
  eq(G.hasMoves(fullMerge), true, 'full board with adjacent equal has a move');

  // ---- unbounded exponents ----
  var huge = G.createBoard();
  huge[0] = 80; huge[1] = 80;
  var hr = G.move(huge, 3);
  eq(hr.board[0], 81, '2^80 + 2^80 merges into 2^81');
  eq(hr.gained, (1n << 81n), 'score uses BigInt for 2^81');
  eq(G.formatTile(81).main, '2^81', 'huge tile formatted as 2^k');
  ok(G.formatScore(hr.gained).indexOf('e') >= 0, 'huge score uses scientific display');
  ok(hr.board[0] > 16, 'engine has no 16-bit/4-bit exponent cap');

  // ---- transitions ----
  var tr = G.move(row([1, 0, 1, 0, 0]), 3, true);
  eq(tr.transitions.length, 2, 'merge transition records both source tiles');
  ok(tr.transitions[0].merged && tr.transitions[1].merged, 'merge transitions flagged');
  eq(tr.transitions[0].to, 0, 'merge destination is edge cell');
  eq(tr.transitions[1].to, 0, 'both merged tiles share destination');

  // ---- AI hooks (when ai.js is loaded) ----
  if (G.AI) {
    var aiBoard = boardFromRows([
      [2, 4, 8, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]
    ]);
    var aiRng = new G.RNG(4242);
    var decision = G.AI.chooseMove(aiBoard, { budgetMs: 15, seed: 1, trace: true });
    ok(decision && decision.dir >= 0 && decision.dir < 4, 'AI returns legal direction');
    ok(decision.candidates.length >= 1, 'AI records candidates');
    ok(Number.isFinite(decision.value), 'AI value is finite');
    ok(decision.trace && decision.trace.candidates.length >= 1, 'trace has candidate details');
    ok(decision.trace.spawns && decision.trace.spawns.length >= 1, 'trace has spawn predictions');
    var legal = false;
    for (var d = 0; d < 4; d++) {
      if (G.move(aiBoard, d).moved) { legal = true; break; }
    }
    ok(legal, 'AI board has at least one legal move');
    var applied = G.applyMove(aiBoard, decision.dir, aiRng);
    ok(applied.moved, 'AI chosen move is legal');
    // determinism on a neutral board
    var d1 = G.AI.chooseMove(aiBoard, { budgetMs: 8, seed: 2, fixedDepth: 1 });
    var d2 = G.AI.chooseMove(aiBoard, { budgetMs: 8, seed: 2, fixedDepth: 1 });
    eq(d1.dir, d2.dir, 'AI deterministic at fixed depth');
  }

  var el = document.getElementById('results');
  if (el) {
    el.textContent = results.join('\n') + '\n\nSUMMARY passed=' + passed + ' failed=' + failed + '\n' +
      (failed === 0 ? 'ALL TESTS PASSED' : 'TESTS FAILED');
    el.setAttribute('data-status', failed === 0 ? 'pass' : 'fail');
  }
  window.__TEST_RESULT = { passed: passed, failed: failed, results: results };
})();

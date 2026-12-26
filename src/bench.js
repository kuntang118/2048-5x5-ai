/* Synchronous benchmark runner. Open bench.html?budget=...&seeds=... */
(function () {
  'use strict';
  var G = window.G2048;
  var q = new URLSearchParams(location.search);
  var budget = Number(q.get('budget') || 2);
  var maxDepth = Number(q.get('maxDepth') || 3);
  var fixed = Number(q.get('fixed') || 0);
  var seeds = (q.get('seeds') || '42').split(',').map(Number);
  var maxMoves = Number(q.get('maxMoves') || 100000);
  var trace = q.get('trace') === '1';
  var out = document.getElementById('results');

  function runGame(seed) {
    var game = G.newGame(seed);
    var board = game.board;
    var rng = game.rng;
    var score = 0n;
    var moves = 0;
    var nodes = 0;
    var sumDepth = 0;
    var maxExp = G.maxExp(board);
    var start = performance.now();
    var depthHist = {};
    while (moves < maxMoves && G.hasMoves(board)) {
      var dec = G.AI.chooseMove(board, {
        budgetMs: budget, maxDepth: maxDepth, fixedDepth: fixed || undefined, trace: trace
      });
      if (!dec || dec.dir < 0) break;
      var res = G.applyMove(board, dec.dir, rng);
      if (!res.moved) break;
      board = res.board;
      score += res.gained;
      moves++;
      nodes += dec.nodes || 0;
      sumDepth += dec.depth || 0;
      depthHist[dec.depth || 0] = (depthHist[dec.depth || 0] || 0) + 1;
      var mx = G.maxExp(board);
      if (mx > maxExp) maxExp = mx;
    }
    var elapsed = performance.now() - start;
    return {
      seed: seed, moves: moves, elapsedMs: Math.round(elapsed),
      movesPerSec: Math.round(moves / (elapsed / 1000)),
      nodesPerSec: elapsed > 0 ? Math.round(nodes / (elapsed / 1000)) : 0,
      maxExp: maxExp, maxTile: G.formatTile(maxExp).main,
      score: score.toString(), avgDepth: moves ? +(sumDepth / moves).toFixed(2) : 0,
      depthHist: depthHist, ended: !G.hasMoves(board)
    };
  }

  var results = [];
  for (var i = 0; i < seeds.length; i++) {
    results.push(runGame(seeds[i]));
  }
  var text = 'BENCH ' + JSON.stringify({
    budget: budget, maxDepth: maxDepth, fixed: fixed || null, results: results
  }, null, 2);
  if (out) {
    out.textContent = text + '\nBENCH_DONE';
    out.setAttribute('data-status', 'done');
  }
  window.__BENCH_RESULT = results;
})();

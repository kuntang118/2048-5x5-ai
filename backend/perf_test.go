package main

import "testing"

func benchRows() Rows {
	// a mid-game 5x5 board
	b := Board{1, 2, 3, 4, 5, 0, 0, 6, 7, 8, 9, 10, 11, 12, 0, 0, 1, 2, 3, 4, 5, 6, 7, 0, 0}
	r, _ := packBoard(b)
	return r
}

func BenchmarkEvaluate(b *testing.B) {
	rows := benchRows()
	w := defaultWeights()
	var sink float64
	for i := 0; i < b.N; i++ {
		sink += evaluateRows(rows, w)
	}
	_ = sink
}

func BenchmarkMoveRows(b *testing.B) {
	rows := benchRows()
	var sink Rows
	for i := 0; i < b.N; i++ {
		for d := 0; d < 4; d++ {
			sink, _ = moveRows(rows, d)
		}
	}
	_ = sink
}

func BenchmarkEvaluateNneon(b *testing.B) {
	rows := benchRows()
	var sink float64
	for i := 0; i < b.N; i++ {
		sink += evaluateNneon(rows)
	}
	_ = sink
}

func BenchmarkPlayerDepth1(b *testing.B) {
	rows := benchRows()
	w := defaultWeights()
	tt := newTT(18)
	var sink float64
	for i := 0; i < b.N; i++ {
		s := &Searcher{tt: tt, w: w}
		sink += s.playerValue(rows, 1)
	}
	_ = sink
}

package main

import (
	"encoding/binary"
	"math"
	"math/big"
	"math/rand"
	"testing"
)

func rowsExps(r []uint16) Board {
	var b Board
	for i, e := range r {
		b[i] = e
	}
	return b
}

func TestMoveBoardMergeRules(t *testing.T) {
	cm := moveBoard(rowsExps([]uint16{1, 1, 1, 1}), 3)
	if got := cm.Board[0]; got != 2 {
		t.Fatalf("left merge cell0: got %d want 2", got)
	}
	if got := cm.Board[1]; got != 2 {
		t.Fatalf("left merge cell1: got %d want 2", got)
	}
	if got := cm.Board[2]; got != 0 {
		t.Fatalf("left merge cell2: got %d want 0", got)
	}
	if g := gainFromCoreMove(cm); g != "8" {
		t.Fatalf("gain: got %s want 8", g)
	}
	cm = moveBoard(rowsExps([]uint16{1, 1, 2}), 3)
	if cm.Board[0] != 2 || cm.Board[1] != 2 || cm.Board[2] != 0 {
		t.Fatalf("one merge only: got %v", cm.Board[:3])
	}
	cm = moveBoard(rowsExps([]uint16{1, 0, 1, 1}), 3)
	if cm.Board[0] != 2 || cm.Board[1] != 1 || cm.Board[2] != 0 {
		t.Fatalf("gap merge: got %v", cm.Board[:4])
	}
}

func TestVerticalMoves(t *testing.T) {
	var b Board
	b[2] = 1
	b[12] = 1
	b[17] = 2
	up := moveBoard(b, 0)
	if up.Board[2] != 2 || up.Board[7] != 2 || up.Board[12] != 0 {
		t.Fatalf("up: got column %d %d %d", up.Board[2], up.Board[7], up.Board[12])
	}
	down := moveBoard(b, 2)
	if down.Board[22] != 2 || down.Board[17] != 2 || down.Board[2] != 0 {
		t.Fatalf("down: got column %d %d %d", down.Board[22], down.Board[17], down.Board[2])
	}
}

func TestHasMoves(t *testing.T) {
	var full Board
	for i := range full {
		if (i/5+i%5)%2 == 0 {
			full[i] = 1
		} else {
			full[i] = 2
		}
	}
	if hasMoves(full) {
		t.Fatal("alternating full board should be game over")
	}
	full[1] = 1 // create equal adjacent pair
	if !hasMoves(full) {
		t.Fatal("board with adjacent equal should have a move")
	}
}

func TestPackedMoveMatchesCanonical(t *testing.T) {
	rng := rand.New(rand.NewSource(7))
	for iter := 0; iter < 500; iter++ {
		var b Board
		for i := range b {
			if rng.Intn(3) == 0 {
				b[i] = uint16(1 + rng.Intn(10))
			}
		}
		rows, ok := packBoard(b)
		if !ok {
			t.Fatal("unexpected pack failure")
		}
		for d := 0; d < 4; d++ {
			cm := moveBoard(b, d)
			r2, moved := moveRows(rows, d)
			got := unpackRows(r2)
			if moved != cm.Moved || got != cm.Board {
				t.Fatalf("iter %d dir %d mismatch", iter, d)
			}
			_, _, reward := moveRowsReward(rows, d)
			want := 0.0
			for k := 0; k < cm.MergeCount; k++ {
				want += math.Ldexp(1, int(cm.Merges[k])) / learnScale
			}
			if math.Abs(reward-want) > 1e-6 {
				t.Fatalf("iter %d dir %d reward got %f want %f", iter, d, reward, want)
			}
		}
	}
}

func TestHugeTileUncapped(t *testing.T) {
	var b Board
	b[0] = 80
	b[1] = 80
	cm := moveBoard(b, 3)
	if cm.Board[0] != 81 {
		t.Fatalf("2^80 + 2^80: got exp %d", cm.Board[0])
	}
	want := new(big.Int).Lsh(big.NewInt(1), 81).String()
	if got := gainFromCoreMove(cm); got != want {
		t.Fatalf("2^81 gain mismatch: got %s want %s", got, want)
	}
}

func TestSpawnRNGDeterministic(t *testing.T) {
	a, b := newGame(12345, "test"), newGame(12345, "test")
	if a.Board != b.Board {
		t.Fatal("same seed should produce the same opening board")
	}
	if n := countEmptyRows(mustPack(t, a.Board)); n != Cells-2 {
		t.Fatalf("new game should spawn 2 tiles, empty=%d", n)
	}
}

func mustPack(t *testing.T, b Board) Rows {
	t.Helper()
	r, ok := packBoard(b)
	if !ok {
		t.Fatal("pack failed")
	}
	return r
}

func TestSearchAndTrace(t *testing.T) {
	ai := newAI(2, 16)
	b := rowsExps([]uint16{1, 2, 0, 4, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0})
	dec := ai.chooseMove(b, SearchOptions{MaxDepth: 1, FixedDepth: 1, Trace: true, Threads: 2})
	if dec.Dir < 0 || !moveBoard(b, dec.Dir).Moved {
		t.Fatalf("illegal AI move: %d", dec.Dir)
	}
	if dec.Trace == nil || len(dec.Trace.Candidates) == 0 {
		t.Fatal("missing trace candidates")
	}
	after := moveBoard(b, dec.Dir).Board
	empties := 0
	for i := range after {
		if after[i] == 0 {
			empties++
		}
	}
	if len(dec.Trace.Spawns) != empties*2 {
		t.Fatalf("spawn trace count: got %d want %d", len(dec.Trace.Spawns), empties*2)
	}
	var sum float64
	for _, sp := range dec.Trace.Spawns {
		if sp.Cell < 0 || sp.Cell >= Cells || (sp.Exp != 1 && sp.Exp != 2) {
			t.Fatalf("invalid spawn outcome %+v", sp)
		}
		sum += sp.Prob
	}
	if math.Abs(sum-1) > 1e-9 {
		t.Fatalf("spawn probabilities sum to %f", sum)
	}
}

// TestPackTraceV2Layout mirrors decodeTrace() in ui.js: every aligned section
// must land where the browser expects it, including candEval and spawn offsets.
func TestPackTraceV2Layout(t *testing.T) {
	var r0, r1 Record
	r0.Before[0], r0.AfterMove[0], r0.After[0] = 1, 2, 3
	r0.Dir, r0.Depth, r0.MaxExp, r0.Nodes = 3, 2, 7, 12345
	r0.Gained, r0.Score = "4", "100"
	r0.Spawn = Spawn{Cell: 4, Exp: 1}
	r0.CandVals = [4]float64{1, 2, 3, 4}
	r0.CandEval[3] = [4]float32{1.5, -2.5, 3.25, 4.75}
	r0.Spawns = []SpawnOutcome{{Cell: 4, Exp: 1, Value: 10.5, NextDir: 2}, {Cell: 5, Exp: 2, Value: 11.5, NextDir: 1}}
	r1.Before[24], r1.AfterMove[24], r1.After[24] = 8, 9, 10
	r1.Dir, r1.Depth, r1.MaxExp, r1.Nodes = 1, 1, 8, 99
	r1.Gained, r1.Score = "0", "100"
	r1.Spawn = Spawn{Cell: 0, Exp: 1}
	r1.CandEval[1] = [4]float32{5, 6, 7, 8}
	r1.Spawns = []SpawnOutcome{{Cell: 0, Exp: 1, Value: 12.5, NextDir: -1}}

	buf := packTrace([]Record{r0, r1}, 2)
	if string(buf[:8]) != "G2048T02" {
		t.Fatalf("magic: %q", buf[:8])
	}
	u32at := func(pos int) uint32 { return binary.LittleEndian.Uint32(buf[pos:]) }
	u16at := func(pos int) uint16 { return binary.LittleEndian.Uint16(buf[pos:]) }
	f32at := func(pos int) float32 { return math.Float32frombits(u32at(pos)) }
	off := 8
	n := int(u32at(off))
	off += 4
	total := int(u32at(off))
	off += 4
	evalMode := buf[off]
	off += 4
	if n != 2 || total != 3 || evalMode != 2 {
		t.Fatalf("header: n=%d total=%d evalMode=%d", n, total, evalMode)
	}
	align4 := func() { off = (off + 3) &^ 3 }
	if got := u16at(off); got != 1 {
		t.Fatalf("before[0]: got %d want 1", got)
	}
	if got := u16at(off + 25*2 + 24*2); got != 8 {
		t.Fatalf("before r1[24]: got %d want 8", got)
	}
	off += 3 * n * Cells * 2
	align4()
	// dir, spawnCell, spawnExp, depth, maxExp
	if buf[off] != 3 || buf[off+1] != 1 {
		t.Fatalf("dir section: %v", buf[off:off+n])
	}
	off += n
	if buf[off] != 4 || buf[off+1] != 0 {
		t.Fatalf("spawnCell section: %v", buf[off:off+n])
	}
	off += n
	if buf[off] != 1 || buf[off+1] != 1 {
		t.Fatalf("spawnExp section: %v", buf[off:off+n])
	}
	off += n
	if buf[off] != 2 || buf[off+1] != 1 {
		t.Fatalf("depth section: %v", buf[off:off+n])
	}
	off += n
	if u16at(off) != 7 || u16at(off+2) != 8 {
		t.Fatalf("maxExp section: %d %d", u16at(off), u16at(off+2))
	}
	off += 2 * n
	align4()
	if u32at(off) != 12345 || u32at(off+4) != 99 {
		t.Fatalf("nodes section: %d %d", u32at(off), u32at(off+4))
	}
	off += 4 * n // nodes
	off += 4 * n // ms
	off += 4 * n // value
	if f32at(off) != 1 || f32at(off+8) != 3 {
		t.Fatalf("candVals section mismatch")
	}
	off += 16 * n // candVals
	if got := f32at(off + 12*4); got != 1.5 {
		t.Fatalf("r0.candEval[3][0]: got %v want 1.5", got)
	}
	if got := f32at(off + 64 + 1*16 + 2*4); got != 7 {
		t.Fatalf("r1.candEval[1][2]: got %v want 7", got)
	}
	off += 64 * n // candEval
	if u32at(off) != 0 || u32at(off+4) != 2 || u32at(off+8) != 3 {
		t.Fatalf("spawn offsets: %d %d %d", u32at(off), u32at(off+4), u32at(off+8))
	}
	off += 4 * (n + 1)
	if buf[off] != 4 || buf[off+1] != 5 || buf[off+2] != 0 {
		t.Fatalf("spawn trace cells: %v", buf[off:off+total])
	}
	off += total
	if buf[off] != 1 || buf[off+1] != 2 || buf[off+2] != 1 {
		t.Fatalf("spawn trace exps: %v", buf[off:off+total])
	}
	off += total
	align4()
	if f32at(off) != 10.5 || f32at(off+4) != 11.5 || f32at(off+8) != 12.5 {
		t.Fatalf("spawn values: %v %v %v", f32at(off), f32at(off+4), f32at(off+8))
	}
	off += 4 * total
	if int8(buf[off]) != 2 || int8(buf[off+1]) != 1 || int8(buf[off+2]) != -1 {
		t.Fatalf("spawn next directions: %v", buf[off:off+total])
	}
	off += total
	align4()
	wantStr := []string{"4", "0", "100", "100"}
	for i, want := range wantStr {
		l := int(u32at(off))
		off += 4
		if got := string(buf[off : off+l]); got != want {
			t.Fatalf("string %d: got %q want %q", i, got, want)
		}
		off += l
	}
	if off != len(buf) {
		t.Fatalf("trailing bytes: parsed %d of %d", off, len(buf))
	}
}

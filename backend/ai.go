package main

import (
	"errors"
	"math"
	"math/big"
	"math/bits"
	"sync"
	"sync/atomic"
	"time"
)

const negInf = -1e9
const terminalValue = -1e8
const rowMask uint32 = 63
const snakeEvalN = 4

// Rows packs each 5-cell row into 30 bits (6 bits per cell, max exponent 63).
type Rows [N]uint32

type Weights struct {
	Empty      float64
	LowEmpty   float64
	Smooth     float64
	Mono       float64
	Snake      float64
	Corner     float64
	Edge       float64
	Merge      float64
	Max        float64
	SnakeDecay float64
	EvalMode   int
}

func defaultWeights() Weights {
	return Weights{
		Empty: 3.2, LowEmpty: 8.0, Smooth: 0.25, Mono: 0.75,
		Snake: 2.2, Corner: 0.9, Edge: 0.15, Merge: 0.7, Max: 0.0,
		SnakeDecay: 0.9, EvalMode: 0,
	}
}

var pow35 [64]float64
var pow4 [64]float64

func init() {
	for i := 0; i < 64; i++ {
		pow35[i] = math.Pow(float64(i), 3.5)
		pow4[i] = math.Pow(float64(i), 4.0)
	}
}

var snakePaths [8][Cells]int
var snakeWeights [Cells]float64
var snakeDecayBuilt float64 = 0.9

func init() {
	var base [Cells]int
	for r := 0; r < N; r++ {
		for k := 0; k < N; k++ {
			c := k
			if r&1 == 1 {
				c = N - 1 - k
			}
			base[r*N+k] = r*N + c
		}
	}
	idx := 0
	for mirror := 0; mirror < 2; mirror++ {
		for rot := 0; rot < 4; rot++ {
			for i := 0; i < Cells; i++ {
				p := base[i]
				r, c := p/N, p%N
				if mirror == 1 {
					c = N - 1 - c
				}
				for t := 0; t < rot; t++ {
					r, c = c, N-1-r
				}
				snakePaths[idx][i] = r*N + c
			}
			idx++
		}
	}
	rebuildSnakeWeights(0.9)
}

func rebuildSnakeWeights(decay float64) {
	if decay == snakeDecayBuilt {
		return
	}
	p := 1.0
	sum := 0.0
	for i := 0; i < Cells; i++ {
		snakeWeights[i] = p
		sum += p
		p *= decay
	}
	for i := 0; i < Cells; i++ {
		snakeWeights[i] /= sum
	}
	snakeDecayBuilt = decay
}

type Metrics struct {
	Total    float64 `json:"total"`
	Empty    float64 `json:"empty"`
	Low      float64 `json:"low"`
	Smooth   float64 `json:"smooth"`
	Mono     float64 `json:"mono"`
	Snake    float64 `json:"snake"`
	Corner   float64 `json:"corner"`
	Edge     float64 `json:"edge"`
	Merge      float64 `json:"merge"`
	Sum        float64 `json:"sum"`
	Learned    bool    `json:"learned,omitempty"`
	LearnRows  float64 `json:"learnRows,omitempty"`
	LearnCols  float64 `json:"learnCols,omitempty"`
	LearnBlock float64 `json:"learnBlocks,omitempty"`
	Empties    int     `json:"empties"`
	MaxExp     int     `json:"maxExp"`
	MaxCell    int     `json:"maxCell"`
}

type nnWeights struct {
	Empty  float64
	Merge  float64
	Mono   float64
	Sum    float64
	Corner float64
}

var nnW = nnWeights{Empty: 270, Merge: 700, Mono: 47, Sum: 11, Corner: 0}

func nneonCore(rows Rows) (empties, merges int, mono, sumPow float64) {
	var cells [Cells]uint8
	for r := 0; r < N; r++ {
		row := rows[r]
		base := r * N
		for c := 0; c < N; c++ {
			e := uint8((row >> (6 * uint(c))) & rowMask)
			cells[base+c] = e
			if e == 0 {
				empties++
			} else {
				sumPow += pow35[e]
			}
		}
	}
	// rows
	for r := 0; r < N; r++ {
		base := r * N
		var monoL, monoR float64
		prev := cells[base]
		for c := 1; c < N; c++ {
			cur := cells[base+c]
			if cur != 0 && cur == prev {
				merges++
			}
			a, b := pow4[prev], pow4[cur]
			if prev > cur {
				monoL += a - b
			} else {
				monoR += b - a
			}
			prev = cur
		}
		if monoL < monoR {
			mono += monoL
		} else {
			mono += monoR
		}
	}
	// columns
	for c := 0; c < N; c++ {
		var monoL, monoR float64
		prev := cells[c]
		for r := 1; r < N; r++ {
			cur := cells[r*N+c]
			if cur != 0 && cur == prev {
				merges++
			}
			a, b := pow4[prev], pow4[cur]
			if prev > cur {
				monoL += a - b
			} else {
				monoR += b - a
			}
			prev = cur
		}
		if monoL < monoR {
			mono += monoL
		} else {
			mono += monoR
		}
	}
	return
}

var nnTable []float64

const nnHighMask uint32 = 0x30 | (0x30 << 6) | (0x30 << 12) | (0x30 << 18) | (0x30 << 24)

func lineHeur5(e [5]uint8) float64 {
	empty := 0.0
	merges := 0.0
	sumPow := 0.0
	for i := 0; i < 5; i++ {
		if e[i] == 0 {
			empty++
		} else {
			sumPow += pow35[e[i]]
		}
		if i > 0 && e[i] != 0 && e[i] == e[i-1] {
			merges++
		}
	}
	var monoL, monoR float64
	for i := 1; i < 5; i++ {
		a, b := pow4[e[i-1]], pow4[e[i]]
		if e[i-1] > e[i] {
			monoL += a - b
		} else {
			monoR += b - a
		}
	}
	mono := monoL
	if monoR < mono {
		mono = monoR
	}
	return nnW.Empty*empty + nnW.Merge*merges - nnW.Mono*mono - nnW.Sum*sumPow
}

func initNneonTable(force bool) {
	if !force && nnTable != nil {
		return
	}
	nnTable = make([]float64, 1<<20)
	for key := 0; key < 1<<20; key++ {
		var e [5]uint8
		k := key
		for i := 0; i < 5; i++ {
			e[i] = uint8(k & 15)
			k >>= 4
		}
		nnTable[key] = lineHeur5(e)
	}
}

func evalNneonLine(row uint32) float64 {
	if row&nnHighMask == 0 {
		key := (row & 0xF) | ((row >> 2) & 0xF0) | ((row >> 4) & 0xF00) |
			((row >> 6) & 0xF000) | ((row >> 8) & 0xF0000)
		return nnTable[key]
	}
	var e [5]uint8
	for i := 0; i < 5; i++ {
		e[i] = uint8((row >> (6 * uint(i))) & rowMask)
	}
	return lineHeur5(e)
}

func evaluateNneon(rows Rows) float64 {
	if nnTable == nil {
		initNneonTable(false)
	}
	t := transposeRows(rows)
	s := evalNneonLine(rows[0]) + evalNneonLine(rows[1]) + evalNneonLine(rows[2]) +
		evalNneonLine(rows[3]) + evalNneonLine(rows[4]) +
		evalNneonLine(t[0]) + evalNneonLine(t[1]) + evalNneonLine(t[2]) +
		evalNneonLine(t[3]) + evalNneonLine(t[4])
	if nnW.Corner != 0 {
		maxE := 0
		maxIdx := 0
		for r := 0; r < N; r++ {
			for c := 0; c < N; c++ {
				e := int((rows[r] >> (6 * uint(c))) & rowMask)
				if e > maxE {
					maxE = e
					maxIdx = r*N + c
				}
			}
		}
		mr, mc := maxIdx/N, maxIdx%N
		if (mr == 0 || mr == N-1) && (mc == 0 || mc == N-1) {
			s += nnW.Corner * float64(maxE)
		}
	}
	return s
}

func computeNneonMetrics(rows Rows, out *Metrics) {
	empties, merges, mono, sumPow := nneonCore(rows)
	empty := nnW.Empty * float64(empties)
	merge := nnW.Merge * float64(merges)
	monoPart := -nnW.Mono * mono
	sumPart := -nnW.Sum * sumPow
	maxE := 0
	maxIdx := 0
	for r := 0; r < N; r++ {
		for c := 0; c < N; c++ {
			e := int((rows[r] >> (6 * uint(c))) & rowMask)
			if e > maxE {
				maxE = e
				maxIdx = r*N + c
			}
		}
	}
	mr, mc := maxIdx/N, maxIdx%N
	cornerPart := 0.0
	if nnW.Corner != 0 && (mr == 0 || mr == N-1) && (mc == 0 || mc == N-1) {
		cornerPart = nnW.Corner * float64(maxE)
	}
	out.Total = empty + merge + monoPart + sumPart + cornerPart
	out.Empty = empty
	out.Merge = merge
	out.Mono = monoPart
	out.Sum = sumPart
	out.Corner = cornerPart
	out.Empties = empties
	out.MaxExp = maxE
	out.MaxCell = maxIdx
}

func computeMetrics(rows Rows, w Weights, out *Metrics) {
	if w.EvalMode == 2 {
		computeLearnedMetrics(rows, out)
		return
	}
	if w.EvalMode == 1 {
		computeNneonMetrics(rows, out)
		return
	}
	var cells [Cells]uint8
	empties := 0
	maxE := 0
	maxIdx := 0
	for r := 0; r < N; r++ {
		row := rows[r]
		for c := 0; c < N; c++ {
			e := uint8((row >> (6 * c)) & rowMask)
			cells[r*N+c] = e
			if e == 0 {
				empties++
			}
			if int(e) > maxE {
				maxE = int(e)
				maxIdx = r*N + c
			}
		}
	}
	smooth := 0
	merges := 0
	mono := 0
	for r := 0; r < N; r++ {
		inc, dec := 0, 0
		for c := 0; c < N; c++ {
			i := r*N + c
			e := int(cells[i])
			if c+1 < N {
				e2 := int(cells[i+1])
				if e != 0 && e2 != 0 {
					d := e - e2
					if d < 0 {
						d = -d
					}
					smooth += d
					if e == e2 {
						merges++
					}
				}
				if e > e2 {
					dec += e - e2
				} else {
					inc += e2 - e
				}
			}
		}
		if inc < dec {
			mono += inc
		} else {
			mono += dec
		}
	}
	for c := 0; c < N; c++ {
		inc, dec := 0, 0
		for r := 0; r < N; r++ {
			i := r*N + c
			e := int(cells[i])
			if r+1 < N {
				e2 := int(cells[i+N])
				if e != 0 && e2 != 0 {
					d := e - e2
					if d < 0 {
						d = -d
					}
					smooth += d
					if e == e2 {
						merges++
					}
				}
				if e > e2 {
					dec += e - e2
				} else {
					inc += e2 - e
				}
			}
		}
		if inc < dec {
			mono += inc
		} else {
			mono += dec
		}
	}
	bestSnake := -math.MaxFloat64
	for p := 0; p < snakeEvalN; p++ {
		s := 0.0
		path := &snakePaths[p]
		for i := 0; i < Cells; i++ {
			s += float64(cells[path[i]]) * snakeWeights[i]
		}
		if s > bestSnake {
			bestSnake = s
		}
	}
	mr, mc := maxIdx/N, maxIdx%N
	corner := 0
	if (mr == 0 || mr == N-1) && (mc == 0 || mc == N-1) {
		corner = maxE
	}
	edge := 0
	if mr == 0 || mr == N-1 || mc == 0 || mc == N-1 {
		edge = maxE
	}
	low := 0.0
	if empties < 3 {
		low = float64(3-empties) * w.LowEmpty
	}
	total := float64(empties)*w.Empty + low - float64(smooth)*w.Smooth - float64(mono)*w.Mono +
		bestSnake*w.Snake + float64(corner)*w.Corner + float64(edge)*w.Edge +
		float64(merges)*w.Merge + float64(maxE)*w.Max
	out.Total = total
	out.Empty = float64(empties) * w.Empty
	out.Low = low
	out.Smooth = -float64(smooth) * w.Smooth
	out.Mono = -float64(mono) * w.Mono
	out.Snake = bestSnake * w.Snake
	out.Corner = float64(corner) * w.Corner
	out.Edge = float64(edge) * w.Edge
	out.Merge = float64(merges) * w.Merge
	out.Empties = empties
	out.MaxExp = maxE
	out.MaxCell = maxIdx
}

func evaluateRows(rows Rows, w Weights) float64 {
	if w.EvalMode == 2 {
		return learnPlayerValueRows(rows)
	}
	if w.EvalMode == 1 {
		return evaluateNneon(rows)
	}
	return evaluateFast(rows, w)
}

func learnPlayerValueRows(rows Rows) float64 {
	if learnModel == nil {
		return evaluateNneon(rows)
	}
	best := negInf
	for d := 0; d < 4; d++ {
		after, moved, reward := moveRowsReward(rows, d)
		if !moved {
			continue
		}
		v := reward + float64(learnModel.valueRows(after))
		if v > best {
			best = v
		}
	}
	if best == negInf {
		return terminalValue
	}
	return best
}

func slideLeftGain(row uint32) (uint32, float64) {
	var out uint32
	pos := uint(0)
	var prev uint32
	prevPos := uint(0)
	gain := 0.0
	for i := uint(0); i < 5; i++ {
		e := (row >> (6 * i)) & rowMask
		if e == 0 {
			continue
		}
		if prev != 0 && prev == e && e < 63 {
			sh := 6 * prevPos
			out = (out &^ (uint32(63) << sh)) | ((e + 1) << sh)
			gain += rewardVals[e+1]
			prev = 0
		} else {
			out |= e << (6 * pos)
			if e == 63 {
				prev = 0
			} else {
				prev = e
			}
			prevPos = pos
			pos++
		}
	}
	return out, gain
}

func slideRightGain(row uint32) (uint32, float64) {
	var out uint32
	pos := 4
	var prev uint32
	prevPos := 0
	gain := 0.0
	for i := 4; i >= 0; i-- {
		e := (row >> (6 * uint(i))) & rowMask
		if e == 0 {
			continue
		}
		if prev != 0 && prev == e && e < 63 {
			sh := 6 * uint(prevPos)
			out = (out &^ (uint32(63) << sh)) | ((e + 1) << sh)
			gain += rewardVals[e+1]
			prev = 0
		} else {
			out |= e << (6 * uint(pos))
			if e == 63 {
				prev = 0
			} else {
				prev = e
			}
			prevPos = pos
			pos--
		}
	}
	return out, gain
}

func moveRowsReward(rows Rows, dir int) (Rows, bool, float64) {
	var out Rows
	gain := 0.0
	switch dir {
	case 3:
		var g0, g1, g2, g3, g4 float64
		out[0], g0 = slideLeftGain(rows[0])
		out[1], g1 = slideLeftGain(rows[1])
		out[2], g2 = slideLeftGain(rows[2])
		out[3], g3 = slideLeftGain(rows[3])
		out[4], g4 = slideLeftGain(rows[4])
		gain = g0 + g1 + g2 + g3 + g4
	case 1:
		var g0, g1, g2, g3, g4 float64
		out[0], g0 = slideRightGain(rows[0])
		out[1], g1 = slideRightGain(rows[1])
		out[2], g2 = slideRightGain(rows[2])
		out[3], g3 = slideRightGain(rows[3])
		out[4], g4 = slideRightGain(rows[4])
		gain = g0 + g1 + g2 + g3 + g4
	case 0:
		t := transposeRows(rows)
		var g0, g1, g2, g3, g4 float64
		t[0], g0 = slideLeftGain(t[0])
		t[1], g1 = slideLeftGain(t[1])
		t[2], g2 = slideLeftGain(t[2])
		t[3], g3 = slideLeftGain(t[3])
		t[4], g4 = slideLeftGain(t[4])
		gain = g0 + g1 + g2 + g3 + g4
		out = transposeRows(t)
	default:
		t := transposeRows(rows)
		var g0, g1, g2, g3, g4 float64
		t[0], g0 = slideRightGain(t[0])
		t[1], g1 = slideRightGain(t[1])
		t[2], g2 = slideRightGain(t[2])
		t[3], g3 = slideRightGain(t[3])
		t[4], g4 = slideRightGain(t[4])
		gain = g0 + g1 + g2 + g3 + g4
		out = transposeRows(t)
	}
	return out, out != rows, gain
}

// Hot-path evaluator; avoids filling the full metrics struct.
func evaluateFast(rows Rows, w Weights) float64 {
	var cells [Cells]uint8
	empties := 0
	maxE := 0
	maxIdx := 0
	for r := 0; r < N; r++ {
		row := rows[r]
		base := r * N
		for c := 0; c < N; c++ {
			e := uint8((row >> (6 * uint(c))) & rowMask)
			cells[base+c] = e
			if e == 0 {
				empties++
			}
			if int(e) > maxE {
				maxE = int(e)
				maxIdx = base + c
			}
		}
	}
	smooth := 0
	merges := 0
	mono := 0
	for r := 0; r < N; r++ {
		inc, dec := 0, 0
		base := r * N
		prev := int(cells[base])
		for c := 1; c < N; c++ {
			cur := int(cells[base+c])
			if prev != 0 && cur != 0 {
				d := prev - cur
				if d < 0 {
					d = -d
				}
				smooth += d
				if prev == cur {
					merges++
				}
			}
			if prev > cur {
				dec += prev - cur
			} else {
				inc += cur - prev
			}
			prev = cur
		}
		if inc < dec {
			mono += inc
		} else {
			mono += dec
		}
	}
	for c := 0; c < N; c++ {
		inc, dec := 0, 0
		prev := int(cells[c])
		for r := 1; r < N; r++ {
			cur := int(cells[r*N+c])
			if prev != 0 && cur != 0 {
				d := prev - cur
				if d < 0 {
					d = -d
				}
				smooth += d
				if prev == cur {
					merges++
				}
			}
			if prev > cur {
				dec += prev - cur
			} else {
				inc += cur - prev
			}
			prev = cur
		}
		if inc < dec {
			mono += inc
		} else {
			mono += dec
		}
	}
	bestSnake := -math.MaxFloat64
	if w.Snake != 0 {
		for p := 0; p < snakeEvalN; p++ {
			s := 0.0
			path := &snakePaths[p]
			for i := 0; i < Cells; i++ {
				s += float64(cells[path[i]]) * snakeWeights[i]
			}
			if s > bestSnake {
				bestSnake = s
			}
		}
	} else {
		bestSnake = 0
	}
	mr, mc := maxIdx/N, maxIdx%N
	corner := 0
	if (mr == 0 || mr == N-1) && (mc == 0 || mc == N-1) {
		corner = maxE
	}
	edge := 0
	if mr == 0 || mr == N-1 || mc == 0 || mc == N-1 {
		edge = maxE
	}
	total := float64(empties)*w.Empty - float64(smooth)*w.Smooth - float64(mono)*w.Mono +
		bestSnake*w.Snake + float64(corner)*w.Corner + float64(edge)*w.Edge +
		float64(merges)*w.Merge + float64(maxE)*w.Max
	if empties < 3 {
		total += float64(3-empties) * w.LowEmpty
	}
	return total
}

// ---------- packed move generation ----------
func slideLeft(row uint32) uint32 {
	var out uint32
	pos := uint(0)
	var prev uint32
	prevPos := uint(0)
	for i := uint(0); i < 5; i++ {
		e := (row >> (6 * i)) & rowMask
		if e == 0 {
			continue
		}
		if prev != 0 && prev == e && e < 63 {
			sh := 6 * prevPos
			out = (out &^ (uint32(63) << sh)) | ((e + 1) << sh)
			prev = 0
		} else {
			out |= e << (6 * pos)
			if e == 63 {
				prev = 0
			} else {
				prev = e
			}
			prevPos = pos
			pos++
		}
	}
	return out
}

func slideRight(row uint32) uint32 {
	var out uint32
	pos := 4
	var prev uint32
	prevPos := 0
	for i := 4; i >= 0; i-- {
		e := (row >> (6 * uint(i))) & rowMask
		if e == 0 {
			continue
		}
		if prev != 0 && prev == e && e < 63 {
			sh := 6 * uint(prevPos)
			out = (out &^ (uint32(63) << sh)) | ((e + 1) << sh)
			prev = 0
		} else {
			out |= e << (6 * uint(pos))
			if e == 63 {
				prev = 0
			} else {
				prev = e
			}
			prevPos = pos
			pos--
		}
	}
	return out
}

func transposeRows(r Rows) Rows {
	var out Rows
	for c := 0; c < N; c++ {
		sh := uint(6 * c)
		out[c] = ((r[0] >> sh) & rowMask) |
			(((r[1] >> sh) & rowMask) << 6) |
			(((r[2] >> sh) & rowMask) << 12) |
			(((r[3] >> sh) & rowMask) << 18) |
			(((r[4] >> sh) & rowMask) << 24)
	}
	return out
}

func moveRows(rows Rows, dir int) (Rows, bool) {
	var out Rows
	switch dir {
	case 3:
		out[0], out[1], out[2], out[3], out[4] = slideLeft(rows[0]), slideLeft(rows[1]), slideLeft(rows[2]), slideLeft(rows[3]), slideLeft(rows[4])
	case 1:
		out[0], out[1], out[2], out[3], out[4] = slideRight(rows[0]), slideRight(rows[1]), slideRight(rows[2]), slideRight(rows[3]), slideRight(rows[4])
	case 0:
		t := transposeRows(rows)
		t[0], t[1], t[2], t[3], t[4] = slideLeft(t[0]), slideLeft(t[1]), slideLeft(t[2]), slideLeft(t[3]), slideLeft(t[4])
		out = transposeRows(t)
	default:
		t := transposeRows(rows)
		t[0], t[1], t[2], t[3], t[4] = slideRight(t[0]), slideRight(t[1]), slideRight(t[2]), slideRight(t[3]), slideRight(t[4])
		out = transposeRows(t)
	}
	return out, out != rows
}

func packBoard(b Board) (Rows, bool) {
	var rows Rows
	for r := 0; r < N; r++ {
		var v uint32
		for c := 0; c < N; c++ {
			e := b[r*N+c]
			if e > 60 {
				return rows, false
			}
			v |= uint32(e) << (6 * c)
		}
		rows[r] = v
	}
	return rows, true
}

func unpackRows(rows Rows) Board {
	var b Board
	for r := 0; r < N; r++ {
		for c := 0; c < N; c++ {
			b[r*N+c] = uint16((rows[r] >> (6 * c)) & rowMask)
		}
	}
	return b
}

func setPackedCell(rows *Rows, cell, exp int) {
	r := cell / N
	sh := uint(6 * (cell % N))
	rows[r] = (rows[r] &^ (uint32(63) << sh)) | (uint32(exp) << sh)
}

func countEmptyRows(rows Rows) int {
	n := 0
	for r := 0; r < N; r++ {
		for c := 0; c < N; c++ {
			if ((rows[r] >> (6 * uint(c))) & rowMask) == 0 {
				n++
			}
		}
	}
	return n
}

func rowsEqual(a, b Rows) bool { return a == b }

// ---------- transposition table ----------
type TT struct {
	keys []uint64
	vals []float64
	mask uint64
}

func newTT(bits uint) *TT {
	n := uint64(1) << bits
	return &TT{keys: make([]uint64, n), vals: make([]float64, n), mask: n - 1}
}

func mix64(x uint64) uint64 {
	x += 0x9e3779b97f4a7c15
	x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9
	x = (x ^ (x >> 27)) * 0x94d049bb133111eb
	return x ^ (x >> 31)
}

func hashRows(r Rows) uint64 {
	h := uint64(0xcbf29ce484222325)
	for i := 0; i < N; i++ {
		h ^= uint64(r[i])
		h *= 0x100000001b3
		h = bits.RotateLeft64(h, 27)
	}
	return mix64(h)
}

func ttKey(hash uint64, depth int, typ uint64) uint64 {
	k := mix64(hash ^ mix64((uint64(depth)<<1)|typ|0x8000000000000000))
	if k == 0 {
		return 1
	}
	return k
}

func (t *TT) get(key uint64) (float64, bool) {
	idx := key & t.mask
	if t.keys[idx] == key && key != 0 {
		return t.vals[idx], true
	}
	return 0, false
}

func (t *TT) put(key uint64, val float64) {
	idx := key & t.mask
	t.keys[idx] = key
	t.vals[idx] = val
}

// ---------- search ----------
type SearchOptions struct {
	BudgetMs      float64
	MaxDepth      int
	FixedDepth    int
	Trace         bool
	SampleDepth   int
	SampleK       int
	Threads           int
	Adaptive          bool
	AdaptiveBase      int
	AdaptiveEmpty     int
	AdaptiveDeepEmpty int
}

type Searcher struct {
	tt       *TT
	nodes    uint64
	deadline time.Time
	abort    *int32
	w        Weights
	opts     SearchOptions
}

var errAbort = errors.New("search aborted")

func (s *Searcher) tick() {
	if s.nodes&1023 == 0 {
		if s.abort != nil && atomic.LoadInt32(s.abort) != 0 {
			panic(errAbort)
		}
		if !s.deadline.IsZero() && time.Now().After(s.deadline) {
			panic(errAbort)
		}
	}
}

func (s *Searcher) playerValue(rows Rows, depth int) float64 {
	s.nodes++
	s.tick()
	if depth <= 0 {
		if s.w.EvalMode == 2 {
			return learnPlayerValueRows(rows)
		}
		return evaluateRows(rows, s.w)
	}
	h := hashRows(rows)
	key := ttKey(h, depth, 0)
	if v, ok := s.tt.get(key); ok {
		return v
	}
	best := negInf
	if s.w.EvalMode == 2 {
		for d := 0; d < 4; d++ {
			after, moved, reward := moveRowsReward(rows, d)
			if !moved {
				continue
			}
			v := reward + s.chanceValue(after, depth)
			if v > best {
				best = v
			}
		}
	} else {
		for d := 0; d < 4; d++ {
			after, moved := moveRows(rows, d)
			if !moved {
				continue
			}
			v := s.chanceValue(after, depth)
			if v > best {
				best = v
			}
		}
	}
	if best == negInf {
		best = terminalValue
	}
	s.tt.put(key, best)
	return best
}

func (s *Searcher) chanceValue(after Rows, depth int) float64 {
	return s.chanceValueMode(after, depth, true)
}

func (s *Searcher) chanceValueRoot(after Rows, depth int) float64 {
	return s.chanceValueMode(after, depth, false)
}

func (s *Searcher) chanceValueMode(after Rows, depth int, allowSample bool) float64 {
	s.nodes++
	s.tick()
	h := hashRows(after)
	key := ttKey(h, depth, 1)
	if v, ok := s.tt.get(key); ok {
		return v
	}
	var empties [Cells]int
	ecount := 0
	for r := 0; r < N; r++ {
		row := after[r]
		for c := 0; c < N; c++ {
			if ((row >> (6 * uint(c))) & rowMask) == 0 {
				empties[ecount] = r*N + c
				ecount++
			}
		}
	}
	if ecount == 0 {
		v := s.playerValue(after, depth-1)
		s.tt.put(key, v)
		return v
	}
	// Stratified chance sampling for deeper plies. Root chance nodes stay exact
	// so candidate values match the per-spawn trace values shown in the UI.
	sampleN := ecount
	if allowSample && s.opts.SampleK > 0 && depth >= s.opts.SampleDepth && ecount > s.opts.SampleK {
		sampleN = s.opts.SampleK
	}
	w2 := 0.9 / float64(sampleN)
	w4 := 0.1 / float64(sampleN)
	sum := 0.0
	step := float64(ecount) / float64(sampleN)
	for j := 0; j < sampleN; j++ {
		var cell int
		if sampleN == ecount {
			cell = empties[j]
		} else {
			idx := int(float64(j) * step)
			if idx >= ecount {
				idx = ecount - 1
			}
			cell = empties[idx]
		}
		child := after
		setPackedCell(&child, cell, 1)
		sum += w2 * s.playerValue(child, depth-1)
		child = after
		setPackedCell(&child, cell, 2)
		sum += w4 * s.playerValue(child, depth-1)
	}
	s.tt.put(key, sum)
	return sum
}

func (s *Searcher) bestDirAt(rows Rows, depth int) int {
	if depth <= 0 {
		return -1
	}
	best := negInf
	bestDir := -1
	if s.w.EvalMode == 2 {
		for d := 0; d < 4; d++ {
			after, moved, reward := moveRowsReward(rows, d)
			if !moved {
				continue
			}
			v := reward + s.chanceValue(after, depth)
			if v > best {
				best = v
				bestDir = d
			}
		}
		return bestDir
	}
	for d := 0; d < 4; d++ {
		after, moved := moveRows(rows, d)
		if !moved {
			continue
		}
		v := s.chanceValue(after, depth)
		if v > best {
			best = v
			bestDir = d
		}
	}
	return bestDir
}

// ---------- decisions & trace ----------
type CandSummary struct {
	Dir   int     `json:"dir"`
	Value float64 `json:"value"`
	Gain  string  `json:"gain"`
}

type ThinkSummary struct {
	Dir        int           `json:"dir"`
	Value      float64       `json:"value"`
	Depth      int           `json:"depth"`
	Nodes      uint64        `json:"nodes"`
	ElapsedMs  float64       `json:"elapsedMs"`
	NPS        int64         `json:"nps"`
	Candidates []CandSummary `json:"candidates"`
	Eval       *Metrics      `json:"eval"`
	EmptyCount int           `json:"emptyCount"`
}

type CandidateTrace struct {
	Dir   int      `json:"dir"`
	Value float64  `json:"value"`
	Gain  string   `json:"gain"`
	After Board    `json:"-"`
	Eval  Metrics  `json:"eval"`
}

type SpawnOutcome struct {
	Cell    int     `json:"cell"`
	Exp     int     `json:"exp"`
	Prob    float64 `json:"prob"`
	Value   float64 `json:"value"`
	NextDir int     `json:"nextDir"`
}

type ThinkTrace struct {
	Version    int              `json:"version"`
	Dir        int              `json:"dir"`
	Value      float64          `json:"value"`
	Depth      int              `json:"depth"`
	Nodes      uint64           `json:"nodes"`
	ElapsedMs  float64          `json:"elapsedMs"`
	NPS        int64            `json:"nps"`
	Candidates []CandidateTrace `json:"candidates"`
	Spawns     []SpawnOutcome   `json:"spawns"`
	EmptyCount int              `json:"emptyCount"`
	Eval       Metrics          `json:"eval"`
}

type Record struct {
	Before    Board
	AfterMove Board
	After     Board
	Dir       int
	Spawn     Spawn
	Gained    string
	Score     string
	MaxExp    int
	CandVals  [4]float64
	CandEval  [4][4]float32
	Depth     int
	Nodes     uint64
	MS        float64
	Value     float64
	Spawns    []SpawnOutcome
}

type Decision struct {
	Dir       int
	Value     float64
	Trace     *ThinkTrace
	ElapsedMs float64
	SearchMs  float64
	Nodes     uint64
	Depth     int
	Fallback  bool
}

type AI struct {
	W       Weights
	workers []*Searcher
}

func newAI(workerCount int, ttBits uint) *AI {
	if workerCount < 1 {
		workerCount = 1
	}
	if workerCount > 4 {
		workerCount = 4
	}
	ai := &AI{W: defaultWeights()}
	for i := 0; i < workerCount; i++ {
		ai.workers = append(ai.workers, &Searcher{tt: newTT(ttBits), w: ai.W})
	}
	return ai
}

func gainFromCoreMove(cm CoreMove) string {
	var gain, v, one big.Int
	one.SetInt64(1)
	for i := 0; i < cm.MergeCount; i++ {
		v.Lsh(&one, uint(cm.Merges[i]))
		gain.Add(&gain, &v)
	}
	return gain.String()
}

type rootJob struct {
	dir    int
	after  Rows
	reward float64
	cells  []int
	worker *Searcher
	value  float64
	nodes  uint64
	ok     bool
}

type rootTask struct {
	jobIndex int
	dir      int
	after    Rows
	cells    []int
	total    int
	first    bool
	worker   *Searcher
	value    float64
	nodes    uint64
	ok       bool
}

func emptyCellsRows(rows Rows) []int {
	out := make([]int, 0, 12)
	for r := 0; r < N; r++ {
		row := rows[r]
		for c := 0; c < N; c++ {
			if ((row >> (6 * uint(c))) & rowMask) == 0 {
				out = append(out, r*N+c)
			}
		}
	}
	return out
}

// Partial root chance value for a subset of empty cells; weights are normalized
// by totalEmpty so summing all chunks equals the full expectation.
func (s *Searcher) chanceValueChunk(after Rows, depth int, cells []int, totalEmpty int) float64 {
	s.nodes++
	s.tick()
	w2 := 0.9 / float64(totalEmpty)
	w4 := 0.1 / float64(totalEmpty)
	sum := 0.0
	for _, cell := range cells {
		child := after
		setPackedCell(&child, cell, 1)
		sum += w2 * s.playerValue(child, depth-1)
		child = after
		setPackedCell(&child, cell, 2)
		sum += w4 * s.playerValue(child, depth-1)
	}
	return sum
}

func (ai *AI) chooseMove(board Board, opts SearchOptions) Decision {
	t0 := time.Now()
	rootRows, ok := packBoard(board)
	if !ok {
		return ai.chooseMoveFallback(board)
	}
	if opts.MaxDepth <= 0 {
		opts.MaxDepth = 4
	}
	if opts.Threads < 1 {
		opts.Threads = len(ai.workers)
	}
	if opts.Threads > len(ai.workers) {
		opts.Threads = len(ai.workers)
	}
	// legal root jobs
	jobs := make([]rootJob, 0, 4)
	for d := 0; d < 4; d++ {
		if ai.W.EvalMode == 2 {
			after, moved, reward := moveRowsReward(rootRows, d)
			if moved {
				jobs = append(jobs, rootJob{dir: d, after: after, reward: reward, cells: emptyCellsRows(after)})
			}
		} else {
			after, moved := moveRows(rootRows, d)
			if moved {
				jobs = append(jobs, rootJob{dir: d, after: after, cells: emptyCellsRows(after)})
			}
		}
	}
	if len(jobs) == 0 {
		return Decision{Dir: -1}
	}
	startDepth := opts.FixedDepth
	if startDepth < 1 {
		startDepth = 1
	}
	endDepth := opts.MaxDepth
	if opts.FixedDepth > 0 {
		endDepth = opts.FixedDepth
	}
	if opts.Adaptive && opts.FixedDepth == 0 && opts.AdaptiveEmpty > 0 {
		base := opts.AdaptiveBase
		if base < 1 {
			base = 2
		}
		empties := countEmptyRows(rootRows)
		if empties > opts.AdaptiveEmpty {
			if endDepth > base {
				endDepth = base
			}
		} else if opts.AdaptiveDeepEmpty > 0 && endDepth > base+1 && empties > opts.AdaptiveDeepEmpty {
			endDepth = base + 1
		}
	}
	var deadline time.Time
	if opts.FixedDepth <= 0 && opts.BudgetMs > 0 {
		deadline = t0.Add(time.Duration(opts.BudgetMs * float64(time.Millisecond)))
	}
	var lastVals [4]float64
	for i := range lastVals {
		lastVals[i] = negInf
	}
	lastDepth := 0
	totalNodes := uint64(0)
	completed := false

	runIteration := func(depth int) (vals [4]float64, nodes uint64, allOK bool) {
		for i := range vals {
			vals[i] = negInf
		}
		var sharedAbort int32
		// At deeper plies, split each root move's chance outcomes across workers.
		splits := 1
		if depth >= 2 && opts.Threads > len(jobs) {
			splits = opts.Threads / len(jobs)
			if splits > 3 {
				splits = 3
			}
		}
		tasks := make([]rootTask, 0, len(jobs)*splits)
		for ji := range jobs {
			j := &jobs[ji]
			if splits <= 1 || len(j.cells) <= 1 {
				tasks = append(tasks, rootTask{
					jobIndex: ji, dir: j.dir, after: j.after, cells: j.cells,
					total: len(j.cells), first: true,
				})
				continue
			}
			n := splits
			if n > len(j.cells) {
				n = len(j.cells)
			}
			chunks := make([][]int, n)
			for ci, cell := range j.cells {
				chunks[ci%n] = append(chunks[ci%n], cell)
			}
			for k := 0; k < n; k++ {
				if len(chunks[k]) == 0 {
					continue
				}
				tasks = append(tasks, rootTask{
					jobIndex: ji, dir: j.dir, after: j.after, cells: chunks[k],
					total: len(j.cells), first: k == 0,
				})
			}
		}
		var wg sync.WaitGroup
		poolCh := make(chan *Searcher, opts.Threads)
		for i := 0; i < opts.Threads; i++ {
			poolCh <- ai.workers[i]
		}
		for ti := range tasks {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				t := &tasks[idx]
				s := <-poolCh
				defer func() { poolCh <- s }()
				t.worker = s
				s.nodes = 0
				s.deadline = deadline
				s.abort = &sharedAbort
				s.opts = opts
				s.w = ai.W
				okTask := true
				func() {
					defer func() {
						if r := recover(); r != nil {
							if r == errAbort {
								okTask = false
								atomic.StoreInt32(&sharedAbort, 1)
							} else {
								panic(r)
							}
						}
					}()
					if t.total == 0 {
						t.value = s.chanceValueRoot(t.after, depth)
					} else {
						t.value = s.chanceValueChunk(t.after, depth, t.cells, t.total)
					}
				}()
				t.nodes = s.nodes
				t.ok = okTask
			}(ti)
		}
		wg.Wait()
		jobSum := make([]float64, len(jobs))
		jobNodes := make([]uint64, len(jobs))
		jobOK := make([]bool, len(jobs))
		for i := range jobOK {
			jobOK[i] = true
		}
		for ti := range tasks {
			t := &tasks[ti]
			jobSum[t.jobIndex] += t.value
			jobNodes[t.jobIndex] += t.nodes
			if t.first && t.worker != nil {
				jobs[t.jobIndex].worker = t.worker
			}
			if !t.ok {
				jobOK[t.jobIndex] = false
			}
		}
		allOK = true
		for ji := range jobs {
			j := &jobs[ji]
			v := jobSum[ji]
			if ai.W.EvalMode == 2 {
				v += j.reward
			}
			j.value = v
			j.nodes = jobNodes[ji]
			j.ok = jobOK[ji]
			vals[j.dir] = v
			nodes += jobNodes[ji]
			if !j.ok {
				allOK = false
			}
		}
		return vals, nodes, allOK
	}

	for depth := startDepth; depth <= endDepth; depth++ {
		vals, nodes, allOK := runIteration(depth)
		totalNodes += nodes
		if allOK {
			lastVals = vals
			lastDepth = depth
			completed = true
			if opts.FixedDepth > 0 {
				break
			}
			if !deadline.IsZero() && time.Now().After(deadline) {
				break
			}
		} else {
			break
		}
	}
	if !completed {
		// Force a cheap depth-1 iteration even if the budget was exhausted.
		deadline = time.Time{}
		vals, nodes, allOK := runIteration(1)
		totalNodes += nodes
		lastVals = vals
		lastDepth = 1
		completed = allOK
	}
	best := negInf
	bestDir := -1
	for d := 0; d < 4; d++ {
		if lastVals[d] > best {
			best = lastVals[d]
			bestDir = d
		}
	}
	if bestDir < 0 {
		return Decision{Dir: -1, ElapsedMs: float64(time.Since(t0).Microseconds()) / 1000}
	}
	searchMs := float64(time.Since(t0).Microseconds()) / 1000
	dec := Decision{
		Dir: bestDir, Value: best, Depth: lastDepth, Nodes: totalNodes,
		ElapsedMs: searchMs, SearchMs: searchMs,
	}
	if !opts.Trace {
		return dec
	}
	// Build candidates.
	cands := make([]CandidateTrace, 0, 4)
	for d := 0; d < 4; d++ {
		if lastVals[d] <= negInf/2 {
			continue
		}
		cm := moveBoard(board, d)
		if !cm.Moved {
			continue
		}
		afterRows, _ := packBoard(cm.Board)
		var m Metrics
		computeMetrics(afterRows, ai.W, &m)
		cands = append(cands, CandidateTrace{
			Dir: d, Value: lastVals[d], Gain: gainFromCoreMove(cm), After: cm.Board, Eval: m,
		})
	}
	// sort by value desc (simple insertion)
	for i := 1; i < len(cands); i++ {
		for j := i; j > 0 && cands[j].Value > cands[j-1].Value; j-- {
			cands[j], cands[j-1] = cands[j-1], cands[j]
		}
	}
	chosenAfter := moveBoard(board, bestDir).Board
	chosenAfterRows, _ := packBoard(chosenAfter)
	chosenReward := 0.0
	if ai.W.EvalMode == 2 {
		_, _, chosenReward = moveRowsReward(rootRows, bestDir)
	}
	spawns := make([]SpawnOutcome, 0, 32)
	empties := make([]int, 0, 25)
	for i := 0; i < Cells; i++ {
		if chosenAfter[i] == 0 {
			empties = append(empties, i)
		}
	}
	emptyCount := len(empties)
	traceNodes := uint64(0)
	if emptyCount > 0 {
		type traceJob struct {
			cell, exp int
			child     Rows
			value     float64
			next      int
			nodes     uint64
		}
		tjobs := make([]traceJob, 0, emptyCount*2)
		for _, cell := range empties {
			for t := 0; t < 2; t++ {
				exp := t + 1
				child := chosenAfterRows
				setPackedCell(&child, cell, exp)
				tjobs = append(tjobs, traceJob{cell: cell, exp: exp, child: child})
			}
		}
		poolCh := make(chan *Searcher, len(ai.workers))
		for _, w := range ai.workers {
			poolCh <- w
		}
		var wg sync.WaitGroup
		for ti := range tjobs {
			wg.Add(1)
			go func(idx int) {
				defer wg.Done()
				s := <-poolCh
				defer func() { poolCh <- s }()
				tj := &tjobs[idx]
				s.nodes = 0
				s.deadline = time.Time{}
				s.abort = nil
				s.opts = opts
				s.w = ai.W
				tj.value = s.playerValue(tj.child, lastDepth-1) + chosenReward
				tj.next = s.bestDirAt(tj.child, lastDepth-1)
				tj.nodes = s.nodes
			}(ti)
		}
		wg.Wait()
		for ti := range tjobs {
			tj := &tjobs[ti]
			prob := 0.1 / float64(emptyCount)
			if tj.exp == 1 {
				prob = 0.9 / float64(emptyCount)
			}
			spawns = append(spawns, SpawnOutcome{
				Cell: tj.cell, Exp: tj.exp, Prob: prob, Value: tj.value, NextDir: tj.next,
			})
			traceNodes += tj.nodes
		}
	}
	var chosenEval Metrics
	computeMetrics(chosenAfterRows, ai.W, &chosenEval)
	trace := &ThinkTrace{
		Version: 1, Dir: bestDir, Value: best, Depth: lastDepth,
		Nodes: totalNodes, ElapsedMs: searchMs,
		NPS: int64(float64(totalNodes) / (searchMs / 1000.0)),
		Candidates: cands, Spawns: spawns, EmptyCount: emptyCount, Eval: chosenEval,
	}
	dec.Trace = trace
	dec.ElapsedMs = float64(time.Since(t0).Microseconds()) / 1000
	dec.Nodes = totalNodes + traceNodes
	return dec
}

// Fallback for cells above the packed exponent limit; only used on abnormal boards.
func (ai *AI) chooseMoveFallback(board Board) Decision {
	best := -math.MaxFloat64
	bestDir := -1
	for d := 0; d < 4; d++ {
		cm := moveBoard(board, d)
		if !cm.Moved {
			continue
		}
		var rows Rows
		ok := true
		for r := 0; r < N; r++ {
			var v uint32
			for c := 0; c < N; c++ {
				e := cm.Board[r*N+c]
				if e > 63 {
					e = 63
				}
				v |= uint32(e) << (6 * c)
			}
			rows[r] = v
		}
		_ = ok
		val := evaluateRows(rows, ai.W)
		if val > best {
			best = val
			bestDir = d
		}
	}
	if bestDir < 0 {
		return Decision{Dir: -1}
	}
	return Decision{Dir: bestDir, Value: best, Depth: 1, Fallback: true}
}

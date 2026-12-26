package main

import (
	"math/big"
)

const (
	N     = 5
	Cells = N * N
)

// Board holds tile exponents: 0 = empty, k = 2^k. uint16 is far beyond any real 5x5 game.
type Board [Cells]uint16

type Spawn struct {
	Cell int `json:"cell"`
	Exp  int `json:"exp"`
}

type CoreMove struct {
	Board      Board
	Moved      bool
	Merges     [12]uint8
	MergeCount int
}

func lineCells(dir, n int) [N]int {
	var cells [N]int
	switch dir {
	case 3: // left
		for k := 0; k < N; k++ {
			cells[k] = n*N + k
		}
	case 1: // right
		for k := 0; k < N; k++ {
			cells[k] = n*N + (N - 1 - k)
		}
	case 0: // up
		for k := 0; k < N; k++ {
			cells[k] = k*N + n
		}
	default: // down
		for k := 0; k < N; k++ {
			cells[k] = (N - 1 - k)*N + n
		}
	}
	return cells
}

func moveBoard(b Board, dir int) CoreMove {
	res := CoreMove{}
	for n := 0; n < N; n++ {
		cells := lineCells(dir, n)
		var exps [N]uint16
		var from [N]int
		cnt := 0
		for k := 0; k < N; k++ {
			idx := cells[k]
			if b[idx] != 0 {
				exps[cnt] = b[idx]
				from[cnt] = idx
				cnt++
			}
		}
		pos := 0
		for i := 0; i < cnt; {
			dest := cells[pos]
			if i+1 < cnt && exps[i+1] == exps[i] {
				merged := exps[i] + 1
				res.Board[dest] = merged
				if res.MergeCount < len(res.Merges) {
					res.Merges[res.MergeCount] = uint8(merged)
					res.MergeCount++
				}
				res.Moved = true
				pos++
				i += 2
			} else {
				res.Board[dest] = exps[i]
				if from[i] != dest {
					res.Moved = true
				}
				pos++
				i++
			}
		}
	}
	return res
}

func hasMoves(b Board) bool {
	for r := 0; r < N; r++ {
		for c := 0; c < N; c++ {
			idx := r*N + c
			if b[idx] == 0 {
				return true
			}
			if c+1 < N && b[idx+1] == b[idx] {
				return true
			}
			if r+1 < N && b[idx+N] == b[idx] {
				return true
			}
		}
	}
	return false
}

func boardMaxExp(b Board) int {
	m := 0
	for i := 0; i < Cells; i++ {
		if int(b[i]) > m {
			m = int(b[i])
		}
	}
	return m
}

type RNG struct {
	State uint32
}

func newRNG(seed uint32) RNG {
	if seed == 0 {
		seed = 0x9e3779b9
	}
	return RNG{State: seed}
}

// Same mulberry32 stream as the browser engine.
func (r *RNG) Next() uint32 {
	r.State += 0x6d2b79f5
	t := r.State
	t = (t ^ (t >> 15)) * (t | 1)
	t ^= t + (t^(t>>7))*(t|61)
	return t ^ (t >> 14)
}

func (r *RNG) Float() float64 {
	return float64(r.Next()) / 4294967296.0
}

func (r *RNG) Intn(n int) int {
	return int(float64(r.Next()) / 4294967296.0 * float64(n))
}

func addRandomTile(b *Board, rng *RNG) Spawn {
	var empties [Cells]int
	cnt := 0
	for i := 0; i < Cells; i++ {
		if b[i] == 0 {
			empties[cnt] = i
			cnt++
		}
	}
	if cnt == 0 {
		return Spawn{Cell: -1, Exp: 0}
	}
	cell := empties[rng.Intn(cnt)]
	exp := 1
	if rng.Float() >= 0.9 {
		exp = 2
	}
	b[cell] = uint16(exp)
	return Spawn{Cell: cell, Exp: exp}
}

type Game struct {
	ID         uint64
	Seed       uint32
	Preset     string
	Board      Board
	Score      big.Int
	Moves      int
	MaxExp     int
	RNG        RNG
	Ended      bool
	Records    []Record
	LastThink  *ThinkSummary
}

func newGame(seed uint32, preset string) *Game {
	g := &Game{Seed: seed, Preset: preset, RNG: newRNG(seed)}
	addRandomTile(&g.Board, &g.RNG)
	addRandomTile(&g.Board, &g.RNG)
	g.MaxExp = boardMaxExp(g.Board)
	return g
}

func (g *Game) applyMove(dir int) (CoreMove, Spawn, bool) {
	// copy current board so we can keep before state in caller
	cm := moveBoard(g.Board, dir)
	if !cm.Moved {
		return cm, Spawn{Cell: -1, Exp: 0}, false
	}
	var gain big.Int
	one := big.NewInt(1)
	for i := 0; i < cm.MergeCount; i++ {
		var v big.Int
		v.Lsh(one, uint(cm.Merges[i]))
		gain.Add(&gain, &v)
	}
	g.Score.Add(&g.Score, &gain)
	sp := addRandomTile(&cm.Board, &g.RNG)
	g.Board = cm.Board
	g.Moves++
	if m := boardMaxExp(g.Board); m > g.MaxExp {
		g.MaxExp = m
	}
	if !hasMoves(g.Board) {
		g.Ended = true
	}
	return cm, sp, true
}

func (g *Game) scoreString() string {
	return g.Score.String()
}

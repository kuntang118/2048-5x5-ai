package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"math/rand"
	"os"
	"sync"
	"sync/atomic"
	"time"
)

// 5x5 n-tuple afterstate value model (TD(0), no neural layers).
// Patterns: 5 rows (5 cells), 5 columns (5 cells), 16 2x2 blocks (4 cells).
const (
	learnBase     uint32 = 18 // exponents 0..17 (up to 131072); larger values clamp
	learnScale           = 1000.0
	learnNumPat          = 26
)

type tuplePattern struct {
	Cells [5]uint8
	Len   uint8
}

type NTupleModel struct {
	Base     uint32
	Patterns []tuplePattern
	Tables   [][]float32
}

func buildPatterns5() []tuplePattern {
	pats := make([]tuplePattern, 0, learnNumPat)
	// rows
	for r := 0; r < N; r++ {
		var p tuplePattern
		p.Len = 5
		for c := 0; c < N; c++ {
			p.Cells[c] = uint8(r*N + c)
		}
		pats = append(pats, p)
	}
	// columns
	for c := 0; c < N; c++ {
		var p tuplePattern
		p.Len = 5
		for r := 0; r < N; r++ {
			p.Cells[r] = uint8(r*N + c)
		}
		pats = append(pats, p)
	}
	// 2x2 blocks
	for r := 0; r < N-1; r++ {
		for c := 0; c < N-1; c++ {
			var p tuplePattern
			p.Len = 4
			p.Cells[0] = uint8(r*N + c)
			p.Cells[1] = uint8(r*N + c + 1)
			p.Cells[2] = uint8((r+1)*N + c)
			p.Cells[3] = uint8((r+1)*N + c + 1)
			pats = append(pats, p)
		}
	}
	return pats
}

func newNTupleModel() *NTupleModel {
	return newNTupleModelBase(learnBase)
}

func newNTupleModelBase(base uint32) *NTupleModel {
	m := &NTupleModel{Base: base, Patterns: buildPatterns5()}
	m.Tables = make([][]float32, len(m.Patterns))
	for i, p := range m.Patterns {
		size := 1
		for j := 0; j < int(p.Len); j++ {
			size *= int(m.Base)
		}
		m.Tables[i] = make([]float32, size)
	}
	return m
}

// expandModel creates a larger-base model, preserving all weights whose indices
// only use exponents that existed in the old base.
func expandModel(old *NTupleModel, newBase uint32) *NTupleModel {
	if newBase <= old.Base {
		return old
	}
	nm := newNTupleModelBase(newBase)
	for p := range old.Patterns {
		pat := &old.Patterns[p]
		oldTab := old.Tables[p]
		newTab := nm.Tables[p]
		var digits [5]uint32
		for idxOld := 0; idxOld < len(oldTab); idxOld++ {
			w := oldTab[idxOld]
			if w == 0 {
				continue
			}
			k := uint32(idxOld)
			for j := int(pat.Len) - 1; j >= 0; j-- {
				digits[j] = k % old.Base
				k /= old.Base
			}
			idxNew := 0
			for j := 0; j < int(pat.Len); j++ {
				idxNew = idxNew*int(newBase) + int(digits[j])
			}
			newTab[idxNew] = w
		}
	}
	return nm
}

func (m *NTupleModel) indices(b *Board, out *[learnNumPat]uint32) {
	maxE := m.Base - 1
	for p := range m.Patterns {
		pat := &m.Patterns[p]
		var idx uint32
		for j := 0; j < int(pat.Len); j++ {
			e := uint32(b[pat.Cells[j]])
			if e > maxE {
				e = maxE
			}
			idx = idx*m.Base + e
		}
		out[p] = idx
	}
}

func (m *NTupleModel) valueFromIndices(idx *[learnNumPat]uint32) float32 {
	var sum float32
	for p := range m.Patterns {
		sum += m.Tables[p][idx[p]]
	}
	return sum
}

func (m *NTupleModel) valueBoard(b *Board) float32 {
	var idx [learnNumPat]uint32
	m.indices(b, &idx)
	return m.valueFromIndices(&idx)
}

func (m *NTupleModel) valueBoardWithIndices(b *Board, idx *[learnNumPat]uint32) float32 {
	m.indices(b, idx)
	return m.valueFromIndices(idx)
}

func (m *NTupleModel) valueRows(rows Rows) float32 {
	b := unpackRows(rows)
	return m.valueBoard(&b)
}

func (m *NTupleModel) update(idx *[learnNumPat]uint32, step float32) {
	for p := range m.Patterns {
		m.Tables[p][idx[p]] += step
	}
}

const modelMagic = "G2048NT1"

func (m *NTupleModel) save(path string) error {
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer f.Close()
	w := newBinWriterFile(f)
	_, _ = f.Write([]byte(modelMagic))
	w.u32(m.Base)
	w.u32(uint32(len(m.Patterns)))
	for _, p := range m.Patterns {
		w.u8(p.Len)
		for j := 0; j < 5; j++ {
			w.u8(p.Cells[j])
		}
	}
	if err := w.flush(); err != nil {
		return err
	}
	// weights
	buf := make([]byte, 1<<20)
	for _, tab := range m.Tables {
		for len(tab) > 0 {
			n := len(tab)
			if n > len(buf)/4 {
				n = len(buf) / 4
			}
			for i := 0; i < n; i++ {
				binary.LittleEndian.PutUint32(buf[i*4:], math.Float32bits(tab[i]))
			}
			if _, err := f.Write(buf[:n*4]); err != nil {
				return err
			}
			tab = tab[n:]
		}
	}
	return nil
}

func loadNTupleModel(path string) (*NTupleModel, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if len(data) < 8+8 || string(data[:8]) != modelMagic {
		return nil, errors.New("bad model magic")
	}
	base := binary.LittleEndian.Uint32(data[8:12])
	np := int(binary.LittleEndian.Uint32(data[12:16]))
	expected := buildPatterns5()
	if base < 17 || base > 20 || np != len(expected) {
		return nil, fmt.Errorf("model config mismatch: base=%d pats=%d", base, np)
	}
	off := 16
	m := &NTupleModel{Base: base, Patterns: expected, Tables: make([][]float32, np)}
	sizes := make([]int, np)
	for i := 0; i < np; i++ {
		if off+6 > len(data) {
			return nil, errors.New("truncated model header")
		}
		ln := data[off]
		off++
		if int(ln) != int(expected[i].Len) {
			return nil, errors.New("pattern len mismatch")
		}
		for j := 0; j < 5; j++ {
			if data[off] != expected[i].Cells[j] {
				return nil, errors.New("pattern cell mismatch")
			}
			off++
		}
		size := 1
		for j := 0; j < int(ln); j++ {
			size *= int(base)
		}
		sizes[i] = size
	}
	for i := 0; i < np; i++ {
		size := sizes[i]
		if off+size*4 > len(data) {
			return nil, errors.New("truncated model weights")
		}
		tab := make([]float32, size)
		for k := 0; k < size; k++ {
			tab[k] = math.Float32frombits(binary.LittleEndian.Uint32(data[off+k*4:]))
		}
		off += size * 4
		m.Tables[i] = tab
	}
	return m, nil
}

// binWriterFile adapts binWriter to an os.File without relying on package-private layout.
type binWriterFile struct {
	f   *os.File
	buf []byte
}

func newBinWriterFile(f *os.File) *binWriterFile {
	return &binWriterFile{f: f, buf: nil}
}
func (w *binWriterFile) u8(v uint8)  { w.buf = append(w.buf, v) }
func (w *binWriterFile) u32(v uint32) {
	var b [4]byte
	binary.LittleEndian.PutUint32(b[:], v)
	w.buf = append(w.buf, b[:]...)
}
func (w *binWriterFile) flush() error {
	if len(w.buf) == 0 {
		return nil
	}
	_, err := w.f.Write(w.buf)
	w.buf = w.buf[:0]
	return err
}

var learnModel *NTupleModel

var rewardVals [64]float64

func init() {
	for i := 1; i < 64; i++ {
		rewardVals[i] = math.Ldexp(1, i) / learnScale
	}
}

func computeLearnedMetrics(rows Rows, out *Metrics) {
	if learnModel == nil {
		out.Total = evaluateNneon(rows)
		return
	}
	b := unpackRows(rows)
	var idx [learnNumPat]uint32
	learnModel.indices(&b, &idx)
	var r, c, bl float64
	for p := 0; p < 5; p++ {
		r += float64(learnModel.Tables[p][idx[p]])
	}
	for p := 5; p < 10; p++ {
		c += float64(learnModel.Tables[p][idx[p]])
	}
	for p := 10; p < learnNumPat; p++ {
		bl += float64(learnModel.Tables[p][idx[p]])
	}
	out.Learned = true
	out.LearnRows = r
	out.LearnCols = c
	out.LearnBlock = bl
	out.Total = r + c + bl
	out.Empties = countEmptyRows(rows)
	out.MaxExp = boardMaxExp(b)
}

// ---------- training ----------
type TrainConfig struct {
	Minutes    float64
	Threads    int
	Alpha      float64
	AlphaFinal float64
	Epsilon    float64
	Scale      float64
	OutPath    string
	InitPath   string
	MaxGames   int64
	MC         bool
	Lambda     float64
	TargetBase uint32
}

type moveOption struct {
	dir    int
	after  Board
	reward float32
	v      float32
	idx    [learnNumPat]uint32
}

type mcStep struct {
	idx    [learnNumPat]uint32
	reward float32
	v      float32
}

func moveOptionsForState(model *NTupleModel, board *Board, scale float32, opts *[4]moveOption) (int, int) {
	n := 0
	bestJ := -1
	bestScore := float32(-1e30)
	for d := 0; d < 4; d++ {
		cm := moveBoard(*board, d)
		if !cm.Moved {
			continue
		}
		var gain float32
		for k := 0; k < cm.MergeCount; k++ {
			gain += float32(math.Ldexp(1, int(cm.Merges[k]))) / scale
		}
		v := model.valueBoardWithIndices(&cm.Board, &opts[n].idx)
		opts[n].dir = d
		opts[n].after = cm.Board
		opts[n].reward = gain
		opts[n].v = v
		if gain+v > bestScore {
			bestScore = gain + v
			bestJ = n
		}
		n++
	}
	return n, bestJ
}

type trainStats struct {
	games int64
	moves int64
	scoreSum uint64
	maxExpSum uint64
	bestExp  int64
}

func runTrain(cfg TrainConfig) error {
	var model *NTupleModel
	if cfg.InitPath != "" {
		m, err := loadNTupleModel(cfg.InitPath)
		if err != nil {
			return err
		}
		model = m
		fmt.Printf("resumed model %s\n", cfg.InitPath)
	} else {
		if cfg.TargetBase > learnBase {
			model = newNTupleModelBase(cfg.TargetBase)
		} else {
			model = newNTupleModel()
		}
	}
	if cfg.TargetBase > model.Base {
		oldBase := model.Base
		model = expandModel(model, cfg.TargetBase)
		fmt.Printf("expanded model base %d -> %d\n", oldBase, model.Base)
	}
	if cfg.Threads < 1 {
		cfg.Threads = 8
	}
	if cfg.Alpha <= 0 {
		cfg.Alpha = 0.02
	}
	if cfg.AlphaFinal <= 0 {
		cfg.AlphaFinal = cfg.Alpha * 0.1
	}
	if cfg.Epsilon < 0 {
		cfg.Epsilon = 0.01
	}
	if cfg.Scale <= 0 {
		cfg.Scale = learnScale
	}
	duration := time.Duration(cfg.Minutes * float64(time.Minute))
	if duration <= 0 {
		duration = 5 * time.Minute
	}
	start := time.Now()
	end := start.Add(duration)
	var games, moves int64
	var maxExpSum uint64
	var bestExp int64
	var stop int32
	var wg sync.WaitGroup

	worker := func(wid int) {
		defer wg.Done()
		rng := rand.New(rand.NewSource(time.Now().UnixNano() + int64(wid)*7919))
		var idx [learnNumPat]uint32
		var prevIdx [learnNumPat]uint32
		var prevVal float32
		hasPrev := false
		gameSeed := uint32(time.Now().UnixNano()) + uint32(wid*1_000_003)
		for atomic.LoadInt32(&stop) == 0 && time.Now().Before(end) {
			gameSeed += 7919
			g := newGame(gameSeed, "train")
			// alpha schedule
			frac := time.Since(start).Seconds() / duration.Seconds()
			if frac > 1 {
				frac = 1
			}
			alpha := float32(cfg.Alpha + (cfg.AlphaFinal-cfg.Alpha)*frac)
			hasPrev = false
			for {
				var opts [4]struct {
					dir    int
					after  Board
					reward float32
					v      float32
					idx    [learnNumPat]uint32
				}
				nOpt := 0
				bestScore := float32(-1e30)
				bestJ := -1
				for d := 0; d < 4; d++ {
					cm := moveBoard(g.Board, d)
					if !cm.Moved {
						continue
					}
					var gain float32
					for k := 0; k < cm.MergeCount; k++ {
						gain += float32(math.Ldexp(1, int(cm.Merges[k]))) / float32(cfg.Scale)
					}
					v := model.valueBoardWithIndices(&cm.Board, &idx)
					score := gain + v
					j := nOpt
					opts[j].dir = d
					opts[j].after = cm.Board
					opts[j].reward = gain
					opts[j].v = v
					opts[j].idx = idx
					nOpt++
					if score > bestScore {
						bestScore = score
						bestJ = j
					}
				}
				if nOpt == 0 {
					if hasPrev {
						step := alpha * (0 - prevVal) / float32(len(model.Patterns))
						model.update(&prevIdx, step)
					}
					break
				}
				chosen := bestJ
				if rng.Float64() < cfg.Epsilon {
					chosen = rng.Intn(nOpt)
				}
				opt := &opts[chosen]
				if hasPrev {
					target := opt.reward + opt.v
					delta := target - prevVal
					step := alpha * delta / float32(len(model.Patterns))
					model.update(&prevIdx, step)
				}
				// apply chosen move + spawn
				g.Board = opt.after
				addRandomTile(&g.Board, &g.RNG)
				g.Moves++
				if m := boardMaxExp(g.Board); m > g.MaxExp {
					g.MaxExp = m
				}
				prevIdx = opt.idx
				prevVal = opt.v
				hasPrev = true
				if !hasMoves(g.Board) {
					step := alpha * (0 - prevVal) / float32(len(model.Patterns))
					model.update(&prevIdx, step)
					break
				}
			}
			atomic.AddInt64(&games, 1)
			atomic.AddInt64(&moves, int64(g.Moves))
			atomic.AddUint64(&maxExpSum, uint64(g.MaxExp))
			for {
				old := atomic.LoadInt64(&bestExp)
				if int64(g.MaxExp) <= old || atomic.CompareAndSwapInt64(&bestExp, old, int64(g.MaxExp)) {
					break
				}
			}
		}
	}
	workerMC := func(wid int) {
		defer wg.Done()
		rng := rand.New(rand.NewSource(time.Now().UnixNano() + int64(wid)*7919 + 17))
		gameSeed := uint32(time.Now().UnixNano()) + uint32(wid*1_000_003) + 991
		scale := float32(cfg.Scale)
		var opts [4]moveOption
		traj := make([]mcStep, 0, 8192)
		invPat := float32(1.0) / float32(len(model.Patterns))
		lam := float32(cfg.Lambda)
		if lam < 0 {
			lam = 0
		}
		if lam > 1 {
			lam = 1
		}
		for atomic.LoadInt32(&stop) == 0 && time.Now().Before(end) {
			gameSeed += 7919
			g := newGame(gameSeed, "train")
			frac := time.Since(start).Seconds() / duration.Seconds()
			if frac > 1 {
				frac = 1
			}
			alpha := float32(cfg.Alpha + (cfg.AlphaFinal-cfg.Alpha)*frac)
			traj = traj[:0]
			for {
				n, bestJ := moveOptionsForState(model, &g.Board, scale, &opts)
				if n == 0 {
					break
				}
				chosen := bestJ
				if rng.Float64() < cfg.Epsilon {
					chosen = rng.Intn(n)
				}
				opt := &opts[chosen]
				traj = append(traj, mcStep{idx: opt.idx, reward: opt.reward, v: opt.v})
				g.Board = opt.after
				addRandomTile(&g.Board, &g.RNG)
				g.Moves++
				if m := boardMaxExp(g.Board); m > g.MaxExp {
					g.MaxExp = m
				}
				if !hasMoves(g.Board) {
					break
				}
			}
			// lambda-return targets computed from the values seen during the episode
			var nextTarget float32
			for t := len(traj) - 1; t >= 0; t-- {
				var target float32
				if t < len(traj)-1 {
					nt := &traj[t+1]
					target = nt.reward + (1-lam)*nt.v + lam*nextTarget
				}
				v := traj[t].v
				step := alpha * (target - v) * invPat
				model.update(&traj[t].idx, step)
				nextTarget = target
			}
			atomic.AddInt64(&games, 1)
			atomic.AddInt64(&moves, int64(g.Moves))
			atomic.AddUint64(&maxExpSum, uint64(g.MaxExp))
			for {
				old := atomic.LoadInt64(&bestExp)
				if int64(g.MaxExp) <= old || atomic.CompareAndSwapInt64(&bestExp, old, int64(g.MaxExp)) {
					break
				}
			}
		}
	}
	wg.Add(cfg.Threads)
	runWorker := worker
	if cfg.MC {
		runWorker = workerMC
	}
	for i := 0; i < cfg.Threads; i++ {
		go runWorker(i)
	}
	ticker := time.NewTicker(10 * time.Second)
	done := make(chan struct{})
	go func() {
		wg.Wait()
		close(done)
	}()
	for {
		select {
		case <-done:
			ticker.Stop()
			goto finished
		case <-ticker.C:
			g := atomic.LoadInt64(&games)
			mv := atomic.LoadInt64(&moves)
			el := time.Since(start).Seconds()
			fmt.Printf("train %.0fs games=%d (%.1f/s) moves=%d (%.2fM/s) avgMaxExp=%.2f bestExp=%d\n",
				el, g, float64(g)/el, mv, float64(mv)/el/1e6,
				float64(atomic.LoadUint64(&maxExpSum))/math.Max(1, float64(g)), atomic.LoadInt64(&bestExp))
		}
	}
finished:
	atomic.StoreInt32(&stop, 1)
	el := time.Since(start).Seconds()
	g := atomic.LoadInt64(&games)
	mv := atomic.LoadInt64(&moves)
	fmt.Printf("train done %.1fs games=%d moves=%d avgMaxExp=%.2f bestExp=%d\n",
		el, g, mv, float64(atomic.LoadUint64(&maxExpSum))/math.Max(1, float64(g)), atomic.LoadInt64(&bestExp))
	if cfg.OutPath == "" {
		cfg.OutPath = "model.bin"
	}
	if err := model.save(cfg.OutPath); err != nil {
		return err
	}
	fmt.Printf("saved model %s\n", cfg.OutPath)
	return nil
}

package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"time"
)

type Preset struct {
	BudgetMs    float64
	MaxDepth    int
	SampleDepth int
	SampleK     int
}

var presets = map[string]Preset{
	"lightning": {BudgetMs: 5, MaxDepth: 5, SampleDepth: 4, SampleK: 8},
	"balanced":  {BudgetMs: 20, MaxDepth: 6, SampleDepth: 4, SampleK: 9},
	"deep":      {BudgetMs: 80, MaxDepth: 7, SampleDepth: 4, SampleK: 10},
}

type BenchResult struct {
	Seed        uint32         `json:"seed"`
	Preset      string         `json:"preset"`
	Moves       int            `json:"moves"`
	ElapsedMs   int64          `json:"elapsedMs"`
	MovesPerSec int            `json:"movesPerSec"`
	NodesPerSec int64          `json:"nodesPerSec"`
	MaxExp      int            `json:"maxExp"`
	MaxTile     string         `json:"maxTile"`
	Score       string         `json:"score"`
	AvgDepth    float64        `json:"avgDepth"`
	DepthHist   map[int]int    `json:"depthHist"`
	Ended       bool           `json:"ended"`
	TimedOut    bool           `json:"timedOut"`
}

func runBenchGame(ai *AI, seed uint32, presetName string, opts SearchOptions, maxMoves int) BenchResult {
	g := newGame(seed, presetName)
	start := time.Now()
	var nodes uint64
	sumDepth := 0
	hist := map[int]int{}
	timedOut := false
	for g.Moves < maxMoves && !g.Ended && hasMoves(g.Board) {
		dec := ai.chooseMove(g.Board, opts)
		if dec.Dir < 0 {
			break
		}
		_, _, ok := g.applyMove(dec.Dir)
		if !ok {
			break
		}
		nodes += dec.Nodes
		sumDepth += dec.Depth
		hist[dec.Depth]++
	}
	el := time.Since(start)
	if g.Moves >= maxMoves && !g.Ended {
		timedOut = true
	}
	mps := 0
	if el > 0 {
		mps = int(float64(g.Moves) / el.Seconds())
	}
	nps := int64(0)
	if el > 0 {
		nps = int64(float64(nodes) / el.Seconds())
	}
	avgDepth := 0.0
	if g.Moves > 0 {
		avgDepth = float64(sumDepth) / float64(g.Moves)
	}
	return BenchResult{
		Seed: seed, Preset: presetName, Moves: g.Moves,
		ElapsedMs: el.Milliseconds(), MovesPerSec: mps, NodesPerSec: nps,
		MaxExp: g.MaxExp, MaxTile: fmt.Sprintf("2^%d", g.MaxExp), Score: g.Score.String(),
		AvgDepth: avgDepth, DepthHist: hist, Ended: g.Ended, TimedOut: timedOut,
	}
}

func main() {
	bench := flag.Bool("bench", false, "run benchmark games")
	games := flag.Int("games", 1, "number of games")
	seed := flag.Uint("seed", 42, "starting seed")
	budget := flag.Float64("budget", 20, "per-move time budget in ms")
	maxDepth := flag.Int("maxdepth", 6, "max search depth")
	fixed := flag.Int("fixed", 0, "fixed depth (0 = iterative deepening)")
	trace := flag.Bool("trace", false, "build thinking trace (like UI mode)")
	threads := flag.Int("threads", 12, "root search workers")
	ttBits := flag.Uint("ttbits", 20, "TT entries log2 per worker")
	sampleDepth := flag.Int("sampledepth", 4, "chance sampling starts at this depth (0 = off)")
	sampleK := flag.Int("samplek", 9, "sampled chance cells")
	maxMoves := flag.Int("maxmoves", 200000, "stop after this many moves")
	jsonOut := flag.Bool("json", true, "print JSON")
	wdef := defaultWeights()
	wEmpty := flag.Float64("wempty", wdef.Empty, "heuristic weight: empty")
	wLow := flag.Float64("wlow", wdef.LowEmpty, "heuristic weight: low-empty penalty")
	wSmooth := flag.Float64("wsmooth", wdef.Smooth, "heuristic weight: smoothness")
	wMono := flag.Float64("wmono", wdef.Mono, "heuristic weight: monotonicity")
	wSnake := flag.Float64("wsnake", wdef.Snake, "heuristic weight: snake")
	wCorner := flag.Float64("wcorner", wdef.Corner, "heuristic weight: corner")
	wEdge := flag.Float64("wedge", wdef.Edge, "heuristic weight: edge")
	wMerge := flag.Float64("wmerge", wdef.Merge, "heuristic weight: merge")
	wMax := flag.Float64("wmax", wdef.Max, "heuristic weight: max exponent")
	wSum := flag.Float64("wsum", 11, "nneonneo heuristic: sum-of-powers weight")
	wDecay := flag.Float64("decay", wdef.SnakeDecay, "snake weight decay")
	evalMode := flag.Int("eval", 0, "evaluation mode: 0=snake, 1=nneonneo row, 2=learned n-tuple")
	modelPath := flag.String("model", "model.bin", "n-tuple model file for -eval 2")
	train := flag.Bool("train", false, "train the 5x5 n-tuple TD model")
	trainMinutes := flag.Float64("train-minutes", 5, "training duration in minutes")
	trainThreads := flag.Int("train-threads", 8, "training worker threads")
	trainOut := flag.String("train-out", "model.bin", "output model path")
	trainInit := flag.String("train-init", "", "optional existing model to continue training")
	trainAlpha := flag.Float64("train-alpha", 0.02, "initial TD learning rate")
	trainAlphaFinal := flag.Float64("train-alpha-final", 0.002, "final TD learning rate")
	trainEps := flag.Float64("train-eps", 0.01, "epsilon exploration")
	trainScale := flag.Float64("train-scale", 1000, "reward scale")
	trainMC := flag.Bool("train-mc", false, "use lambda-return training (instead of online one-step TD)")
	trainLambda := flag.Float64("train-lambda", 0.8, "lambda for -train-mc (0=one-step, 1=Monte Carlo)")
	trainBase := flag.Uint("train-base", 0, "expand model base to this value before training (e.g. 20)")
	adaptive := flag.Bool("adaptive", false, "use depth 2 unless empties <= adaptiveempties, then go deeper")
	adaptiveBase := flag.Int("adaptivebase", 2, "base depth when empties > adaptiveempties")
	adaptiveEmpty := flag.Int("adaptiveempties", 8, "empty-cell threshold for adaptive depth")
	adaptiveDeep := flag.Int("adaptivedeep", 0, "with maxdepth>=base+2: empties <= this value use an extra depth")
	addr := flag.String("addr", "127.0.0.1:8765", "local web server address")
	webDir := flag.String("webdir", "", "optional directory containing index.html (otherwise embedded)")
	openBrowserFlag := flag.Bool("open", true, "open the browser when starting the server")
	flag.Parse()
	visited := map[string]bool{}
	flag.Visit(func(f *flag.Flag) { visited[f.Name] = true })

	if *train {
		err := runTrain(TrainConfig{
			Minutes: *trainMinutes, Threads: *trainThreads, Alpha: *trainAlpha,
			AlphaFinal: *trainAlphaFinal, Epsilon: *trainEps, Scale: *trainScale,
			OutPath: *trainOut, InitPath: *trainInit, MC: *trainMC, Lambda: *trainLambda,
			TargetBase: uint32(*trainBase),
		})
		if err != nil {
			fmt.Fprintln(os.Stderr, "train error:", err)
			os.Exit(1)
		}
		return
	}
	if !*bench {
		runServer(*addr, *webDir, *openBrowserFlag, *threads, *ttBits)
		return
	}
	if *evalMode == 2 {
		m, err := loadNTupleModel(*modelPath)
		if err != nil {
			fmt.Fprintln(os.Stderr, "load model:", err)
			os.Exit(1)
		}
		learnModel = m
	}
	ai := newAI(*threads, *ttBits)
	if *evalMode == 1 {
		nnW = nnWeights{Empty: 270, Merge: 700, Mono: 47, Sum: 11, Corner: 0}
		if visited["wempty"] {
			nnW.Empty = *wEmpty
		}
		if visited["wmerge"] {
			nnW.Merge = *wMerge
		}
		if visited["wmono"] {
			nnW.Mono = *wMono
		}
		if visited["wsum"] {
			nnW.Sum = *wSum
		}
		if visited["wcorner"] {
			nnW.Corner = *wCorner
		}
		initNneonTable(true)
		ai.W.EvalMode = 1
	} else if *evalMode == 2 {
		ai.W = defaultWeights()
		ai.W.EvalMode = 2
	} else {
		ai.W = Weights{
			Empty: *wEmpty, LowEmpty: *wLow, Smooth: *wSmooth, Mono: *wMono,
			Snake: *wSnake, Corner: *wCorner, Edge: *wEdge, Merge: *wMerge,
			Max: *wMax, SnakeDecay: *wDecay, EvalMode: 0,
		}
		rebuildSnakeWeights(*wDecay)
	}
	opts := SearchOptions{
		BudgetMs: *budget, MaxDepth: *maxDepth, FixedDepth: *fixed,
		Trace: *trace, SampleDepth: *sampleDepth, SampleK: *sampleK, Threads: *threads,
		Adaptive: *adaptive, AdaptiveBase: *adaptiveBase, AdaptiveEmpty: *adaptiveEmpty, AdaptiveDeepEmpty: *adaptiveDeep,
	}
	results := make([]BenchResult, 0, *games)
	for i := 0; i < *games; i++ {
		s := uint32(*seed) + uint32(i)
		res := runBenchGame(ai, s, "custom", opts, *maxMoves)
		results = append(results, res)
		if !*jsonOut {
			fmt.Printf("seed=%d moves=%d ms=%d speed=%d/s depth=%.2f max=2^%d score=%s ended=%v\n",
				res.Seed, res.Moves, res.ElapsedMs, res.MovesPerSec, res.AvgDepth, res.MaxExp, res.Score, res.Ended)
		}
	}
	if *jsonOut {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(results)
	}
}

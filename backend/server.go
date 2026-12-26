package main

import (
	crand "crypto/rand"
	"embed"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed web/index.html
var webFS embed.FS

type builtinPreset struct {
	EvalMode          int
	FixedDepth        int
	MaxDepth          int
	BudgetMs          float64
	Adaptive          bool
	AdaptiveBase      int
	AdaptiveEmpty     int
	AdaptiveDeepEmpty int
	SampleDepth       int
	SampleK           int
	Threads           int
}

var builtinPresets = map[string]builtinPreset{
	"lightning": {EvalMode: 1, FixedDepth: 2, MaxDepth: 2, Threads: 8},
	"balanced":  {EvalMode: 1, MaxDepth: 3, Adaptive: true, AdaptiveEmpty: 8, Threads: 8},
	"deep":      {EvalMode: 1, FixedDepth: 3, MaxDepth: 3, SampleDepth: 2, SampleK: 2, Threads: 8},
	"learned":   {EvalMode: 2, FixedDepth: 2, MaxDepth: 2, Threads: 12},
}

func presetFor(name string) builtinPreset {
	p, ok := builtinPresets[name]
	if !ok {
		p = builtinPresets["lightning"]
	}
	if p.EvalMode == 0 {
		p.EvalMode = 1
	}
	if p.EvalMode == 2 && learnModel == nil {
		p = builtinPresets["balanced"]
		p.EvalMode = 1
	}
	return p
}

func searchOptionsForPreset(p builtinPreset) SearchOptions {
	return SearchOptions{
		BudgetMs: p.BudgetMs, MaxDepth: p.MaxDepth, FixedDepth: p.FixedDepth,
		Trace: true, SampleDepth: p.SampleDepth, SampleK: p.SampleK,
		Threads: p.Threads, Adaptive: p.Adaptive, AdaptiveBase: p.AdaptiveBase,
		AdaptiveEmpty: p.AdaptiveEmpty, AdaptiveDeepEmpty: p.AdaptiveDeepEmpty,
	}
}

type sseMsg struct {
	event string
	data  []byte
}

type sseHub struct {
	mu      sync.Mutex
	clients map[chan sseMsg]struct{}
}

func newSSEHub() *sseHub {
	return &sseHub{clients: make(map[chan sseMsg]struct{})}
}

func (h *sseHub) subscribe() chan sseMsg {
	ch := make(chan sseMsg, 64)
	h.mu.Lock()
	h.clients[ch] = struct{}{}
	h.mu.Unlock()
	return ch
}

func (h *sseHub) unsubscribe(ch chan sseMsg) {
	h.mu.Lock()
	delete(h.clients, ch)
	h.mu.Unlock()
}

func (h *sseHub) broadcast(event string, data []byte) {
	if len(data) == 0 {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch := range h.clients {
		select {
		case ch <- sseMsg{event: event, data: data}:
		default:
		}
	}
}

type TileText struct {
	Main string `json:"main"`
	Sub  string `json:"sub"`
}

type snapshotMsg struct {
	Running     bool          `json:"running"`
	Ended       bool          `json:"ended"`
	Seed        uint32        `json:"seed"`
	Preset      string        `json:"preset"`
	Board       []uint16      `json:"board"`
	Score       string        `json:"score"`
	Moves       int           `json:"moves"`
	MaxExp      int           `json:"maxExp"`
	MaxTile     TileText      `json:"maxTile"`
	ElapsedMs   int64         `json:"elapsedMs"`
	MovesPerSec int           `json:"movesPerSec"`
	LastThink   *ThinkSummary `json:"lastThink"`
}

type endedMsg struct {
	Reason   string       `json:"reason"`
	Snapshot *snapshotMsg `json:"snapshot"`
	TraceID  string       `json:"traceId"`
}

type apiCommand struct {
	Type   string  `json:"type"`
	Seed   *uint32 `json:"seed"`
	Preset string  `json:"preset"`
}

type backendServer struct {
	mu          sync.Mutex
	hub         *sseHub
	ai          *AI
	g           *Game
	running     bool
	loopActive  bool
	activeMs    time.Duration
	activeSince time.Time
	sentTrace   bool
	lastSnap    time.Time
	lastEnded   []byte
	traces      map[string][]byte
	traceOrder  []string
	traceSeq    uint64
	evalMode    uint8
	indexHTML   []byte
	webDir      string
}

func loadModelNearExe(name string) *NTupleModel {
	if exe, err := os.Executable(); err == nil {
		p := filepath.Join(filepath.Dir(exe), name)
		if _, err := os.Stat(p); err == nil {
			if m, e := loadNTupleModel(p); e == nil {
				return m
			}
		}
	}
	if m, e := loadNTupleModel(name); e == nil {
		return m
	}
	return nil
}

func newBackendServer(threads int, ttBits uint, webDir string) *backendServer {
	ai := newAI(threads, ttBits)
	ai.W.EvalMode = 1
	nnW = nnWeights{Empty: 270, Merge: 700, Mono: 47, Sum: 11, Corner: 0}
	initNneonTable(true)
	if m := loadModelNearExe("model.bin"); m != nil {
		learnModel = m
	}
	html, _ := webFS.ReadFile("web/index.html")
	s := &backendServer{
		hub:       newSSEHub(),
		ai:        ai,
		traces:    make(map[string][]byte),
		evalMode:  1,
		indexHTML: html,
		webDir:    webDir,
	}
	s.mu.Lock()
	s.newGameLocked(nil, "lightning")
	s.mu.Unlock()
	return s
}

func randomSeed() uint32 {
	var b [4]byte
	if _, err := crand.Read(b[:]); err == nil {
		v := binary.LittleEndian.Uint32(b[:])
		if v != 0 {
			return v
		}
	}
	return uint32(time.Now().UnixNano()) | 1
}

func (s *backendServer) currentElapsedLocked() time.Duration {
	el := s.activeMs
	if s.running && !s.activeSince.IsZero() {
		el += time.Since(s.activeSince)
	}
	return el
}

func (s *backendServer) resumeClockLocked() {
	if s.activeSince.IsZero() {
		s.activeSince = time.Now()
	}
}

func (s *backendServer) foldClockLocked() {
	if !s.activeSince.IsZero() {
		s.activeMs += time.Since(s.activeSince)
		s.activeSince = time.Time{}
	}
}

func (s *backendServer) newGameLocked(seed *uint32, preset string) {
	if _, ok := builtinPresets[preset]; !ok {
		preset = "lightning"
	}
	var sd uint32
	if seed != nil {
		sd = *seed
	} else {
		sd = randomSeed()
	}
	s.running = false
	s.sentTrace = false
	s.activeMs = 0
	s.activeSince = time.Time{}
	s.lastSnap = time.Time{}
	s.lastEnded = nil
	s.g = newGame(sd, preset)
}

func formatIntComma(v uint64) string {
	s := strconv.FormatUint(v, 10)
	var b strings.Builder
	for i, ch := range s {
		if i > 0 && (len(s)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(ch)
	}
	return b.String()
}

func tileText(exp int) TileText {
	if exp <= 0 {
		return TileText{}
	}
	if exp <= 16 {
		return TileText{Main: formatIntComma(uint64(1) << uint(exp))}
	}
	main := fmt.Sprintf("2^%d", exp)
	sub := ""
	if exp < 1024 {
		l := float64(exp) * math.Log10(2)
		ip := int(math.Floor(l))
		mant := math.Pow(10, l-float64(ip))
		sub = fmt.Sprintf("%.2fe%d", mant, ip)
	}
	return TileText{Main: main, Sub: sub}
}

func (s *backendServer) snapshotLocked() *snapshotMsg {
	if s.g == nil {
		return nil
	}
	g := s.g
	el := s.currentElapsedLocked()
	mps := 0
	if el > 0 {
		mps = int(float64(g.Moves) / el.Seconds())
	}
	board := make([]uint16, Cells)
	copy(board, g.Board[:])
	return &snapshotMsg{
		Running: s.running && !g.Ended, Ended: g.Ended,
		Seed: g.Seed, Preset: g.Preset, Board: board,
		Score: g.Score.String(), Moves: g.Moves, MaxExp: g.MaxExp,
		MaxTile: tileText(g.MaxExp), ElapsedMs: el.Milliseconds(),
		MovesPerSec: mps, LastThink: g.LastThink,
	}
}

func (s *backendServer) snapshotJSONLocked() []byte {
	snap := s.snapshotLocked()
	if snap == nil {
		return nil
	}
	b, err := json.Marshal(snap)
	if err != nil {
		return nil
	}
	return b
}

func (s *backendServer) stepLocked() {
	g := s.g
	if g == nil || g.Ended || s.sentTrace {
		return
	}
	if !hasMoves(g.Board) {
		g.Ended = true
		return
	}
	before := g.Board
	p := presetFor(g.Preset)
	s.ai.W.EvalMode = p.EvalMode
	s.evalMode = uint8(p.EvalMode)
	dec := s.ai.chooseMove(before, searchOptionsForPreset(p))
	if dec.Dir < 0 {
		g.Ended = true
		return
	}
	cm0 := moveBoard(before, dec.Dir)
	gainStr := gainFromCoreMove(cm0)
	_, sp, ok := g.applyMove(dec.Dir)
	if !ok {
		g.Ended = true
		return
	}
	tr := dec.Trace
	if tr == nil {
		g.Ended = true
		return
	}
	candVals := [4]float64{negInf, negInf, negInf, negInf}
	var candEval [4][4]float32
	cands := make([]CandSummary, 0, len(tr.Candidates))
	for _, c := range tr.Candidates {
		if c.Dir >= 0 && c.Dir < 4 {
			candVals[c.Dir] = c.Value
			candEval[c.Dir] = [4]float32{
				float32(c.Eval.Total), float32(c.Eval.LearnRows),
				float32(c.Eval.LearnCols), float32(c.Eval.LearnBlock),
			}
		}
		cands = append(cands, CandSummary{Dir: c.Dir, Value: c.Value, Gain: c.Gain})
	}
	rec := Record{
		Before: before, AfterMove: cm0.Board, After: g.Board, Dir: dec.Dir,
		Spawn: sp, Gained: gainStr, Score: g.Score.String(), MaxExp: g.MaxExp,
		CandVals: candVals, CandEval: candEval, Depth: dec.Depth, Nodes: dec.Nodes,
		MS: dec.SearchMs, Value: dec.Value, Spawns: tr.Spawns,
	}
	g.Records = append(g.Records, rec)
	evalCopy := tr.Eval
	g.LastThink = &ThinkSummary{
		Dir: tr.Dir, Value: tr.Value, Depth: tr.Depth, Nodes: tr.Nodes,
		ElapsedMs: tr.ElapsedMs, NPS: tr.NPS, Candidates: cands,
		Eval: &evalCopy, EmptyCount: tr.EmptyCount,
	}
	if !hasMoves(g.Board) {
		g.Ended = true
	}
}

func (s *backendServer) finishTraceLocked(reason string) {
	if s.g == nil || s.sentTrace {
		return
	}
	s.sentTrace = true
	s.running = false
	s.foldClockLocked()
	tr := packTrace(s.g.Records, s.evalMode)
	s.traceSeq++
	id := strconv.FormatUint(s.traceSeq, 10)
	s.traces[id] = tr
	s.traceOrder = append(s.traceOrder, id)
	for len(s.traceOrder) > 3 {
		old := s.traceOrder[0]
		s.traceOrder = s.traceOrder[1:]
		delete(s.traces, old)
	}
	s.g.Records = nil
	meta := endedMsg{Reason: reason, Snapshot: s.snapshotLocked(), TraceID: id}
	b, err := json.Marshal(meta)
	if err == nil {
		s.lastEnded = b
	}
}

func (s *backendServer) ensureLoopLocked() {
	if s.loopActive || !s.running {
		return
	}
	s.loopActive = true
	go s.gameLoop()
}

func (s *backendServer) gameLoop() {
	for {
		s.mu.Lock()
		if !s.running || s.g == nil || s.g.Ended || s.sentTrace {
			s.loopActive = false
			s.mu.Unlock()
			return
		}
		s.resumeClockLocked()
		chunkStart := time.Now()
		for s.running && s.g != nil && !s.g.Ended && !s.sentTrace && time.Since(chunkStart) < 14*time.Millisecond {
			s.stepLocked()
		}
		ended := s.g != nil && s.g.Ended && !s.sentTrace
		var snapData, endedData []byte
		if ended {
			s.finishTraceLocked("gameover")
			endedData = s.lastEnded
		}
		if ended || time.Since(s.lastSnap) >= 40*time.Millisecond {
			snapData = s.snapshotJSONLocked()
			s.lastSnap = time.Now()
		}
		s.mu.Unlock()
		if snapData != nil {
			s.hub.broadcast("snapshot", snapData)
		}
		if endedData != nil {
			s.hub.broadcast("ended", endedData)
		}
		if ended {
			continue
		}
		time.Sleep(2 * time.Millisecond)
	}
}

func (s *backendServer) broadcastCurrentLocked(force bool) []byte {
	if !force && time.Since(s.lastSnap) < 40*time.Millisecond {
		return nil
	}
	data := s.snapshotJSONLocked()
	s.lastSnap = time.Now()
	return data
}

func (s *backendServer) handleCommand(cmd apiCommand) {
	var snapData, endedData []byte
	s.mu.Lock()
	switch cmd.Type {
	case "newGame":
		s.newGameLocked(cmd.Seed, cmd.Preset)
		snapData = s.broadcastCurrentLocked(true)
	case "start":
		if s.g == nil || s.g.Ended || s.sentTrace {
			s.newGameLocked(cmd.Seed, cmd.Preset)
		}
		if _, ok := builtinPresets[cmd.Preset]; ok {
			s.g.Preset = cmd.Preset
		}
		s.running = true
		s.resumeClockLocked()
		s.ensureLoopLocked()
		snapData = s.broadcastCurrentLocked(true)
	case "pause":
		s.running = false
		s.foldClockLocked()
		snapData = s.broadcastCurrentLocked(true)
	case "resume":
		if s.g != nil && !s.g.Ended && !s.sentTrace {
			s.running = true
			s.resumeClockLocked()
			s.ensureLoopLocked()
			snapData = s.broadcastCurrentLocked(true)
		}
	case "setPreset":
		if s.g != nil {
			if _, ok := builtinPresets[cmd.Preset]; ok {
				s.g.Preset = cmd.Preset
			}
		}
	case "stop":
		if s.g != nil && !s.sentTrace {
			if len(s.g.Records) > 0 {
				s.finishTraceLocked("stopped")
				endedData = s.lastEnded
			} else {
				s.running = false
				s.foldClockLocked()
			}
			snapData = s.broadcastCurrentLocked(true)
		}
	}
	s.mu.Unlock()
	if snapData != nil {
		s.hub.broadcast("snapshot", snapData)
	}
	if endedData != nil {
		s.hub.broadcast("ended", endedData)
	}
}

func (s *backendServer) serveIndex(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" && r.URL.Path != "/index.html" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if s.webDir != "" {
		http.ServeFile(w, r, filepath.Join(s.webDir, "index.html"))
		return
	}
	_, _ = w.Write(s.indexHTML)
}

func (s *backendServer) handleEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	ch := s.hub.subscribe()
	defer s.hub.unsubscribe(ch)

	s.mu.Lock()
	initSnap := s.snapshotJSONLocked()
	initEnded := s.lastEnded
	s.mu.Unlock()
	if initSnap != nil {
		fmt.Fprintf(w, "event: snapshot\ndata: %s\n\n", initSnap)
		flusher.Flush()
	}
	if initEnded != nil {
		fmt.Fprintf(w, "event: ended\ndata: %s\n\n", initEnded)
		flusher.Flush()
	}
	ping := time.NewTicker(15 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case msg := <-ch:
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", msg.event, msg.data)
			flusher.Flush()
		case <-ping.C:
			fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}

func (s *backendServer) handleCommandHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	var cmd apiCommand
	dec := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	if err := dec.Decode(&cmd); err != nil {
		http.Error(w, "bad json: "+err.Error(), http.StatusBadRequest)
		return
	}
	s.handleCommand(cmd)
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"ok":true}`))
}

func (s *backendServer) handleTraceHTTP(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/trace/")
	s.mu.Lock()
	data, ok := s.traces[id]
	s.mu.Unlock()
	if !ok {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(data)
}

func openBrowser(url string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	case "darwin":
		cmd = exec.Command("open", url)
	default:
		cmd = exec.Command("xdg-open", url)
	}
	_ = cmd.Start()
}

func runServer(addr, webDir string, open bool, threads int, ttBits uint) {
	srv := newBackendServer(threads, ttBits, webDir)
	mux := http.NewServeMux()
	mux.HandleFunc("/", srv.serveIndex)
	mux.HandleFunc("/favicon.ico", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		learned := "false"
		if learnModel != nil {
			learned = "true"
		}
		_, _ = w.Write([]byte(`{"ok":true,"backend":"go","version":1,"learned":` + learned + `}`))
	})
	mux.HandleFunc("/api/events", srv.handleEvents)
	mux.HandleFunc("/api/cmd", srv.handleCommandHTTP)
	mux.HandleFunc("/api/trace/", srv.handleTraceHTTP)

	var ln net.Listener
	var err error
	host, portStr, splitErr := net.SplitHostPort(addr)
	if splitErr != nil {
		log.Fatalf("bad addr %q: %v", addr, splitErr)
	}
	startPort, _ := strconv.Atoi(portStr)
	for port := startPort; port < startPort+20; port++ {
		ln, err = net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(port)))
		if err == nil {
			addr = net.JoinHostPort(host, strconv.Itoa(port))
			break
		}
	}
	if err != nil {
		log.Fatalf("listen failed: %v", err)
	}
	url := "http://" + addr + "/"
	fmt.Printf("2048 Go backend listening on %s (Ctrl+C to stop)\n", url)
	if open {
		go func() {
			time.Sleep(300 * time.Millisecond)
			openBrowser(url)
		}()
	}
	hs := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	if err := hs.Serve(ln); err != nil && err != http.ErrServerClosed {
		log.Fatalf("server error: %v", err)
	}
}

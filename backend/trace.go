package main

import (
	"encoding/binary"
	"math"
)

type binWriter struct {
	buf []byte
}

func (w *binWriter) u8(v uint8) { w.buf = append(w.buf, v) }
func (w *binWriter) u16(v uint16) {
	var b [2]byte
	binary.LittleEndian.PutUint16(b[:], v)
	w.buf = append(w.buf, b[:]...)
}
func (w *binWriter) u32(v uint32) {
	var b [4]byte
	binary.LittleEndian.PutUint32(b[:], v)
	w.buf = append(w.buf, b[:]...)
}
func (w *binWriter) f32(v float64) {
	w.u32(math.Float32bits(float32(v)))
}
func (w *binWriter) align4() {
	for len(w.buf)&3 != 0 {
		w.buf = append(w.buf, 0)
	}
}

// packTrace writes the binary format decoded by decodeTrace() in ui.js.
// Layout: magic "G2048T01", count u32, totalSpawns u32, then aligned sections.
func packTrace(records []Record, evalMode uint8) []byte {
	n := len(records)
	totalSpawns := 0
	for i := range records {
		totalSpawns += len(records[i].Spawns)
	}
	w := binWriter{buf: make([]byte, 0, 20+n*384+totalSpawns*7+64)}
	w.buf = append(w.buf, []byte("G2048T02")...)
	w.u32(uint32(n))
	w.u32(uint32(totalSpawns))
	w.u8(evalMode)
	w.u8(0)
	w.u8(0)
	w.u8(0)

	// boards: before, afterMove, after
	for phase := 0; phase < 3; phase++ {
		for i := 0; i < n; i++ {
			var b Board
			switch phase {
			case 0:
				b = records[i].Before
			case 1:
				b = records[i].AfterMove
			default:
				b = records[i].After
			}
			for j := 0; j < Cells; j++ {
				w.u16(b[j])
			}
		}
		w.align4()
	}
	for i := 0; i < n; i++ {
		w.u8(uint8(records[i].Dir))
	}
	for i := 0; i < n; i++ {
		cell := 255
		if records[i].Spawn.Cell >= 0 {
			cell = records[i].Spawn.Cell
		}
		w.u8(uint8(cell))
	}
	for i := 0; i < n; i++ {
		exp := records[i].Spawn.Exp
		if exp < 0 {
			exp = 0
		}
		w.u8(uint8(exp))
	}
	for i := 0; i < n; i++ {
		w.u8(uint8(records[i].Depth))
	}
	for i := 0; i < n; i++ {
		w.u16(uint16(records[i].MaxExp))
	}
	w.align4()
	for i := 0; i < n; i++ {
		nodes := records[i].Nodes
		if nodes > math.MaxUint32 {
			nodes = math.MaxUint32
		}
		w.u32(uint32(nodes))
	}
	for i := 0; i < n; i++ {
		w.f32(records[i].MS)
	}
	for i := 0; i < n; i++ {
		w.f32(records[i].Value)
	}
	for i := 0; i < n; i++ {
		for d := 0; d < 4; d++ {
			w.f32(records[i].CandVals[d])
		}
	}
	for i := 0; i < n; i++ {
		for d := 0; d < 4; d++ {
			for k := 0; k < 4; k++ {
				w.f32(float64(records[i].CandEval[d][k]))
			}
		}
	}
	si := uint32(0)
	for i := 0; i < n; i++ {
		w.u32(si)
		si += uint32(len(records[i].Spawns))
	}
	w.u32(si)
	// spawn cell / exp
	for i := 0; i < n; i++ {
		for _, sp := range records[i].Spawns {
			w.u8(uint8(sp.Cell))
		}
	}
	for i := 0; i < n; i++ {
		for _, sp := range records[i].Spawns {
			w.u8(uint8(sp.Exp))
		}
	}
	w.align4()
	for i := 0; i < n; i++ {
		for _, sp := range records[i].Spawns {
			w.f32(sp.Value)
		}
	}
	for i := 0; i < n; i++ {
		for _, sp := range records[i].Spawns {
			w.u8(uint8(int8(sp.NextDir)))
		}
	}
	w.align4()
	writeStrings := func(get func(int) string) {
		for i := 0; i < n; i++ {
			s := get(i)
			w.u32(uint32(len(s)))
			w.buf = append(w.buf, []byte(s)...)
		}
	}
	writeStrings(func(i int) string { return records[i].Gained })
	writeStrings(func(i int) string { return records[i].Score })
	return w.buf
}

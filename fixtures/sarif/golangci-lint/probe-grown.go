// Package probe holds findings of each threshold of the aletha ratchet and of the standard linters.
package probe

import (
	"fmt"
	"os"
)

// Complex has a cyclomatic complexity of 11.
func Complex(n int) int {
	total := 0
	if n == 1 {
		total++
	}
	if n == 2 {
		total++
	}
	if n == 3 {
		total++
	}
	if n == 4 {
		total++
	}
	if n == 5 {
		total++
	}
	if n == 6 {
		total++
	}
	if n == 7 {
		total++
	}
	if n == 8 {
		total++
	}
	if n == 9 {
		total++
	}
	if n == 10 {
		total++
	}
	return total
}

// Arguments takes five parameters.
func Arguments(a, b, c, d, e int) int {
	return a + b + c + d + e
}

// Nested nests four control blocks.
func Nested(n int) int {
	if n > 0 {
		for i := 0; i < n; i++ {
			if i > 1 {
				if i > 2 {
					if i > 3 {
						return i
					}
				}
			}
		}
	}
	return 0
}

// Long has 61 lines and a cyclomatic complexity of 11: cyclop and funlen report the same line.
func Long(n int) int {
	x := 0
	if n == 1 {
		x++
	}
	if n == 2 {
		x++
	}
	if n == 3 {
		x++
	}
	if n == 4 {
		x++
	}
	if n == 5 {
		x++
	}
	if n == 6 {
		x++
	}
	if n == 7 {
		x++
	}
	if n == 8 {
		x++
	}
	if n == 9 {
		x++
	}
	if n == 10 {
		x++
	}
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	x++
	return x
}

// Standard trips errcheck, govet, ineffassign and staticcheck.
func Standard(name string) {
	os.Remove(name)
	fmt.Printf("%d\n", name)
	v := 1
	v = 2
	_ = v
	if name == name {
		return
	}
}

func unused() {}

// Hidden takes five parameters under a nolint directive, which godox counts.
//
//nolint:revive
func Hidden(a, b, c, d, e int) int {
	return a + b + c + d + e
}

// Disabled takes five parameters under a revive directive, which godox counts.
//
//revive:disable-next-line:argument-limit
func Disabled(a, b, c, d, e int) int {
	return a + b + c + d + e
}

// Pad0 pads the file.
func Pad0() int {
	return 0
}

// Pad1 pads the file.
func Pad1() int {
	return 1
}

// Pad2 pads the file.
func Pad2() int {
	return 2
}

// Pad3 pads the file.
func Pad3() int {
	return 3
}

// Pad4 pads the file.
func Pad4() int {
	return 4
}

// Pad5 pads the file.
func Pad5() int {
	return 5
}

// Pad6 pads the file.
func Pad6() int {
	return 6
}

// Pad7 pads the file.
func Pad7() int {
	return 7
}

// Pad8 pads the file.
func Pad8() int {
	return 8
}

// Pad9 pads the file.
func Pad9() int {
	return 9
}

// Pad10 pads the file.
func Pad10() int {
	return 10
}

// Pad11 pads the file.
func Pad11() int {
	return 11
}

// Pad12 pads the file.
func Pad12() int {
	return 12
}

// Pad13 pads the file.
func Pad13() int {
	return 13
}

// Pad14 pads the file.
func Pad14() int {
	return 14
}

// Pad15 pads the file.
func Pad15() int {
	return 15
}

// Pad16 pads the file.
func Pad16() int {
	return 16
}

// Pad17 pads the file.
func Pad17() int {
	return 17
}

// Pad18 pads the file.
func Pad18() int {
	return 18
}

// Pad19 pads the file.
func Pad19() int {
	return 19
}

// Pad20 pads the file.
func Pad20() int {
	return 20
}

// Pad21 pads the file.
func Pad21() int {
	return 21
}

// Pad22 pads the file.
func Pad22() int {
	return 22
}

// Pad23 pads the file.
func Pad23() int {
	return 23
}

// Pad24 pads the file.
func Pad24() int {
	return 24
}

// Pad25 pads the file.
func Pad25() int {
	return 25
}

// Pad26 pads the file.
func Pad26() int {
	return 26
}

// Pad27 pads the file.
func Pad27() int {
	return 27
}

// Pad28 pads the file.
func Pad28() int {
	return 28
}

// Pad29 pads the file.
func Pad29() int {
	return 29
}

// Pad30 pads the file.
func Pad30() int {
	return 30
}

// Pad31 pads the file.
func Pad31() int {
	return 31
}

// Pad32 pads the file.
func Pad32() int {
	return 32
}

// Pad33 pads the file.
func Pad33() int {
	return 33
}

// Pad34 pads the file.
func Pad34() int {
	return 34
}

// Pad35 pads the file.
func Pad35() int {
	return 35
}

// Pad36 pads the file.
func Pad36() int {
	return 36
}

// Pad37 pads the file.
func Pad37() int {
	return 37
}

// Pad38 pads the file.
func Pad38() int {
	return 38
}

// Pad39 pads the file.
func Pad39() int {
	return 39
}

// Pad40 pads the file.
func Pad40() int {
	return 40
}

// Pad41 pads the file.
func Pad41() int {
	return 41
}

// Pad42 pads the file.
func Pad42() int {
	return 42
}

// Pad43 pads the file.
func Pad43() int {
	return 43
}

// Pad44 pads the file.
func Pad44() int {
	return 44
}

// Pad45 pads the file.
func Pad45() int {
	return 45
}

// Pad46 pads the file.
func Pad46() int {
	return 46
}

// Pad47 pads the file.
func Pad47() int {
	return 47
}

// Pad48 pads the file.
func Pad48() int {
	return 48
}

// Pad49 pads the file.
func Pad49() int {
	return 49
}

// Pad50 pads the file.
func Pad50() int {
	return 50
}

// Pad51 pads the file.
func Pad51() int {
	return 51
}

// Pad52 pads the file.
func Pad52() int {
	return 52
}

// Pad53 pads the file.
func Pad53() int {
	return 53
}

// Pad54 pads the file.
func Pad54() int {
	return 54
}

// Pad55 pads the file.
func Pad55() int {
	return 55
}

// Pad56 pads the file.
func Pad56() int {
	return 56
}

// Pad57 pads the file.
func Pad57() int {
	return 57
}

// Pad58 pads the file.
func Pad58() int {
	return 58
}

// Pad59 pads the file.
func Pad59() int {
	return 59
}

// Pad60 pads the file.
func Pad60() int {
	return 60
}

// Pad61 pads the file.
func Pad61() int {
	return 61
}

// Pad62 pads the file.
func Pad62() int {
	return 62
}

// Pad63 pads the file.
func Pad63() int {
	return 63
}

// Pad64 pads the file.
func Pad64() int {
	return 64
}

// Pad65 pads the file.
func Pad65() int {
	return 65
}

// Pad66 pads the file.
func Pad66() int {
	return 66
}

// Pad67 pads the file.
func Pad67() int {
	return 67
}

// Pad68 pads the file.
func Pad68() int {
	return 68
}

// Pad69 pads the file.
func Pad69() int {
	return 69
}

// Pad70 pads the file.
func Pad70() int {
	return 70
}

// Pad71 pads the file.
func Pad71() int {
	return 71
}

// Pad72 pads the file.
func Pad72() int {
	return 72
}

// Pad73 pads the file.
func Pad73() int {
	return 73
}

// Pad74 pads the file.
func Pad74() int {
	return 74
}

// Pad75 pads the file.
func Pad75() int {
	return 75
}

// Pad76 pads the file.
func Pad76() int {
	return 76
}

// Pad77 pads the file.
func Pad77() int {
	return 77
}

// Pad78 pads the file.
func Pad78() int {
	return 78
}

// Pad79 pads the file.
func Pad79() int {
	return 79
}

// Pad80 pads the file.
func Pad80() int {
	return 80
}

// Pad81 pads the file.
func Pad81() int {
	return 81
}

// Pad82 pads the file.
func Pad82() int {
	return 82
}

// Pad83 pads the file.
func Pad83() int {
	return 83
}

// Pad84 pads the file.
func Pad84() int {
	return 84
}

// Pad85 pads the file.
func Pad85() int {
	return 85
}

// Pad86 pads the file.
func Pad86() int {
	return 86
}

// Pad87 pads the file.
func Pad87() int {
	return 87
}

// Pad88 pads the file.
func Pad88() int {
	return 88
}

// Pad89 pads the file.
func Pad89() int {
	return 89
}

// Grown takes five parameters under one more nolint directive.
//
//nolint:revive
func Grown(a, b, c, d, e int) int {
	return a + b + c + d + e
}

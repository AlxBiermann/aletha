package rules

import "testing"

func TestLater(t *testing.T) {
	t.Skip("later")
}

func TestLaterf(t *testing.T) {
	t.Skipf("later: %d", 1)
}

func BenchmarkOff(b *testing.B) {
	b.SkipNow()
}

func FuzzOff(f *testing.F) {
	f.Skip()
}

func TestSub(t *testing.T) {
	t.Run("sub", func(t *testing.T) {
		if true {
			t.Skip("always")
		}
	})
}

func skipHelper(tb testing.TB) {
	tb.Skip("helper")
}

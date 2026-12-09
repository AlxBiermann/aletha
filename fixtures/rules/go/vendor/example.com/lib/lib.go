// Package lib is third-party code that `go mod vendor` copied in; the Go rules skip it.
package lib

import (
	"testing"
	"time"
)

// Wait sleeps, as vendored code may.
func Wait() { time.Sleep(time.Millisecond) }

func TestVendored(t *testing.T) { t.Skip("not ours") }

package rules

import (
	"time"
	clock "time"
)

func waitABit() {
	time.Sleep(time.Second)
	clock.Sleep(10 * time.Millisecond)
	go func() {
		time.Sleep(time.Millisecond)
	}()
}

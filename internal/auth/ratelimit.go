package auth

import (
	"crypto/sha256"
	"encoding/hex"
	"sync"
	"time"
)

const defaultMaxRateLimitKeys = 2048

type RateLimiter struct {
	mu          sync.Mutex
	maxAttempts int
	window      time.Duration
	maxKeys     int
	entries     map[string][]time.Time
}

func NewRateLimiter(maxAttempts int, window time.Duration) *RateLimiter {
	return &RateLimiter{
		maxAttempts: maxAttempts,
		window:      window,
		maxKeys:     defaultMaxRateLimitKeys,
		entries:     make(map[string][]time.Time),
	}
}

func hashRateLimitKey(key string) string {
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:])
}

func (rl *RateLimiter) Allow(key string) bool {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	if rl.maxAttempts <= 0 {
		return false
	}
	hk := hashRateLimitKey(key)
	active := pruneTimestamps(rl.entries[hk], time.Now().Add(-rl.window))
	if len(active) == 0 {
		delete(rl.entries, hk)
		return true
	}
	rl.entries[hk] = active
	return len(active) < rl.maxAttempts
}

func (rl *RateLimiter) Reserve(key string) bool {
	ok, _ := rl.ReserveWait(key)
	return ok
}

func (rl *RateLimiter) ReserveWait(key string) (bool, time.Duration) {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	if rl.maxAttempts <= 0 {
		return false, rl.window
	}
	hk := hashRateLimitKey(key)
	now := time.Now()
	cutoff := now.Add(-rl.window)
	active := pruneTimestamps(rl.entries[hk], cutoff)
	if len(active) >= rl.maxAttempts {
		rl.entries[hk] = active
		wait := active[0].Add(rl.window).Sub(now)
		if wait < time.Second {
			wait = time.Second
		}
		return false, wait
	}
	if _, exists := rl.entries[hk]; !exists && len(rl.entries) >= rl.maxKeys {
		rl.evictLocked(cutoff)
	}
	rl.entries[hk] = append(active, now)
	return true, 0
}

func (rl *RateLimiter) RecordFailure(key string) {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	hk := hashRateLimitKey(key)
	now := time.Now()
	cutoff := now.Add(-rl.window)
	active := pruneTimestamps(rl.entries[hk], cutoff)
	if _, exists := rl.entries[hk]; !exists && len(rl.entries) >= rl.maxKeys {
		rl.evictLocked(cutoff)
	}
	rl.entries[hk] = append(active, now)
}

func (rl *RateLimiter) Reset(key string) {
	rl.mu.Lock()
	defer rl.mu.Unlock()
	delete(rl.entries, hashRateLimitKey(key))
}

func (rl *RateLimiter) evictLocked(cutoff time.Time) {
	for k, ts := range rl.entries {
		active := pruneTimestamps(ts, cutoff)
		if len(active) == 0 {
			delete(rl.entries, k)
		} else {
			rl.entries[k] = active
		}
	}
	if len(rl.entries) < rl.maxKeys {
		return
	}
	var victimKey string
	var victimCount int
	var victimLast time.Time
	first := true
	for k, ts := range rl.entries {
		count := len(ts)
		last := ts[count-1]
		if first || count < victimCount || (count == victimCount && last.Before(victimLast)) {
			victimKey = k
			victimCount = count
			victimLast = last
			first = false
		}
	}
	if !first {
		delete(rl.entries, victimKey)
	}
}

func pruneTimestamps(ts []time.Time, cutoff time.Time) []time.Time {
	keep := 0
	for _, t := range ts {
		if t.After(cutoff) {
			ts[keep] = t
			keep++
		}
	}
	return ts[:keep]
}

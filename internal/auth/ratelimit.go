package auth

import (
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

func (rl *RateLimiter) Allow(key string) bool {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	if rl.maxAttempts <= 0 {
		return false
	}
	active := pruneTimestamps(rl.entries[key], time.Now().Add(-rl.window))
	if len(active) == 0 {
		delete(rl.entries, key)
		return true
	}
	rl.entries[key] = active
	return len(active) < rl.maxAttempts
}

func (rl *RateLimiter) RecordFailure(key string) {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	now := time.Now()
	cutoff := now.Add(-rl.window)
	active := pruneTimestamps(rl.entries[key], cutoff)
	if _, exists := rl.entries[key]; !exists && len(rl.entries) >= rl.maxKeys {
		rl.evictLocked(cutoff)
	}
	rl.entries[key] = append(active, now)
}

func (rl *RateLimiter) Reset(key string) {
	rl.mu.Lock()
	defer rl.mu.Unlock()
	delete(rl.entries, key)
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
	var oldestKey string
	var oldestTime time.Time
	first := true
	for k, ts := range rl.entries {
		last := ts[len(ts)-1]
		if first || last.Before(oldestTime) {
			oldestKey = k
			oldestTime = last
			first = false
		}
	}
	if !first {
		delete(rl.entries, oldestKey)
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

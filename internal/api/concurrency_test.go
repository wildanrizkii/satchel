package api

import (
	"context"
	"testing"
	"time"
)

func TestAcquireSemRespectsLimitAndContext(t *testing.T) {
	sem := make(chan struct{}, 1)
	if !acquireSem(context.Background(), sem) {
		t.Fatal("expected first acquireSem to succeed")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if acquireSem(ctx, sem) {
		t.Fatal("expected acquireSem to fail when semaphore is full and context expires")
	}

	releaseSem(sem)
	if !acquireSem(context.Background(), sem) {
		t.Fatal("expected acquireSem to succeed after release")
	}
	releaseSem(sem)
}

func TestThumbMaxDimensionCappedForLowMemoryHosts(t *testing.T) {
	if thumbMaxDimension > 8000 {
		t.Fatalf("thumbMaxDimension = %d, want <= 8000", thumbMaxDimension)
	}
}

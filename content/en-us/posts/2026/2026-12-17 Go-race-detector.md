---
slug: 295
title: 'Go Race Detector'
author: yexca
date: '2026-12-17T20:48:00+09:00'
categories:
    - Tech Learning
tags:
    - Go
    - Goroutine
---

{{< notice >}} This article was translated by gemini-3.6-flash {{< /notice >}}

When using AI Agents to write backend code in Go, I noticed that CI requirements almost always include race testing. Initially, I thought it was just a testing tool similar to Python's pytest, but upon diving deeper, I realized it is built-in data race detection provided by the Go toolchain.

## Data Races

Goroutines, which are unique to Go, are much lighter than threads. However, when multiple goroutines access and modify the same variable concurrently without using locks, atomic operations, or Go channels, a data race occurs. Race detection is designed to catch this exact issue.

Speaking of safety issues, my first thought was actually the Rust language. Although I haven't learned it yet, its claims of "memory safety" and "fearless concurrency / no data races" are famous (safe Rust prevents data races at compile time, whereas Go detects them at runtime). However, just compiling a program can instantly consume 20GB of disk space in the `target` directory cache, which really disincentivizes me from using it as a primary language.

Languages like C/C++ not only suffer from memory safety issues, but also require tools like ThreadSanitizer (`-fsanitize=thread`) to detect data races. Go has garbage collection (GC) and bounds checking, making it generally considered a memory-safe language, but developers still need to watch out for data races themselves. I didn't expect the official toolchain to have built-in race detection that can be enabled with a single flag.

## Problem Scenario

Consider the following scenario:

```go
func TestRace(t *testing.T) {
    count := 0
    var wg sync.WaitGroup
    for i := 0; i < 100; i++ {
        wg.Add(1)
        go func() {
            defer wg.Done()
            count++
        }()
    }
    wg.Wait()

    if count != 100 {
        t.Errorf("count = %d, want 100", count)
    }
}
```

Running `go test` directly under these conditions will likely pass most of the time, only failing occasionally when the result isn't 100. However, running `go test -race` will cause the terminal to output `WARNING: DATA RACE`, pinpointing the conflicting code location, and the test will be marked as failed.

The reason for this is that `count++` is not an atomic operation; it consists of three steps:

1. Read: Read the current value of `count` from memory into a register.
2. Modify: Increment the value by 1 in the register.
3. Write: Write the result back to `count` in memory.

When 100 goroutines modify the variable concurrently, if two goroutines read the same initial value and each increment it by 1, the final value written back to memory increases by only 1 instead of 2.

## Detection Mechanism

The Go race detector is implemented through a combination of compile-time code instrumentation and the runtime ThreadSanitizer (TSan) engine. Its core algorithm is based on detecting Happens-Before relationships using Vector Clocks. The detection mechanism consists of four key phases:

1. Compile-Time Instrumentation: When compiling with the `-race` flag, the Go compiler automatically inserts detection hooks into the generated machine code:

- Memory Access: Inserts `runtime.raceread` and `runtime.racewrite` calls before almost every memory read and write operation.
- Function Calls: Inserts `runtime.racefuncenter` and `runtime.racefuncexit` at function entries and exits to maintain call stacks in real time.
- Synchronization Primitives: Inserts synchronization event notifications like `raceacquire` and `racerelease` into low-level implementations of `sync.Mutex`, `chan`, `sync/atomic`, `sync.WaitGroup`, etc.

2. Shadow Memory

To track the access history of each memory location, TSan maps a block of shadow memory in virtual memory corresponding to the program's actual memory. Taking TSan v3 (used on most platforms since Go 1.19) as an example, every 8 bytes of application memory maps to four 32-bit shadow slots (16 bytes). Each slot compactly stores metadata for a single access: "Visitor Slot ID (Sid)", "Logical Timestamp (Epoch)", "Access Byte Mask", and "Read/Write / Atomic Operation Flags" (older TSan v2 used four 64-bit slots totaling 32 bytes to record TIDs).

This is also why the computer gets laggy whenever race testing is enabled ε=( o｀ω′)ノ

3. Vector Clocks and Happens-Before Tracking

TSan does not rely on physical time; instead, it tracks the logical order between goroutines using vector clocks. Each goroutine maintains a vector clock array recording its current logical clock and the latest known clocks of other goroutines.

Whenever a synchronization operation occurs, the releaser (e.g., `Unlock`, sending to a channel) writes its vector clock into the synchronization object (lock, channel, etc.). The acquirer (e.g., `Lock`, receiving from a channel) then merges the object's clock into its own clock. Thus, a Happens-Before relationship is established between the two goroutines via the synchronization object.

4. Real-Time Runtime Conflict Resolution

Whenever an instrumented function intercepts a memory read or write, TSan compares that access against the 4 shadow slots for the corresponding address. A data race warning is triggered if all of the following conditions are met simultaneously:

1. Address Overlap: The byte ranges of the two accesses overlap.
2. Write Operation Present: At least one of the accesses is a write.
3. Different Goroutines: The two accesses originate from different goroutines.
4. Not Both Atomic: If both accesses are atomic operations, it is not considered a race (which is why `sync/atomic` solves the issue).
5. No Happens-Before Relationship: The timestamp of the old access in the shadow slot is greater than what the current goroutine's vector clock knows about that past visitor (meaning there was no handoff via synchronization primitives).

Note that the race detector performs dynamic analysis and can only detect data races that actually execute during the run. As a result, false positives are extremely rare, but false negatives can happen. Furthermore, because only 4 historical slots are kept per address, older accesses can be evicted. This is why sufficient test coverage is necessary when running race checks in CI.

## Adding Locks

How can we add locking to the example above to ensure no data races occur? We can simply use `sync.Mutex` (mutual exclusion lock) from the standard library:

```go
func TestRace(t *testing.T) {
    count := 0
    var mu sync.Mutex // Declare mutex
    var wg sync.WaitGroup
    
    for i := 0; i < 100; i++ {
        wg.Add(1)
        go func() {
            defer wg.Done()
            mu.Lock() // Lock: allow only one goroutine to write at a time
            count++
            mu.Unlock() // Unlock: release lock and synchronize memory state
        }()
    }
    wg.Wait()

    if count != 100 {
        t.Errorf("count = %d, want 100", count)
    }
}
```

This is a simple case. For more complex logic, `defer mu.Unlock()` is typically placed immediately after locking to prevent deadlocks caused by forgetting to unlock.

For simple counters like `count++`, you can also use atomic types from `sync/atomic`, which are lighter weight than mutexes:

```go
func TestAtomic(t *testing.T) {
    var count atomic.Int64
    var wg sync.WaitGroup

    for i := 0; i < 100; i++ {
        wg.Add(1)
        go func() {
            defer wg.Done()
            count.Add(1) // Atomic increment by 1
        }()
    }
    wg.Wait()

    if got := count.Load(); got != 100 {
        t.Errorf("count = %d, want 100", got)
    }
}
```

## Concurrency Wait Patterns

The three steps in the example above—`wg.Add(1)`, `go func()`, and `defer wg.Done()`—can be simplified into a single line starting in Go 1.25 with the newly added `wg.Go`:

```go
var wg sync.WaitGroup

for i := 0; i < 100; i++ {
    wg.Go(func() {
        doWork(i) // Since Go 1.22, i is a distinct variable per iteration and can be used directly in the closure
    })
}

wg.Wait()
```

If you need error collection, cascading cancellation, or concurrency limiting, you can use `errgroup`, which is essentially a `WaitGroup` enhanced with these three capabilities:

```go
import (
    "context"
    "fmt"
    "golang.org/x/sync/errgroup"
)

func fetchAll(parentCtx context.Context, urls []string) error {
    // Create a Group with cascading cancellation capabilities and a derived ctx
    g, ctx := errgroup.WithContext(parentCtx)
    
    // Limit maximum concurrency (prevents spawning thousands of goroutines instantly)
    g.SetLimit(10)
    
    for _, url := range urls {
        g.Go(func() error {
            // Pass derived ctx to downstream requests to receive cancellation signals
            return fetchURL(ctx, url)
        })
    }
    
    // Block and wait for all goroutines to finish, returning the first non-nil error
    if err := g.Wait(); err != nil {
        return fmt.Errorf("fetch failed: %w", err)
    }
    return nil
}
```

Note that both `wg.Go` and `errgroup` only manage waiting for goroutines to complete; they do not eliminate data races. Shared variables still require locking or atomic operations.

## Conclusion

Well, it feels like bringing OS-level process/thread management into the language runtime itself. Having previously studied the basics of Go, I didn't expect practical applications to have so many interesting mechanisms!
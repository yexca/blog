---
slug: 295
title: 'Go 语言竞态检测 (Race Detector)'
author: yexca
date: '2026-12-17T20:48:00+09:00'
categories:
    - 技术学习
tags:
    - Go
    - Goroutine
---

使用 Agent 编写 Go 语言的后端时候，会看到要求跑 CI 几乎都会加上 race 测试，起初我以为只是和 Python 的 pytest 类似的测试工具，不过深入了解下发现是 Go 工具链内置的数据竞争检测

## 数据竞争

Go 语言特有的 Go 程 Goroutine 相较于线程更加轻量化，不过当其并发并修改同一变量的时候就会出现数据竞争 (没有加锁，使用原子操作或 Go channel 的情况下)，而 race 检测就是为了检测出这个问题的

不过说到这类安全问题，我倒是第一反应想到了 Rust 语言，虽然我并没有学习过，不过其 "内存安全" 与 "无数据竞争" 的宣称倒是大名鼎鼎 (safe Rust 在编译期就能禁止数据竞争，而 Go 则是在运行时检测)，不过只是编译一个程序 target 目录的缓存就让硬盘立马 20G 没了，属实让我不想作为主流语言使用

而 C/C++ 这类语言不仅存在内存安全问题，数据竞争也要借助 ThreadSanitizer (`-fsanitize=thread`) 之类的工具检测。Go 有 GC 和边界检查，通常算是内存安全的语言，但数据竞争依然需要开发者自己注意，没想到官方工具链直接内置了检测工具，一个参数就能开启

## 问题情况

假设现在情况是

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

这种情况下直接跑 `go test` 大概率会通过测试，偶尔才会因为结果不是 100 而失败，但是使用 `go test -race` 的话终端会输出 `WARNING: DATA RACE` 并指出冲突的代码位置，测试也会被判定为失败

这里的原因是 `count++` 并不是原子操作，分成三步

1. 读 (Read): 从内存读取 `count` 的当前值到寄存器
2. 改 (Modify): 在寄存器将当前值加 1
3. 写 (Write): 把结果写回内存中的 `count`

在 100 个 Go 程并发修改的时候，假如其中两个 Go 程拿到了同一个初始值，然后进行加 1 的话，最终写回内存的结果并没有加 2，只增加了 1

## 检测机制

Go 的 race detector 是通过编译期代码插桩与运行时 ThreadSanitizer (TSan) 引擎协同实现的，核心算法是基于向量时钟 (Vector Clock) 的 Happens-Before 关系检测，整个检测机制分为四个核心环节

一、编译期插桩 (Instrumentation): 当使用 `-race` 参数进行编译的时候，Go 编译器会在生成的机器码中自动插入检测钩子

- 内存访问: 在几乎每一次内存读、写操作前，分别插入 `runtime.raceread` 和 `runtime.racewrite` 调用
- 函数调用: 在函数入口和出口处插入 `runtime.racefuncenter` 和 `runtime.racefuncexit` 用于实时维护调用栈
- 同步原语: 在 `sync.Mutex`, `chan`, `sync/atomic`, `sync.WaitGroup` 等底层实现中插入 `raceacquire` 和 `racerelease` 等同步事件通知

二、影子内存 (Shadow Memory)

为了记录每块内存的访问历史，TSan 在虚拟内存中为程序的实际内存映射了一块影子内存。以 Go 1.19 起大部分平台使用的 TSan v3 为例，每 8 字节的应用内存对应 4 个 32 位的影子槽位 (16 字节)，每个槽位压缩存储了一次访问的元数据 "访问者的槽位 ID (Sid)", "逻辑时间戳 (Epoch)", "访问的字节掩码" 以及 "读/写、原子操作标志位" (旧版 TSan v2 则是 4 个 64 位槽位共 32 字节，记录的是 TID)

这也是为什么每次开启 race 测试后电脑卡卡的原因 ε=( o｀ω′)ノ

三、向量时钟与 Happens-Before 追踪

TSan 并不直接关心物理时间，而是通过向量时钟追踪 Goroutine 之间的逻辑先后顺序。每个 Goroutine 维护一个向量时钟数组，记录自己当前的逻辑时钟以及已知的其他 Goroutine 的最新时钟

每当发生同步操作的时候，释放方 (如 `Unlock`、向 channel 发送) 会把自己的向量时钟写入同步对象 (锁、channel 等)，获取方 (如 `Lock`、从 channel 接收) 再把同步对象的时钟合并到自己的时钟里，这样两个 Go 程之间就通过同步对象建立起了 Happens-Before 关系

四、运行时实时冲突判定

每当插桩函数捕捉到一次内存读写，TSan 会将该次访问与对应地址的 4 个影子槽位进行逐一比对，只要同时满足以下条件就会触发数据竞争警告

1. 地址重叠: 两次访问的字节范围有交集
2. 存在写操作: 至少有一次是写入
3. 不同 Goroutine: 两次访问来自不同的 Goroutine
4. 非均为原子操作: 两次都是原子操作的话不算竞争，这也是 `sync/atomic` 能解决问题的原因
5. 无 Happens-Before 关系: 影子槽位中记录的旧访问时间戳，大于当前 Goroutine 向量时钟中对那个旧访问者的认知 (双方没有任何同步原语交接)

需要注意的是 race detector 是动态检测，只能发现实际执行到的数据竞争，所以几乎不会误报，但是会漏报，再加上每个地址只保留 4 个历史槽位，更早的访问会被挤掉。这也是为什么在 CI 中需要配合足够的测试覆盖率

## 加锁

那么上方示例如何进行加锁保证不会出现数据竞争呢，只需要用标准库的 `sync.Mutex` (互斥锁) 即可

```go
func TestRace(t *testing.T) {
    count := 0
    var mu sync.Mutex // 声明互斥锁
    var wg sync.WaitGroup
    
    for i := 0; i < 100; i++ {
        wg.Add(1)
        go func() {
            defer wg.Done()
            mu.Lock() // 加锁，同一时间只允许一个 Goroutine 写入
            count++
            mu.Unlock() // 解锁，释放锁并同步内存状态
        }()
    }
    wg.Wait()

    if count != 100 {
        t.Errorf("count = %d, want 100", count)
    }
}
```

这是一个简单的情况，如果逻辑比较复杂的话，一般使用 `defer mu.Unlock()` 紧跟加锁的后面以防止忘记解锁导致死锁

对于 `count++` 这种简单计数，也可以使用 `sync/atomic` 的原子类型，比互斥锁更轻量

```go
func TestAtomic(t *testing.T) {
    var count atomic.Int64
    var wg sync.WaitGroup

    for i := 0; i < 100; i++ {
        wg.Add(1)
        go func() {
            defer wg.Done()
            count.Add(1) // 原子加 1
        }()
    }
    wg.Wait()

    if got := count.Load(); got != 100 {
        t.Errorf("count = %d, want 100", got)
    }
}
```

## 并发等待的写法

上方示例中的 `wg.Add(1)`, `go func()`, `defer wg.Done()` 这三步，在 Go 1.25 新增了简化写法 `wg.Go`，封装成了一行

```go
var wg sync.WaitGroup

for i := 0; i < 100; i++ {
    wg.Go(func() {
        doWork(i) // Go 1.22 起每次迭代的 i 都是独立变量，可以直接在闭包中使用
    })
}

wg.Wait()
```

如果需要错误收集、级联取消或并发限流，可以使用 `errgroup`，其本质上是带这三项能力的 `WaitGroup`

```go
import (
    "context"
    "fmt"
    "golang.org/x/sync/errgroup"
)

func fetchAll(parentCtx context.Context, urls []string) error {
    // 创建带级联取消能力的 Group 和派生 ctx
    g, ctx := errgroup.WithContext(parentCtx)
    
    // 限制最大并发数 (防止瞬间起几千个 Go 程)
    g.SetLimit(10)
    
    for _, url := range urls {
        g.Go(func() error {
            // 把派生 ctx 传给下游请求，以便接收取消信号
            return fetchURL(ctx, url)
        })
    }
    
    // 阻塞等待所有 Go 程结束，并返回第一个非 nil 的 error
    if err := g.Wait(); err != nil {
        return fmt.Errorf("fetch failed: %w", err)
    }
    return nil
}
```

需要注意的是 `wg.Go` 和 `errgroup` 都只负责等待 Go 程结束，并不能解决数据竞争，共享变量仍需要加锁或使用原子操作

## 结语

嗯，看来感觉像是把操作系统对进程线程的控制拿到程序了嘛，之前简单学了下 Go 语言基础，倒是没想到实际应用还有许多有意思的东西啊

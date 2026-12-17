---
slug: 295
title: 'Go 語言競態檢測 (Race Detector)'
author: yexca
date: '2026-12-17T20:48:00+09:00'
categories:
    - 技術學習
tags:
    - Go
    - Goroutine
---

{{< notice >}} 本文由 gemini-3.6-flash 翻譯 {{< /notice >}}

使用 Agent 編寫 Go 語言的後端時，會看到要求跑 CI 幾乎都會加上 race 測試，起初我以為只是和 Python 的 pytest 類似的測試工具，不過深入了解後發現是 Go 工具鏈內建的資料競爭檢測

## 資料競爭

Go 語言特有的 Go 程 Goroutine 相較於執行緒更加輕量化，不過當其並發並修改同一變數的時候就會出現資料競爭 (沒有加鎖，使用原子操作或 Go channel 的情況下)，而 race 檢測就是為了檢測出這個問題的

不過說到這類安全問題，我倒是第一反應想到了 Rust 語言，雖然我並沒有學習過，不過其「記憶體安全」與「無資料競爭」的宣稱倒是大名鼎鼎 (safe Rust 在編譯期就能禁止資料競爭，而 Go 則是在執行期檢測)，不過只是編譯一個程式 target 目錄的快取就讓硬碟立刻 20G 沒了，屬實讓我不想作為主流語言使用

而 C/C++ 這類語言不僅存在記憶體安全問題，資料競爭也要借助 ThreadSanitizer (`-fsanitize=thread`) 之類的工具檢測。Go 有 GC 和邊界檢查，通常算是記憶體安全的語言，但資料競爭依然需要開發者自己注意，沒想到官方工具鏈直接內建了檢測工具，一個參數就能開啟

## 問題情況

假設現在情況是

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

這種情況下直接跑 `go test` 大機率會通過測試，偶爾才會因為結果不是 100 而失敗，但是使用 `go test -race` 的話終端會輸出 `WARNING: DATA RACE` 並指出衝突的程式碼位置，測試也會被判定為失敗

這裡的原因是 `count++` 並不是原子操作，分成三步

1. 讀 (Read): 從記憶體讀取 `count` 的當前值到暫存器
2. 改 (Modify): 在暫存器將當前值加 1
3. 寫 (Write): 把結果寫回記憶體中的 `count`

在 100 個 Go 程並發修改的時候，假如其中兩個 Go 程拿到了同一個初始值，然後進行加 1 的話，最終寫回記憶體的結果並沒有加 2，只增加了 1

## 檢測機制

Go 的 race detector 是透過編譯期程式碼插樁與執行期 ThreadSanitizer (TSan) 引擎協同實現的，核心演算法是基於向量時鐘 (Vector Clock) 的 Happens-Before 關係檢測，整個檢測機制分為四個核心環節

一、編譯期插樁 (Instrumentation): 當使用 `-race` 參數進行編譯的時候，Go 編譯器會在生成的機器碼中自動插入檢測鉤子

- 記憶體存取: 在幾乎每一次記憶體讀、寫操作前，分別插入 `runtime.raceread` 和 `runtime.racewrite` 呼叫
- 函數呼叫: 在函數入口和出口處插入 `runtime.racefuncenter` 和 `runtime.racefuncexit` 用於即時維護呼叫堆疊
- 同步原語: 在 `sync.Mutex`, `chan`, `sync/atomic`, `sync.WaitGroup` 等底層實現中插入 `raceacquire` 和 `racerelease` 等同步事件通知

二、影子記憶體 (Shadow Memory)

為了記錄每塊記憶體的存取歷史，TSan 在虛擬記憶體中為程式的實際記憶體對映了一塊影子記憶體。以 Go 1.19 起大部分平台使用的 TSan v3 為例，每 8 位元組的應用程式記憶體對應 4 個 32 位元的影子槽位 (16 位元組)，每個槽位壓縮儲存了一次存取的元資料「存取者的槽位 ID (Sid)」、「邏輯時間戳記 (Epoch)」、「存取的位元組遮罩」以及「讀/寫、原子操作標誌位元」（舊版 TSan v2 則是 4 個 64 位元槽位共 32 位元組，記錄的是 TID）

這也是為什麼每次開啟 race 測試後電腦卡卡的原因 ε=( o｀ω′)ノ

三、向量時鐘與 Happens-Before 追蹤

TSan 並不直接關心物理時間，而是透過向量時鐘追蹤 Goroutine 之間的邏輯先後順序。每個 Goroutine 維護一個向量時鐘陣列，記錄自己當前的邏輯時鐘以及已知的其他 Goroutine 的最新時鐘

每當發生同步操作的時候，釋放方 (如 `Unlock`、向 channel 發送) 會把自己的向量時鐘寫入同步物件 (鎖、channel 等)，獲取方 (如 `Lock`、從 channel 接收) 再把同步物件的時鐘合併到自己的時鐘裡，這樣兩個 Go 程之間就透過同步物件建立起了 Happens-Before 關係

四、執行期即時衝突判定

每當插樁函數捕捉到一次記憶體讀寫，TSan 會將該次存取與對應位址的 4 個影子槽位進行逐一比對，只要同時滿足以下條件就會觸發資料競爭警告

1. 位址重疊: 兩次存取的位元組範圍有交集
2. 存在寫操作: 至少有一次是寫入
3. 不同 Goroutine: 兩次存取來自不同的 Goroutine
4. 非均為原子操作: 兩次都是原子操作的話不算競爭，這也是 `sync/atomic` 能解決問題的原因
5. 無 Happens-Before 關係: 影子槽位中記錄的舊存取時間戳記，大於當前 Goroutine 向量時鐘中對那個舊存取者的認知 (雙方沒有任何同步原語交接)

需要注意的是 race detector 是動態檢測，只能發現實際執行到的資料競爭，所以幾乎不會誤報，但是會漏報，再加上每個位址只保留 4 個歷史槽位，更早的存取會被擠掉。這也是為什麼在 CI 中需要配合足夠的測試覆蓋率

## 加鎖

那麼上方範例如何進行加鎖保證不會出現資料競爭呢，只需要用標準庫的 `sync.Mutex` (互斥鎖) 即可

```go
func TestRace(t *testing.T) {
    count := 0
    var mu sync.Mutex // 宣告互斥鎖
    var wg sync.WaitGroup
    
    for i := 0; i < 100; i++ {
        wg.Add(1)
        go func() {
            defer wg.Done()
            mu.Lock() // 加鎖，同一時間只允許一個 Goroutine 寫入
            count++
            mu.Unlock() // 解鎖，釋放鎖並同步記憶體狀態
        }()
    }
    wg.Wait()

    if count != 100 {
        t.Errorf("count = %d, want 100", count)
    }
}
```

這是一個簡單的情況，如果邏輯比較複雜的話，一般使用 `defer mu.Unlock()` 緊跟加鎖的後面以防止忘記解鎖導致死鎖

對於 `count++` 這種簡單計數，也可以使用 `sync/atomic` 的原子型態，比互斥鎖更輕量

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

## 並發等待的寫法

上方範例中的 `wg.Add(1)`, `go func()`, `defer wg.Done()` 這三步，在 Go 1.25 新增了簡化寫法 `wg.Go`，封裝成了一行

```go
var wg sync.WaitGroup

for i := 0; i < 100; i++ {
    wg.Go(func() {
        doWork(i) // Go 1.22 起每次疊代的 i 都是獨立變數，可以直接在閉包中使用
    })
}

wg.Wait()
```

如果需要錯誤收集、級聯取消或並發限流，可以使用 `errgroup`，其本質上是帶這三項能力的 `WaitGroup`

```go
import (
    "context"
    "fmt"
    "golang.org/x/sync/errgroup"
)

func fetchAll(parentCtx context.Context, urls []string) error {
    // 建立帶級聯取消能力的 Group 和衍生 ctx
    g, ctx := errgroup.WithContext(parentCtx)
    
    // 限制最大並發數 (防止瞬間啟動幾千個 Go 程)
    g.SetLimit(10)
    
    for _, url := range urls {
        g.Go(func() error {
            // 把衍生 ctx 傳給下游請求，以便接收取消信號
            return fetchURL(ctx, url)
        })
    }
    
    // 阻塞等待所有 Go 程結束，並傳回第一個非 nil 的 error
    if err := g.Wait(); err != nil {
        return fmt.Errorf("fetch failed: %w", err)
    }
    return nil
}
```

需要注意的是 `wg.Go` 和 `errgroup` 都只負責等待 Go 程結束，並不能解決資料競爭，共享變數仍需要加鎖或使用原子操作

## 結語

嗯，看來感覺像是把作業系統對行程與執行緒的控制拿到程式裡了嘛，之前簡單學了下 Go 語言基礎，倒是沒想到實際應用還有許多有意思的東西啊
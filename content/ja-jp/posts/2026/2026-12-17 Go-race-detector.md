---
slug: 295
title: 'Go 言語の競合検出（Race Detector）'
author: yexca
date: '2026-12-17T20:48:00+09:00'
categories:
    - 技術学習
tags:
    - Go
    - Goroutine
---

{{< notice >}} この記事は deepseek-flash によって翻訳されました {{< /notice >}}

Agent を使って Go 言語のバックエンドを書くとき、CI を回す要件にほぼ必ず race テストを追加するよう言われます。最初は Python の pytest に似たテストツールだと思っていましたが、詳しく調べてみると Go ツールチェーンに組み込まれたデータ競合検出でした。

## データ競合

Go 言語特有の Goroutine はスレッドより軽量ですが、複数の Goroutine が並行して同じ変数を変更するとデータ競合が発生します（ロック、アトミック操作、Go channel を使っていない場合）。race 検出はこの問題を見つけるためのものです。

とはいえ、こうした安全性の話で真っ先に思いついたのは Rust 言語でした。学習したことはありませんが、「メモリ安全」と「データ競合なし」という宣伝は有名です（safe Rust はコンパイル時にデータ競合を禁止できるのに対し、Go は実行時に検出します）。ただ、プログラムを一つコンパイルしただけで target ディレクトリのキャッシュがすぐに 20G も消費してしまうので、正直主流言語として使いたくない気持ちになりました。

一方、C/C++ のような言語はメモリ安全性の問題だけでなく、データ競合も ThreadSanitizer（`-fsanitize=thread`）のようなツールで検出する必要があります。Go は GC と境界チェックがあり、通常はメモリ安全な言語と見なされますが、データ競合については依然として開発者が注意する必要があります。まさか公式ツールチェーンに検出ツールが直接組み込まれていて、パラメータ一つで有効にできるとは思いませんでした。

## 問題の状況

今、次のような状況を想定します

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

この場合、そのまま `go test` を実行するとおそらくテストは通りますが、たまに結果が 100 にならず失敗します。しかし `go test -race` を使うと、ターミナルに `WARNING: DATA RACE` が出力され、競合しているコードの位置が示され、テストも失敗と判定されます。

ここでの原因は `count++` がアトミック操作ではなく、次の 3 ステップに分かれることです

1. 読み取り (Read): メモリから `count` の現在値をレジスタに読み込む
2. 変更 (Modify): レジスタ上で現在値に 1 を加える
3. 書き込み (Write): 結果をメモリ上の `count` に書き戻す

100 個の Goroutine が並行して変更するとき、例えば二つの Goroutine が同じ初期値を取得してから 1 を加えると、最終的にメモリへ書き戻される結果は 2 増えず、1 しか増えません。

## 検出メカニズム

Go の race detector は、コンパイル時のコード計装と実行時の ThreadSanitizer（TSan）エンジンが協調して実現されています。中核となるアルゴリズムはベクタークロック（Vector Clock）に基づく Happens-Before 関係の検出で、検出メカニズム全体は四つの主要な段階に分かれます。

一、コンパイル時の計装 (Instrumentation): `-race` パラメータを付けてコンパイルすると、Go コンパイラは生成する機械語に検出用フックを自動的に挿入します

- メモリアクセス: ほぼすべてのメモリ読み取り・書き込み操作の前に、それぞれ `runtime.raceread` と `runtime.racewrite` の呼び出しを挿入
- 関数呼び出し: 関数の入口と出口に `runtime.racefuncenter` と `runtime.racefuncexit` を挿入し、呼び出しスタックをリアルタイムに維持
- 同期プリミティブ: `sync.Mutex`、`chan`、`sync/atomic`、`sync.WaitGroup` などの低レベル実装に `raceacquire` や `racerelease` などの同期イベント通知を挿入

二、シャドウメモリ (Shadow Memory)

各メモリブロックのアクセス履歴を記録するため、TSan は仮想メモリ内でプログラムの実メモリに対応するシャドウメモリをマッピングします。Go 1.19 以降のほとんどのプラットフォームで使われている TSan v3 を例にすると、アプリケーションメモリの 8 バイトごとに対応する 4 つの 32 ビットシャドウスロット（16 バイト）があり、各スロットには「アクセス者のスロット ID (Sid)」「論理タイムスタンプ (Epoch)」「アクセスされたバイトマスク」「読み取り/書き込み・アトミック操作のフラグ」というアクセス 1 回分のメタデータが圧縮して格納されます（旧版の TSan v2 では 4 つの 64 ビットスロットで計 32 バイト、記録されるのは TID でした）。

これが race テストを有効にするたびに PC がカクカクになる理由でもあります ε=( o｀ω′)ノ

三、ベクタークロックと Happens-Before の追跡

TSan は物理時間を直接気にするのではなく、ベクタークロックによって Goroutine 間の論理的な前後関係を追跡します。各 Goroutine はベクタークロック配列を維持し、自分自身の現在の論理クロックと、把握している他の Goroutine の最新クロックを記録します。

同期操作が起きるたびに、解放側（`Unlock`、channel への送信など）は自分のベクタークロックを同期オブジェクト（ロック、channel など）に書き込み、取得側（`Lock`、channel からの受信など）は同期オブジェクトのクロックを自分のクロックにマージします。これにより二つの Goroutine の間に同期オブジェクトを介した Happens-Before 関係が成立します。

四、実行時のリアルタイム競合判定

計装された関数がメモリの読み取り・書き込みを捕捉するたびに、TSan はそのアクセスを該当アドレスの 4 つのシャドウスロットと一つずつ比較し、次の条件をすべて満たすとデータ競合の警告を発生させます

1. アドレスの重複: 二つのアクセスのバイト範囲に重なりがある
2. 書き込み操作の存在: 少なくとも一方が書き込み
3. 異なる Goroutine: 二つのアクセスが異なる Goroutine からのもの
4. 両方がアトミック操作ではない: 二つともアトミック操作なら競合ではない。これが `sync/atomic` で解決できる理由
5. Happens-Before 関係がない: シャドウスロットに記録された古いアクセスのタイムスタンプが、現在の Goroutine のベクタークロックにおけるその古いアクセス者についての認識より大きい（双方に同期プリミティブによる受け渡しがない）

注意点として、race detector は動的検出なので、実際に実行されたデータ競合しか発見できません。そのため誤報はほとんどありませんが、見逃しは発生します。さらに各アドレスに残される履歴スロットは 4 つだけなので、より古いアクセスは押し出されます。これが CI では十分なテストカバレッジと組み合わせる必要がある理由です。

## ロック

では上の例をロックしてデータ競合が起きないようにするにはどうすればよいでしょうか。標準ライブラリの `sync.Mutex`（相互排他ロック）を使うだけです

```go
func TestRace(t *testing.T) {
    count := 0
    var mu sync.Mutex // 相互排他ロックを宣言
    var wg sync.WaitGroup
    
    for i := 0; i < 100; i++ {
        wg.Add(1)
        go func() {
            defer wg.Done()
            mu.Lock() // ロックし、同時に一つの Goroutine だけが書き込めるようにする
            count++
            mu.Unlock() // ロックを解除し、ロックを解放してメモリ状態を同期する
        }()
    }
    wg.Wait()

    if count != 100 {
        t.Errorf("count = %d, want 100", count)
    }
}
```

これは単純なケースですが、ロジックが複雑な場合は一般に `defer mu.Unlock()` をロック取得の直後に書いて、解除忘れによるデッドロックを防ぎます。

`count++` のような単純なカウントには、`sync/atomic` のアトミック型を使うこともできます。相互排他ロックより軽量です。

```go
func TestAtomic(t *testing.T) {
    var count atomic.Int64
    var wg sync.WaitGroup

    for i := 0; i < 100; i++ {
        wg.Add(1)
        go func() {
            defer wg.Done()
            count.Add(1) // アトミックに 1 加算
        }()
    }
    wg.Wait()

    if got := count.Load(); got != 100 {
        t.Errorf("count = %d, want 100", got)
    }
}
```

## 並行処理の待機の書き方

上の例にある `wg.Add(1)`、`go func()`、`defer wg.Done()` の 3 ステップは、Go 1.25 で追加された簡略化記法 `wg.Go` により 1 行にまとめられます

```go
var wg sync.WaitGroup

for i := 0; i < 100; i++ {
    wg.Go(func() {
        doWork(i) // Go 1.22 以降、各イテレーションの i は独立した変数なので、クロージャ内で直接使える
    })
}

wg.Wait()
```

エラー収集、連鎖キャンセル、並行数制限が必要な場合は `errgroup` を使えます。実質的にはこれら 3 つの機能を備えた `WaitGroup` です

```go
import (
    "context"
    "fmt"
    "golang.org/x/sync/errgroup"
)

func fetchAll(parentCtx context.Context, urls []string) error {
    // 連鎖キャンセル機能を持つ Group と派生 ctx を作成
    g, ctx := errgroup.WithContext(parentCtx)
    
    // 最大並行数を制限（瞬間的に数千個の Goroutine が起動するのを防ぐ）
    g.SetLimit(10)
    
    for _, url := range urls {
        g.Go(func() error {
            // キャンセル信号を受け取れるよう、派生 ctx を下流のリクエストに渡す
            return fetchURL(ctx, url)
        })
    }
    
    // すべての Goroutine の終了をブロックして待ち、最初の非 nil の error を返す
    if err := g.Wait(); err != nil {
        return fmt.Errorf("fetch failed: %w", err)
    }
    return nil
}
```

注意点として、`wg.Go` と `errgroup` はどちらも Goroutine の終了を待つだけで、データ競合を解決するものではありません。共有変数には依然としてロックやアトミック操作が必要です。

## 結び

うーん、なんだか OS がプロセスやスレッドを制御する仕組みをプログラム側に持ってきたような感じですね。以前 Go 言語の基礎を少し学んだだけでしたが、実際に使うと面白いことがまだたくさんあるんだなと思いました。
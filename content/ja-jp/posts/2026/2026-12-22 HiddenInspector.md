---
slug: 296
title: 'SwiftUI の隠れた inspector が引き起こすメインスレッドフリーズの調査'
description: 'iPhone でリストを素早く先頭までスクロールすると、ラージタイトルとリストのセーフエリアが互いにレイアウトを誘発し、メインスレッドが無限ループに陥る。原因は常に非表示の inspector だった。本記事では再現、特定、修正、回帰テストを記録する。'
author: yexca
date: '2026-12-22T20:10:00+09:00'
mermaid: true
categories:
    - 開発実践
tags:
    - SwiftUI
    - UIKit
---

{{< notice >}} この記事は deepseek-flash によって翻訳されました {{< /notice >}}

{{< notice >}}本記事は Claude Opus 5.6 によって執筆されました{{< /notice >}}

Kano Navi for Apple は鹿乃まほろのファンメイドアプリで、iPhone、iPad、Mac に対応し、UI は SwiftUI で書かれています。テスト中に動的ページで問題を発見しました。iPhone でリストを素早く先頭までスクロールすると、メインスレッドが無限レイアウトに陥る可能性があり、アプリ全体が応答しなくなります。

原因は、ページ上にある `isPresented` が常に `false` の `.inspector` でした。それは一度も表示されないのに、ビューコントローラの階層を変えていました。本記事ではこの問題の再現、特定、修正、回帰テストを記録します。

{{< github repo="yexca/kano-navi-apple" >}}

## 問題の現象

動的ページで素早く上下にスクロールし、ラージタイトルが折りたたまれた後に再び先頭へ戻すと、2 つの状況が発生します:

- **軽微**: リストはすでに先頭に到達しているのにラージタイトルが展開されず、最初のコンテンツが折りたたまれたナビゲーションバーの下に止まる
- **深刻**: アプリが応答せず、CPU が 100% になり、メモリは最初 1 秒あたり約 40 MB の速度で増加する

問題は iOS 26 の実機で発生し、iPhone 17e シミュレータ（iOS 26.5）でも再現できます。シミュレータではアプリはクラッシュせず、レイアウトを続けるだけでした。実機でもクラッシュログは見つかりませんでした。問題のコードはリリース版には入っておらず、v0.1.1 は影響を受けません。

## 問題のコード

動的ページには Mac とワイド iPad でのみ使うフィルターサイドバーがあり、[このコミット](https://github.com/yexca/kano-navi-apple/commit/214c64cb2d8566153172de9ce9ee98554eb606fa)で追加されました:

```swift
.navigationTitle(.tabPosts)
.navigationSubtitle(subtitle ?? Text(verbatim: ""))
.inspector(isPresented: layout == .wide ? $showsInspector : .constant(false)) {
    PostTimelineInspector(/* … */)
}
```

`layout` は水平サイズクラス (`horizontalSizeClass`) によって決まり、iPhone の縦向きでは `.compact` になります。このとき `.constant(false)` が渡されるため、サイドバーは表示されず、画面上では違いが分かりません。

## 原因の分析

### 余分なコンテナが 1 層増える

`isPresented` はサイドバーを表示するかどうかだけを制御し、`.inspector` が存在するかどうかは制御しません。このモディファイアを書くだけで、ナビゲーションスタックとリストの間にコンテナが 1 層増えます:

```text
.inspector なし
UINavigationController
└─ topViewController（リストはここ）

.inspector あり、isPresented が false
UINavigationController
└─ topViewController（inspector のコンテナ）
   └─ リストを含むビューコントローラ
```

### レイアウトループ

フリーズ時に `sample` でメインスレッドを 2000 回サンプリングすると、すべて同じ UI コミット内にあり、コールスタックにアプリ自身のコードはありませんでした。コールスタックを整理すると、次のループが得られます:

```mermaid
flowchart TB
    A["ナビゲーションバーの再レイアウト<br/>ラージタイトルの展開または折りたたみ"] -->|"_positionNavigationBarHidden"| B["リストのセーフエリアが変化"]
    B -->|"setSafeAreaInsets"| C["リストのスクロール位置が変化"]
    C -->|"_notifyDidScroll"| D["ナビゲーションバーがスクロール通知を受信"]
    D -->|"_observeScrollViewDidScroll"| A
```

ラージタイトルの高さはスクロール位置に依存し、スクロール位置はセーフエリアの影響を受け、セーフエリアはナビゲーションバーの高さで決まります。通常はこのプロセスがすぐ収束しますが、コンテナが 1 層増えると、素早く先頭へ戻したときにループし続ける可能性があります。

注意すべき点として、コンテナとフリーズの関係は対照実験で裏付けられていますが、コンテナがなぜループを収束させなくするのかは、コールスタックからの推測です。UIKit はオープンソースではないため、直接確認できません。

react-native-screens には原理が近い issue があります: [#5129](https://github.com/software-mansion/react-native-screens/issues/5129)。これも iOS 26 以降のラージタイトルページで発生し、セーフエリア、スクロール位置、ナビゲーションバーのレイアウトが互いに誘発し合って最終的にメインスレッドをフリーズさせます。ただし、引き金となるコードは異なります。

## 再現方法

異なる修正方法を比較するには、繰り返し実行できるジェスチャーが必要です。

XCUITest の通常のドラッグでは再現できず、新旧 2 版のコードで合計 4 ラウンド実行してもフリーズしませんでした。XCUITest は各操作の前に UI が静止するのを待ちますが、問題は連続した素早いスクロールでのみ発生します。

解決方法は、複数の素早いスクロールを同じタッチイベントにまとめ、途中でアプリを待たないことです。ここでは XCTest のプライベート API を使っているため、一時的なプロジェクトにのみ適しています。概略コードは次のとおりです:

```objc
id record = [[XCSynthesizedEventRecord alloc] initWithName:@"flings" interfaceOrientation:1];
double t = 0;
for (各フリック) {
    id path = [[XCPointerEventPath alloc] initForTouchAtPoint:開始点 offset:t];
    // 0.07–0.16 秒で 8 ステップに分けて 250–480 pt 移動
    [path moveToPoint:… atOffset:…];
    [path liftUpAtOffset:t + 長さ];
    [record addPointerEventPath:path];
    t += 長さ + 間隔;  // 間隔は 0.12–0.9 秒のランダム値
}
[XCUIDevice.sharedDevice.eventSynthesizer synthesizeEvent:record completion:…];
```

ジェスチャーはまず上方向へ 1 回から 3 回スクロールし、その後同じ回数以上下方向へスクロールして、確実に先頭に到達させます。乱数には固定シードを使うため、異なる修正方法でも同じジェスチャー群で比較できます。

CPU が 100% でも必ずしもフリーズとは限らず、シミュレータの起動が遅いときや通常のスクロール時にも発生します。そのため、プロセスをサンプリングして、コールスタックにループ内のメソッドが含まれているか確認する必要があります:

```bash
sample <pid> 2 -file hang.txt
grep _positionNavigationBarHidden hang.txt
```

## 原因の特定

各回で 1 か所ずつ変更し、同じジェスチャーで実行します。1 ラウンドは約 40 から 60 秒です。主な結果は次のとおりです:

| 変更 | フリーズ / 総ラウンド数 | 結論 |
| --- | --- | --- |
| 変更なし | 3 / 7 | 基準。フリーズするかどうかはジェスチャーに依存 |
| スクロール最適化前のコードに戻す | 1 / 1 | 最適化とは無関係 |
| `scrollPosition` を削除 | 2 / 2 | 無関係 |
| 先頭を離れてから位置を固定 | 1 / 2 | 効果なし |
| 左右の余白を削除 | 2 / 2 | 無関係 |
| プル・トゥ・リフレッシュを削除 | 2 / 2 | 無関係 |
| サブタイトルをツールバー表示に変更 | 1 / 4 | 未解決 |
| サブタイトルを削除 | 0 / 3 | トリガー条件の 1 つ |
| **`.inspector` を削除** | **0 / 6** | **根本原因** |

3 点、補足します:

1. **スクロール最適化**：問題が発見されたバージョンにはちょうどその日の[スクロール性能最適化](https://github.com/yexca/kano-navi-apple/commit/445e3e6)が含まれていたため、最適化が持ち込んだ問題と誤認しやすいですが、最適化前のコードでも同様にフリーズします
2. **`scrollPosition`**：現在の閲覧位置を固定する役割を担い、現象に最も近く、最初に疑った対象ですが、削除してもやはりフリーズします
3. **サブタイトル**：ラージタイトル領域を高くするため、削除するとフリーズしなくなりますが、`.inspector` だけを削除してサブタイトルを残してもフリーズしません。したがってサブタイトルはトリガー条件にすぎず、根本原因ではありません

## 修正

ワイドレイアウトの場合にのみ `.inspector` を追加し、狭いレイアウトでは元のビューをそのまま返します:

```swift
private struct WideInspector<Inspector: View>: ViewModifier {
    @Binding var isPresented: Bool
    let inspector: () -> Inspector

    @Environment(\.screenLayout) private var layout

    func body(content: Content) -> some View {
        if layout == .wide {
            content.inspector(isPresented: $isPresented, content: inspector)
        } else {
            content
        }
    }
}
```

初期化メソッドは省略しています。完全なコードは [View+WideInspector.swift](https://github.com/yexca/kano-navi-apple/blob/effa55d1226c199c40f38ccd6cd66334ad7f4943/KanoNavi/Shared/Platform/View%2BWideInspector.swift) を参照してください。

この書き方には 1 つの代償があります。`if` の 2 つの分岐は SwiftUI において異なる構造的同一性 (Structural Identity) を持ち、レイアウトがワイドと狭いの間で切り替わるとき、リストが再作成されます。切り替えはウィンドウのサイズクラスが変わるときにのみ発生し、頻度は低いので許容できます。表示中の画像に影響しないよう、画像ビューアのモディファイアも `wideInspector` の外側に移しました。

修正後、同じジェスチャーで 2 ラウンド実行してもフリーズせず、実機でも正常に戻ることを確認しました。

## 回帰テスト

ジェスチャーで回帰テストを行うにはプライベート API が必要で、結果にもランダム性があります。ここではビュー階層を直接確認する方法に変更します。狭いレイアウトでは、リストを含むビューコントローラがナビゲーションスタックの `topViewController` でなければなりません。

```swift
@Test func compactLayoutPutsNothingBetweenTheNavigationBarAndTheList() throws {
    let hosted = try HostedView(
        NavigationStack {
            ScrollView {
                Text(verbatim: "Row")
            }
            .wideInspector(isPresented: .constant(true)) {
                Text(verbatim: "Inspector")
            }
            .navigationTitle(Text(verbatim: "Title"))
        }
        .environment(\.horizontalSizeClass, .compact),
        size: CGSize(width: 390, height: 844))
    defer { hosted.close() }

    let list = try #require(firstScrollView(in: hosted.window))
    let owner = try #require(viewController(of: list))
    let navigation = try #require(owner.navigationController)
    #expect(owner === navigation.topViewController)
}
```

`HostedView` はプロジェクト内のテスト補助型で、ビューを実際のウィンドウに入れる役割を担います。旧い書き方に戻すと、このテストは失敗します。修正とテストはどちらも[このコミット](https://github.com/yexca/kano-navi-apple/commit/effa55d1226c199c40f38ccd6cd66334ad7f4943)にあります。

## まとめ

- `.inspector(isPresented: .constant(false))` は `.inspector` がないのと同等ではありません。それでもビューコントローラの階層を変えます。一部のプラットフォームでのみ使うコンテナ系モディファイアは、常に追加して隠すのではなく、条件付きで追加すべきです
- コールスタックがシステムフレームワークのメソッドばかりでも、自分のビュー構造を確認すべきです。トリガー条件がそこにあるかもしれません
- XCUITest は UI が静止するのを待つため、連続した素早いスクロールに関係する問題は、合成したタッチイベントで再現する必要があります
- 安定して再現しにくい UI 問題では、ビュー構造を検査するテストのほうがジェスチャーのシミュレーションより信頼できます
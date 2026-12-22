---
slug: 296
title: 'SwiftUI 隱藏的 inspector 導致主執行緒卡死的排查'
description: 'iPhone 上快速滑回列表頂端時，大標題與列表安全區域互相觸發排版，主執行緒陷入無限迴圈。原因是一個始終隱藏的 inspector，本文記錄重現、定位、修復與回歸測試。'
author: yexca
date: '2026-12-22T20:10:00+09:00'
mermaid: true
categories:
    - 開發實踐
tags:
    - SwiftUI
    - UIKit
---

{{< notice >}} 本文由 deepseek-flash 翻譯 {{< /notice >}}

{{< notice >}}本文由 Claude Opus 5.6 書寫{{< /notice >}}

Kano Navi for Apple 是鹿乃まほろ的粉絲自製應用，支援 iPhone、iPad 和 Mac，介面使用 SwiftUI 撰寫。在測試時發現了動態頁面的一個問題：在 iPhone 上快速滑回列表頂端，主執行緒有機率陷入無限排版，整個 App 失去回應。

原因是頁面上有一個 `isPresented` 恆為 `false` 的 `.inspector`。它從不顯示，卻改變了檢視控制器的階層。本文記錄這個問題的重現、定位、修復和回歸測試。

{{< github repo="yexca/kano-navi-apple" >}}

## 問題現象

在動態頁快速上下滑動，大標題收起後再滑回頂端，會出現兩種情況：

- **輕微**：列表已經到頂，大標題沒有展開，第一條內容停在收起的導覽列下方
- **嚴重**：App 無回應，CPU 佔滿，記憶體一開始以每秒約 40 MB 的速度增加

問題出現在 iOS 26 的實機上，在 iPhone 17e 模擬器（iOS 26.5）上可以重現。模擬器上 App 沒有崩潰，只是一直在排版，實機上也找不到崩潰日誌。出問題的程式碼沒有進入發布版本，v0.1.1 不受影響。

## 問題程式碼

動態頁有一個篩選側邊欄，只用於 Mac 和寬螢幕 iPad，是在[這個提交](https://github.com/yexca/kano-navi-apple/commit/214c64cb2d8566153172de9ce9ee98554eb606fa)中加入：

```swift
.navigationTitle(.tabPosts)
.navigationSubtitle(subtitle ?? Text(verbatim: ""))
.inspector(isPresented: layout == .wide ? $showsInspector : .constant(false)) {
    PostTimelineInspector(/* … */)
}
```

`layout` 由水平尺寸類別 (`horizontalSizeClass`) 決定，iPhone 直向時為 `.compact`，此時傳入 `.constant(false)`，側邊欄不會顯示，介面上看不出任何差別。

## 原因分析

### 多出來的一層容器

`isPresented` 只控制側邊欄是否顯示，不控制 `.inspector` 是否存在。只要寫了這個修飾符，導覽堆疊和列表之間就會多出一層容器：

```text
沒有 .inspector
UINavigationController
└─ topViewController（列表在這裡）

有 .inspector，isPresented 為 false
UINavigationController
└─ topViewController（inspector 的容器）
   └─ 列表所在的檢視控制器
```

### 排版迴圈

卡死時用 `sample` 對主執行緒取樣 2000 次，全部落在同一次介面提交中，呼叫堆疊裡沒有 App 自己的程式碼。按呼叫堆疊整理，可以得到下面的迴圈：

```mermaid
flowchart TB
    A["導覽列重新排版<br/>大標題展開或收起"] -->|"_positionNavigationBarHidden"| B["列表的安全區域改變"]
    B -->|"setSafeAreaInsets"| C["列表的捲動位置改變"]
    C -->|"_notifyDidScroll"| D["導覽列收到捲動通知"]
    D -->|"_observeScrollViewDidScroll"| A
```

大標題的高度取決於捲動位置，捲動位置又受安全區域影響，而安全區域由導覽列的高度決定。正常情況下這個過程很快收斂，多了一層容器後，快速滑回頂端時就可能一直循環下去。

需要說明的是，容器與卡死的關係有對照實驗支持，而容器為什麼會讓迴圈無法收斂，是根據呼叫堆疊作出的推測，UIKit 沒有開源，無法直接確認。

react-native-screens 有一個原理相近的 issue：[#5129](https://github.com/software-mansion/react-native-screens/issues/5129)。它同樣發生在 iOS 26 及以上的大標題頁面，安全區域、捲動位置和導覽列排版互相觸發，最終卡死主執行緒，只是觸發的程式碼不同。

## 重現方法

要比較不同的改法，需要一套可以重複執行的手勢。

XCUITest 的一般拖曳無法重現，新舊兩版程式碼共跑了 4 輪都沒有卡死。它在每次操作前會等待介面靜止，而問題只在連續快滑時出現。

解決方法是把多次快滑合成到同一個觸控事件裡，中間不等待 App。這裡用到了 XCTest 的私有介面，只適合放在臨時專案中，示意程式碼如下：

```objc
id record = [[XCSynthesizedEventRecord alloc] initWithName:@"flings" interfaceOrientation:1];
double t = 0;
for (每一次快滑) {
    id path = [[XCPointerEventPath alloc] initForTouchAtPoint:起点 offset:t];
    // 0.07–0.16 秒内分 8 步移动 250–480 pt
    [path moveToPoint:… atOffset:…];
    [path liftUpAtOffset:t + 时长];
    [record addPointerEventPath:path];
    t += 时长 + 间隔;  // 间隔为 0.12–0.9 秒的随机值
}
[XCUIDevice.sharedDevice.eventSynthesizer synthesizeEvent:record completion:…];
```

手勢先上滑 1 到 3 次，再下滑相同或更多次，保證能夠到達頂端。隨機數使用固定種子，不同的改法就能用同一組手勢比較。

CPU 佔滿不一定是卡死，模擬器啟動慢或正常捲動時也會出現。因此還需要對行程取樣，確認呼叫堆疊中包含迴圈裡的方法：

```bash
sample <pid> 2 -file hang.txt
grep _positionNavigationBarHidden hang.txt
```

## 定位原因

每次只改動一處，用同樣的手勢執行，每輪約 40 到 60 秒。主要結果如下：

| 改動 | 卡死 / 總輪數 | 結論 |
| --- | --- | --- |
| 不改 | 3 / 7 | 基準，是否卡死與手勢有關 |
| 換回捲動最佳化前的程式碼 | 1 / 1 | 與最佳化無關 |
| 去掉 `scrollPosition` | 2 / 2 | 無關 |
| 離開頂端後才固定位置 | 1 / 2 | 無效 |
| 去掉左右留白 | 2 / 2 | 無關 |
| 去掉下拉重新整理 | 2 / 2 | 無關 |
| 副標題改用工具列顯示 | 1 / 4 | 未解決 |
| 去掉副標題 | 0 / 3 | 觸發條件之一 |
| **去掉 `.inspector`** | **0 / 6** | **根本原因** |

有三點值得說明：

1. **捲動最佳化**：發現問題的版本剛好包含當天的[捲動效能最佳化](https://github.com/yexca/kano-navi-apple/commit/445e3e6)，容易誤判為最佳化引入的問題，而最佳化前的程式碼同樣會卡死
2. **`scrollPosition`**：它負責固定目前瀏覽的位置，與現象最接近，是最先懷疑的對象，但去掉後依然卡死
3. **副標題**：它讓大標題區域更高，去掉後沒有再卡死，但只去掉 `.inspector`、保留副標題也不會卡死，所以副標題只是觸發條件，不是根本原因

## 修復

只在寬螢幕佈局下添加 `.inspector`，窄螢幕佈局直接回傳原檢視：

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

以上省略了初始化方法，完整程式碼見 [View+WideInspector.swift](https://github.com/yexca/kano-navi-apple/blob/effa55d1226c199c40f38ccd6cd66334ad7f4943/KanoNavi/Shared/Platform/View%2BWideInspector.swift)。

這種寫法有一個代價。`if` 的兩個分支在 SwiftUI 中具有不同的結構識別 (Structural Identity)，佈局在寬窄之間切換時，列表會重新建立。切換只發生在視窗的尺寸類別變化時，頻率很低，可以接受。為了不影響正在檢視的圖片，圖片檢視器的修飾符也移到了 `wideInspector` 外層。

修復後用同樣的手勢執行 2 輪沒有卡死，實機上也確認恢復正常。

## 回歸測試

用手勢做回歸測試需要私有介面，結果也有隨機性。這裡改為直接檢查檢視階層：窄螢幕佈局下，列表所在的檢視控制器必須就是導覽堆疊的 `topViewController`。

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

`HostedView` 是專案裡的測試輔助型別，負責把檢視放進實際的視窗中。換回舊寫法後，這個測試會失敗。修復與測試都在[這個提交](https://github.com/yexca/kano-navi-apple/commit/effa55d1226c199c40f38ccd6cd66334ad7f4943)中。

## 總結

- `.inspector(isPresented: .constant(false))` 不等於沒有 `.inspector`，它仍然會改變檢視控制器的階層。只在部分平台使用的容器類修飾符，應當按條件加入，而不是始終加入再隱藏
- 呼叫堆疊裡全是系統框架的方法時，也要檢查自己的檢視結構，觸發條件可能就在其中
- XCUITest 會等待介面靜止，與連續快滑有關的問題需要用合成的觸控事件重現
- 對於難以穩定觸發的介面問題，檢查檢視結構的測試比模擬手勢更可靠
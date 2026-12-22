---
slug: 296
title: 'SwiftUI 隐藏的 inspector 导致主线程卡死的排查'
description: 'iPhone 上快速滑回列表顶部时，大标题与列表安全区互相触发排版，主线程陷入死循环。原因是一个始终隐藏的 inspector，本文记录复现、定位、修复与回归测试。'
author: yexca
date: '2026-12-22T20:10:00+09:00'
mermaid: true
categories:
    - 开发实践
tags:
    - SwiftUI
    - UIKit
---

{{< notice >}}本文由 Claude Opus 5.6 书写{{< /notice >}}

Kano Navi for Apple 是鹿乃まほろ的粉丝自制应用，支持 iPhone、iPad 和 Mac，界面使用 SwiftUI 编写。在测试的时候发现了动态页面的一个问题：在 iPhone 上快速滑回列表顶部，主线程有概率陷入无限排版，整个 App 失去响应。

原因是页面上有一个 `isPresented` 恒为 `false` 的 `.inspector`。它从不显示，却改变了视图控制器的层级。本文记录这个问题的复现、定位、修复和回归测试。

{{< github repo="yexca/kano-navi-apple" >}}

## 问题现象

在动态页快速上下滑动，大标题收起后再滑回顶部，会出现两种情况：

- **轻微**：列表已经到顶，大标题没有展开，第一条内容停在收起的导航栏下方
- **严重**：App 无响应，CPU 占满，内存一开始以每秒约 40 MB 的速度增长

问题出现在 iOS 26 的真机上，在 iPhone 17e 模拟器（iOS 26.5）上可以复现。模拟器上 App 没有崩溃，只是一直在排版，真机上也没有找到崩溃日志。出问题的代码没有进入发布版本，v0.1.1 不受影响。

## 问题代码

动态页有一个筛选侧栏，只用于 Mac 和宽屏 iPad，在[这个提交](https://github.com/yexca/kano-navi-apple/commit/214c64cb2d8566153172de9ce9ee98554eb606fa)中加入：

```swift
.navigationTitle(.tabPosts)
.navigationSubtitle(subtitle ?? Text(verbatim: ""))
.inspector(isPresented: layout == .wide ? $showsInspector : .constant(false)) {
    PostTimelineInspector(/* … */)
}
```

`layout` 由水平尺寸类别 (`horizontalSizeClass`) 决定，iPhone 竖屏时为 `.compact`，此时传入 `.constant(false)`，侧栏不会显示，界面上看不出任何区别。

## 原因分析

### 多出来的一层容器

`isPresented` 只控制侧栏是否显示，不控制 `.inspector` 是否存在。只要写了这个修饰符，导航栈和列表之间就会多出一层容器：

```text
没有 .inspector
UINavigationController
└─ topViewController（列表在这里）

有 .inspector，isPresented 为 false
UINavigationController
└─ topViewController（inspector 的容器）
   └─ 列表所在的视图控制器
```

### 排版循环

卡死时用 `sample` 对主线程采样 2000 次，全部落在同一次界面提交中，调用栈里没有 App 自己的代码。按调用栈整理，可以得到下面的循环：

```mermaid
flowchart TB
    A["导航栏重新排版<br/>大标题展开或收起"] -->|"_positionNavigationBarHidden"| B["列表的安全区改变"]
    B -->|"setSafeAreaInsets"| C["列表的滚动位置改变"]
    C -->|"_notifyDidScroll"| D["导航栏收到滚动通知"]
    D -->|"_observeScrollViewDidScroll"| A
```

大标题的高度取决于滚动位置，滚动位置又受安全区影响，而安全区由导航栏的高度决定。正常情况下这个过程很快收敛，多了一层容器后，快速滑回顶部时就可能一直循环下去。

需要说明的是，容器与卡死的关系有对照实验支持，而容器为什么会让循环无法收敛，是根据调用栈作出的推测，UIKit 没有开源，无法直接确认。

react-native-screens 有一个原理相近的 issue：[#5129](https://github.com/software-mansion/react-native-screens/issues/5129)。它同样发生在 iOS 26 及以上的大标题页面，安全区、滚动位置和导航栏排版互相触发，最终卡死主线程，只是触发的代码不同。

## 复现方法

要对比不同的改法，需要一套可以重复执行的手势。

XCUITest 的普通拖动无法复现，新旧两版代码共跑了 4 轮都没有卡死。它在每次操作前会等待界面静止，而问题只在连续快滑时出现。

解决方法是把多次快滑合成到同一个触摸事件里，中间不等待 App。这里用到了 XCTest 的私有接口，只适合放在临时工程中，示意代码如下：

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

手势先上滑 1 到 3 次，再下滑相同或更多次，保证能够到达顶部。随机数使用固定种子，不同的改法就能用同一组手势对比。

CPU 占满不一定是卡死，模拟器启动慢或正常滚动时也会出现。因此还需要对进程采样，确认调用栈中包含循环里的方法：

```bash
sample <pid> 2 -file hang.txt
grep _positionNavigationBarHidden hang.txt
```

## 定位原因

每次只改动一处，用同样的手势运行，每轮约 40 到 60 秒。主要结果如下：

| 改动 | 卡死 / 总轮数 | 结论 |
| --- | --- | --- |
| 不改 | 3 / 7 | 基准，是否卡死与手势有关 |
| 换回滚动优化前的代码 | 1 / 1 | 与优化无关 |
| 去掉 `scrollPosition` | 2 / 2 | 无关 |
| 离开顶部后才固定位置 | 1 / 2 | 无效 |
| 去掉左右留白 | 2 / 2 | 无关 |
| 去掉下拉刷新 | 2 / 2 | 无关 |
| 副标题改用工具栏显示 | 1 / 4 | 未解决 |
| 去掉副标题 | 0 / 3 | 触发条件之一 |
| **去掉 `.inspector`** | **0 / 6** | **根本原因** |

有三点值得说明：

1. **滚动优化**：发现问题的版本刚好包含当天的[滚动性能优化](https://github.com/yexca/kano-navi-apple/commit/445e3e6)，容易误判为优化引入的问题，而优化前的代码同样会卡死
2. **`scrollPosition`**：它负责固定当前浏览的位置，与现象最接近，是最先怀疑的对象，但去掉后依然卡死
3. **副标题**：它让大标题区域更高，去掉后没有再卡死，但只去掉 `.inspector`、保留副标题也不会卡死，所以副标题只是触发条件，不是根本原因

## 修复

只在宽屏布局下添加 `.inspector`，窄屏布局直接返回原视图：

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

以上省略了初始化方法，完整代码见 [View+WideInspector.swift](https://github.com/yexca/kano-navi-apple/blob/effa55d1226c199c40f38ccd6cd66334ad7f4943/KanoNavi/Shared/Platform/View%2BWideInspector.swift)。

这种写法有一个代价。`if` 的两个分支在 SwiftUI 中具有不同的结构标识 (Structural Identity)，布局在宽窄之间切换时，列表会重新创建。切换只发生在窗口的尺寸类别变化时，频率很低，可以接受。为了不影响正在查看的图片，图片查看器的修饰符也移到了 `wideInspector` 外层。

修复后用同样的手势运行 2 轮没有卡死，真机上也确认恢复正常。

## 回归测试

用手势做回归测试需要私有接口，结果也有随机性。这里改为直接检查视图层级：窄屏布局下，列表所在的视图控制器必须就是导航栈的 `topViewController`。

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

`HostedView` 是项目里的测试辅助类型，负责把视图放进真实的窗口中。换回旧写法后，这个测试会失败。修复与测试都在[这个提交](https://github.com/yexca/kano-navi-apple/commit/effa55d1226c199c40f38ccd6cd66334ad7f4943)中。

## 总结

- `.inspector(isPresented: .constant(false))` 不等于没有 `.inspector`，它仍然会改变视图控制器的层级。只在部分平台使用的容器类修饰符，应当按条件添加，而不是始终添加再隐藏
- 调用栈里全是系统框架的方法时，也要检查自己的视图结构，触发条件可能就在其中
- XCUITest 会等待界面静止，与连续快滑有关的问题需要用合成的触摸事件复现
- 对于难以稳定触发的界面问题，检查视图结构的测试比模拟手势更可靠

---
slug: 296
title: 'Diagnosing a Main Thread Hang Caused by a Hidden SwiftUI Inspector'
description: 'When rapidly swiping back to the top of the list on iPhone, the large title and the list safe area trigger layout changes back and forth, sending the main thread into an infinite loop. The cause is an inspector that is always hidden; this article documents reproduction, diagnosis, fix, and regression testing.'
author: yexca
date: '2026-12-22T20:10:00+09:00'
mermaid: true
categories:
    - Development Practices
tags:
    - SwiftUI
    - UIKit
---

{{< notice >}} This article was translated by deepseek-flash {{< /notice >}}

{{< notice >}}This article was written by Claude Opus 5.6{{< /notice >}}

Kano Navi for Apple is a fan-made app for 鹿乃まほろ, supporting iPhone, iPad, and Mac, with its interface written in SwiftUI. During testing, a problem was found on the feed page: when rapidly swiping back to the top of the list on iPhone, the main thread can get stuck in an infinite layout loop, and the entire app becomes unresponsive.

The cause is an `.inspector` on the page whose `isPresented` is always `false`. It is never shown, yet it changes the view controller hierarchy. This article documents the reproduction, diagnosis, fix, and regression testing of this issue.

{{< github repo="yexca/kano-navi-apple" >}}

## Symptoms

When rapidly swiping up and down on the feed page, after the large title collapses and then swiping back to the top, two cases can occur:

- **Minor**: The list has reached the top, the large title does not expand, and the first item remains below the collapsed navigation bar.
- **Severe**: The app becomes unresponsive, CPU usage maxes out, and memory initially grows at about 40 MB per second.

The issue occurs on physical devices running iOS 26 and can be reproduced on the iPhone 17e simulator (iOS 26.5). In the simulator, the app does not crash; it just keeps laying out. No crash log was found on the physical device either. The problematic code did not make it into a release, so v0.1.1 is unaffected.

## Problematic Code

The feed page has a filter sidebar used only on Mac and wide-screen iPad, added in [this commit](https://github.com/yexca/kano-navi-apple/commit/214c64cb2d8566153172de9ce9ee98554eb606fa):

```swift
.navigationTitle(.tabPosts)
.navigationSubtitle(subtitle ?? Text(verbatim: ""))
.inspector(isPresented: layout == .wide ? $showsInspector : .constant(false)) {
    PostTimelineInspector(/* … */)
}
```

`layout` is determined by the horizontal size class (`horizontalSizeClass`). On iPhone in portrait it is `.compact`, so `.constant(false)` is passed; the sidebar does not appear, and there is no visible difference in the UI.

## Cause Analysis

### An Extra Container Layer

`isPresented` only controls whether the sidebar is displayed; it does not control whether `.inspector` exists. As long as this modifier is present, an extra container layer sits between the navigation stack and the list:

```text
Without .inspector
UINavigationController
└─ topViewController (the list is here)

With .inspector, isPresented is false
UINavigationController
└─ topViewController (inspector's container)
   └─ View controller containing the list
```

### Layout Loop

When the hang occurs, sampling the main thread 2000 times with `sample` shows all samples in the same UI commit, with none of the app's own code in the call stack. Organizing the call stack gives the following loop:

```mermaid
flowchart TB
    A["Navigation bar lays out again<br/>Large title expands or collapses"] -->|"_positionNavigationBarHidden"| B["List safe area changes"]
    B -->|"setSafeAreaInsets"| C["List scroll position changes"]
    C -->|"_notifyDidScroll"| D["Navigation bar receives scroll notification"]
    D -->|"_observeScrollViewDidScroll"| A
```

The large title height depends on the scroll position, the scroll position is affected by the safe area, and the safe area is determined by the navigation bar height. Normally this process converges quickly; with the extra container layer, rapidly swiping back to the top can cause it to loop indefinitely.

It should be noted that the relationship between the container and the hang is supported by a controlled experiment, while why the container prevents the loop from converging is an inference based on the call stack; UIKit is not open source, so this cannot be confirmed directly.

react-native-screens has an issue with a similar mechanism: [#5129](https://github.com/software-mansion/react-native-screens/issues/5129). It also occurs on large-title pages in iOS 26 and later, where the safe area, scroll position, and navigation bar layout trigger each other and ultimately hang the main thread; only the triggering code differs.

## Reproduction Method

To compare different changes, a repeatable set of gestures is needed.

Regular XCUITest drags cannot reproduce it; both the old and new code ran 4 rounds without hanging. It waits for the UI to become idle before each action, while the problem only appears during rapid consecutive swipes.

The solution is to combine multiple rapid swipes into a single touch event, without waiting for the app in between. This uses private XCTest APIs and is only suitable for a temporary project. Illustrative code:

```objc
id record = [[XCSynthesizedEventRecord alloc] initWithName:@"flings" interfaceOrientation:1];
double t = 0;
for (each quick swipe) {
    id path = [[XCPointerEventPath alloc] initForTouchAtPoint:startPoint offset:t];
    // move 250–480 pt in 8 steps over 0.07–0.16 seconds
    [path moveToPoint:… atOffset:…];
    [path liftUpAtOffset:t + duration];
    [record addPointerEventPath:path];
    t += duration + interval;  // interval is a random value from 0.12–0.9 seconds
}
[XCUIDevice.sharedDevice.eventSynthesizer synthesizeEvent:record completion:…];
```

The gesture first swipes up 1 to 3 times, then swipes down the same number of times or more, ensuring it reaches the top. The random numbers use a fixed seed, so different changes can be compared using the same set of gestures.

Maxed-out CPU does not necessarily mean a hang; it can also occur during slow simulator startup or normal scrolling. Therefore, the process also needs to be sampled to confirm that the call stack contains methods from the loop:

```bash
sample <pid> 2 -file hang.txt
grep _positionNavigationBarHidden hang.txt
```

## Identifying the Cause

Only one change was made at a time, and each was run with the same gestures; each round took about 40 to 60 seconds. The main results are as follows:

| Change | Hangs / Total runs | Conclusion |
| --- | --- | --- |
| No change | 3 / 7 | Baseline; whether it hangs depends on the gesture |
| Revert to code before scroll optimization | 1 / 1 | Unrelated to optimization |
| Remove `scrollPosition` | 2 / 2 | Unrelated |
| Anchor position only after leaving top | 1 / 2 | No effect |
| Remove horizontal padding | 2 / 2 | Unrelated |
| Remove pull-to-refresh | 2 / 2 | Unrelated |
| Show subtitle in toolbar instead | 1 / 4 | Not resolved |
| Remove subtitle | 0 / 3 | One of the triggers |
| **Remove `.inspector`** | **0 / 6** | **Root cause** |

Three points are worth noting:

1. **Scroll optimization**: The version where the issue was found happened to include that day's [scroll performance optimization](https://github.com/yexca/kano-navi-apple/commit/445e3e6), making it easy to misjudge the issue as introduced by the optimization; however, the code before the optimization hangs as well.
2. **`scrollPosition`**: It is responsible for anchoring the current browsing position, which is closest to the symptom, so it was the first suspect; however, it still hangs after removal.
3. **Subtitle**: It makes the large-title area taller, and there were no more hangs after removing it. However, removing only `.inspector` while keeping the subtitle also prevents the hang, so the subtitle is only a trigger, not the root cause.

## Fix

Add `.inspector` only in wide layouts; in compact layouts, return the original view directly:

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

The initializer is omitted above; see [View+WideInspector.swift](https://github.com/yexca/kano-navi-apple/blob/effa55d1226c199c40f38ccd6cd66334ad7f4943/KanoNavi/Shared/Platform/View%2BWideInspector.swift) for the full code.

This approach has a cost. The two branches of `if` have different structural identity in SwiftUI, so the list is recreated when the layout switches between wide and compact. The switch only occurs when the window's size class changes, which is rare and acceptable. To avoid affecting an image currently being viewed, the image viewer's modifier was also moved outside `wideInspector`.

After the fix, 2 rounds with the same gestures did not hang, and recovery was confirmed on a physical device.

## Regression Test

Gesture-based regression testing requires private APIs, and the results are also nondeterministic. Here, the approach was changed to directly inspect the view hierarchy: in compact layout, the view controller containing the list must be the navigation stack's `topViewController`.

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

`HostedView` is a test helper type in the project that places the view in a real window. Reverting to the old approach makes this test fail. Both the fix and the test are in [this commit](https://github.com/yexca/kano-navi-apple/commit/effa55d1226c199c40f38ccd6cd66334ad7f4943).

## Summary

- `.inspector(isPresented: .constant(false))` is not the same as having no `.inspector`; it still changes the view controller hierarchy. Container-style modifiers used only on some platforms should be added conditionally, rather than always added and then hidden.
- When the call stack consists entirely of system framework methods, also check your own view structure; the trigger may be in there.
- XCUITest waits for the UI to become idle, so issues involving rapid consecutive swipes need to be reproduced with synthesized touch events.
- For UI issues that are difficult to trigger reliably, tests that inspect view structure are more reliable than simulated gestures.
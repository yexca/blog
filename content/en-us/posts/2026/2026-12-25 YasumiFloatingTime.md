---
slug: 297
title: 'Floating Time Design in ToDo Apps'
description: 'Even if both specify 9:00 AM, taking medication and attending a cross-border meeting carry very different meanings after switching time zones. How do ToDo apps handle design across time zones?'
draft: true
author: yexca
date: '2026-12-25T20:18:00+09:00'
categories:
    - Development Practice
tags:
    - ToDo App
    - Time Zone
---

{{< notice >}} This article was translated by gemini-3.6-flash {{< /notice >}}

[yasumi](https://github.com/yexca/yasumi-project-deploy) was a practice project I planned to write after learning Go. However, it was shelved due to preparing for exams. Later, during the early days of getting into vibe coding, I thought of bringing it back up. In terms of feature design, it is almost identical to other ToDo apps, mainly adding an "Idea Pool" feature that TickTick and Todoist didn't have at the time (I originally thought of having a separate deadline feature; having never used Todoist before, I didn't know it already had a deadline type, albeit exclusive to paid members). But considering the maintenance cost of supporting all platforms was too high, it was eventually shelved again.

However, one interesting aspect during the software design process was the handling of time. I hadn't paid attention to this when using TickTick before, but while designing my own app, I suddenly wondered how it should behave if I crossed time zones. I asked GPT-5.5 at the time to search for how existing apps handled it and discovered the concept of **floating time**. This article introduces that design.

## Two 9 o'Clocks

Suppose I am currently in Tokyo and have two tasks in my ToDo list:

- Take medicine every day at 9:00 AM
- Attend a meeting (or class) with colleagues on June 5 at 9:00 AM

Now suppose I fly to New York. For taking medicine, it should remain 9:00 AM New York time, rather than staying tied to Tokyo time and changing to 8:00 PM every evening. The meeting or class, on the other hand, is the opposite: its scheduled time shouldn't change just because I traveled, so the event should still take place at 8:00 PM on June 4, New York time.

Both tasks specify the same "9:00 AM", but conceptually, after changing time zones, one should adjust while the other should remain unchanged.

## The UTC Time Approach

To solve this issue, the common approach is to attach a time zone when saving the timestamp or simply store everything in UTC, converting it to local user time whenever the user's time zone changes. For instance, when I wrote my code manually early on (this app was initially hand-coded as my first project after learning Go, though shelved due to exam prep), I separated them into two time fields:

```go
type Task struct {
    // ...
    DueDate *time.Time
    RemindAt *time.Time
}
```

This works perfectly for meetings or classes, but for daily medication, it would incorrectly shift the task to 8:00 PM every evening.

## How Existing Apps Do It

During vibe coding, I mainly referenced TickTick and Todoist. The documentation for both apps categorizes timed tasks into two types:

- **Fixed Time**: When changing time zones, the displayed time is converted accordingly. Suitable for meetings.
- **Floating Time**: Displays the exact same time regardless of where you travel. Suitable for daily routines like taking medicine or exercising.

The primary difference lies in the default entry point. [Todoist](https://www.todoist.com/help/articles/set-a-fixed-time-or-floating-time-for-a-task-YUYVp27q) defaults to floating time, allowing individual tasks to be set to fixed time when needed. [TickTick](https://help.ticktick.com/articles/7082251620645339136) requires enabling the time zone feature in settings first before the option appears during task creation.

> This section references help pages fetched by Opus5.6 in December 2026, which may differ from what I saw when designing the app back in June. When I asked GPT-5.5 to search at the time, it only gave me the basic concept of floating time without full details—a testament to LLM improvements becoming more comprehensive over time.

## yasumi's Design at the Time

I had GPT-5.5 reference those practices while treating untimed dates as a separate type:

| Type | Example | Storage Format | After Changing Time Zone |
| --- | --- | --- | --- |
| Date only (`date_only`) | Submit report on June 5 | `YYYY-MM-DD` | Still June 5 |
| Floating time (`floating`) | Take medicine at 9:00 | Local date + Local time | Still 9:00 local time |
| Fixed time (`fixed`) | Online meeting | UTC timestamp + Original timezone | Converted to local time |

According to this design, newly created tasks in Yasumi with a specified time defaulted to floating time. Fixed time was reserved for events with a clear external schedule, such as meetings imported from a calendar later on.

However, there was actually a flaw here regarding the "Date only" type. If a report is due before 23:59 on June 5 Tokyo time, moving to New York shouldn't shift the deadline to 23:59 on June 5 New York time—it should naturally correspond to 10:59 AM on June 5, New York time.

## Issues in Time Design

Beyond the issue mentioned above, cross-timezone design in ToDo apps is a topic worthy of deep study. For example, apps like TickTick and Todoist use natural language parsing for keywords like "Meeting today at 4 PM" or "Go to cafe tomorrow at 10 AM". This requires determining the anchor for "today"; only once "today" is established can "tomorrow" be resolved. For example, at the exact same instant:

```markdown
UTC         2026-06-15 23:30
Asia/Tokyo  2026-06-16 08:30
New_York    2026-06-15 19:30
```

Tokyo is already on the morning of June 16, while New York is still on the evening of June 15. Yasumi's design back then introduced an application time zone that defaulted to following the device settings, ensuring these "relative dates" matched actual user experience based on that time zone—after all, nobody lives on Tokyo time while in New York.

## Final Thoughts

Of course, in actual development and design, you will encounter even more time-related issues, such as quick-add parsing ambiguity for `06/07` depending on regional locale habits (`2026-06-07` vs. `2026-07-06`). Yasumi has more issues than just these, and I currently don't have the bandwidth to maintain this unfinished project, so I wouldn't recommend using it.
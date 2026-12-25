---
slug: 296
title: 'Floating Time Design in ToDo Apps'
description: 'Even if both say 9 AM, taking medication and attending an international meeting mean very different things after changing time zones. What designs do ToDo apps have for cross-time-zone scenarios?'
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

[yasumi](https://github.com/yexca/yasumi-project-deploy) is a project I planned to write for practice after learning Go. However, it was put on hold because I had to prepare for exams. Later on, during the early days of getting into vibe coding, I thought of bringing it back up. In terms of feature design, it was almost identical to other ToDo apps, except it added an "Inspiration Pool" feature that TickTick and Todoist lacked at the time (I originally thought I came up with an independent deadline feature, but since I hadn't used Todoist before, I didn't know it actually had a deadline type—though it's premium-only). In the end, considering the high maintenance cost of cross-platform support, it was shelved again.

However, one of the more interesting aspects during the design of this app was the handling of time. I hadn't paid much attention to this when using TickTick before, but while designing it myself, I suddenly wondered: what happens if the user changes time zones? I had GPT-5.5 search for how apps handled it at the time and discovered the concept of "floating time." This article introduces that design.

## Two 9 o'Clocks

Suppose I am currently in Tokyo, and I have two items in my ToDo list:

- Take medicine every day at 9:00 AM
- Attend a meeting with colleagues (or take a class) on June 5 at 9:00 AM

If I fly to New York: for taking medicine, it should still remain at 9:00 AM New York time, rather than staying locked to Tokyo time and shifting to 8:00 PM every evening. Meetings or classes are the opposite; the scheduled event time does not shift just because I traveled, so the meeting will still take place at 8:00 PM on June 4, New York time.

Both tasks share the exact same "9:00 AM," but conceptually, after switching time zones, one should adapt to local time while the other should remain locked to the original absolute time.

## The UTC Time Approach

To address this issue, a common thought is to attach time zone info when saving the timestamp, or simply store it in UTC and convert it to the user's local time whenever their time zone changes. For example, when I originally coded it by hand (in the early stage when I intended it to be my first project after learning Go, before shelving it for exams), I split it into two fields:

```go
type Task struct {
    // ...
    DueDate *time.Time
    RemindAt *time.Time
}
```

This works perfectly for meetings or classes, but the task for taking medication would inadvertently be changed to 8:00 PM every evening.

## How Existing Apps Do It

During my vibe coding phase, I mainly referenced TickTick and Todoist. The documentation for both platforms categorizes timed tasks into two types:

- Fixed Time: When changing time zones, the displayed time converts accordingly. Suitable for meetings.
- Floating Time: Displays the exact same clock time wherever you go. Suitable for daily routines like taking medicine or exercising.

The main difference lies in the entry point. [Todoist](https://www.todoist.com/help/articles/set-a-fixed-time-or-floating-time-for-a-task-YUYVp27q) uses floating time by default, requiring you to manually switch a specific task to fixed time when needed. [TickTick](https://help.ticktick.com/articles/7082251620645339136), on the other hand, requires enabling the time zone feature in settings first before the option appears when setting task times.

> Note: This section references help pages fetched by Opus 5.6 in December 2026. It might differ from what I saw when designing the software in June, as GPT-5.5 only informed me of the concept of floating time back then without full details—a nice testament to LLMs getting better and more comprehensive over time.

## yasumi's Design at the Time

At the time, I had GPT-5.5 reference these practices while treating tasks without specific times as a separate type:

| Type | Example | Storage Method | After Changing Time Zone |
| --- | --- | --- | --- |
| Date only `date_only` | Submit report on June 5 | `YYYY-MM-DD` | Still June 5 |
| Floating time `floating` | Take medicine at 9:00 | Local Date + Local Time | Still local 9:00 |
| Fixed time `fixed` | Online meeting | UTC timestamp + Original Time Zone | Converted to local time |

According to this design, any new task created in Yasumi with a time specified defaults to floating time. Fixed time is reserved for events with explicit external time constraints, such as meetings imported from a calendar later on.

However, there is actually a problem here with the "Date only" type. If a report is due before June 5, 23:59 Tokyo time, traveling to New York shouldn't shift the deadline to June 5, 23:59 New York time; logically, it should become June 5, 10:59 New York time.

## Challenges in Time Design

Beyond the issue mentioned in the previous section, cross-time-zone design in ToDo apps is actually a topic well worth studying. For instance, both TickTick and Todoist feature natural language keyword detection like "meeting at 4 PM today" or "go to the cafe tomorrow at 10 AM." This requires determining the baseline for "today"—only when "today" is established can "tomorrow" be determined. For example, at the exact same moment:

```markdown
UTC         2026-06-15 23:30
Asia/Tokyo  2026-06-16 08:30
New_York    2026-06-15 19:30
```

It is already the morning of June 16 in Tokyo, while New York is still on the evening of June 15. Yasumi's design at the time was to introduce an "app time zone," which defaults to following the device so that these "relative dates" align with real-world user experience based on that time zone—after all, nobody lives in New York on Tokyo time.

## Final Thoughts

Of course, in actual development and design, you will encounter even more time-related issues—such as quick-add ambiguities like `06/07`, which could mean `2026-06-07` or `2026-07-06` depending on regional language conventions. Yasumi's issues go beyond just these, and I currently don't have the capacity to maintain this half-finished project, so I don't recommend using it either.
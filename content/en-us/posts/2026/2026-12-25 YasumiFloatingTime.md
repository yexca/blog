---
slug: 297
title: 'Floating Time Design in ToDo Apps'
description: 'Although both say 9:00 AM, taking medication and an international meeting have completely different meanings after changing time zones. What designs do To-Do apps use for handling cross-time-zone scenarios?'
author: yexca
date: '2026-12-25T20:18:00+09:00'
categories:
    - Development Practices
tags:
    - ToDo App
    - Time Zones
---

{{< notice >}} This article was translated by gemini-3.6-flash {{< /notice >}}

[yasumi](https://github.com/yexca/yasumi-project-deploy) was a project I planned to write to practice after learning Go. However, it was put on hold due to exam preparation. Later, in the early days of getting into vibe coding, I thought of bringing it back up. In terms of feature design, it was almost identical to other To-Do apps, mainly adding an "Inspiration Pool" feature that TickTick and Todoist didn't have at the time (I actually thought of having a separate deadline feature, but since I hadn't used Todoist before, I didn't know it already had a deadline task type, albeit premium-exclusive). But later, considering the high maintenance cost of achieving cross-platform support, I put it on hold again.

However, one interesting aspect during the design of this app was time handling. I hadn't paid attention to it when using TickTick before, but while designing my own app, I suddenly wondered how cross-time-zone scenarios should work. I had the then-GPT-5.5 search for how existing apps handled it back then and discovered the concept of "floating time". This article introduces that design.

## Two 9 O'clocks

Suppose I am currently in Tokyo, and my To-Do list has two tasks:

- Take medicine every day at 9:00 AM
- Meeting with colleagues (or class) on June 5 at 9:00 AM

Then suppose I fly to New York. For taking medicine, it should still stay at 9:00 AM New York time, rather than retaining Tokyo time and shifting to 8:00 PM every night. Meetings or classes are the opposite: the event's scheduled time doesn't change just because I traveled, so the meeting would still take place at 8:00 PM on June 4, New York time.

Both tasks share the same "9:00 AM", but functionally, after switching time zones, one should change local display time while the other should remain unchanged.

## The UTC Time Approach

To address this issue, a common approach is to store the timestamp along with a time zone, or simply use UTC and convert it to local time whenever the user's time zone changes. For example, when I wrote it myself, I split time into two fields (in the early days of this project, I hand-coded it as my first project after learning Go, though it was shelved later due to exam prep):

```go
type Task struct {
    // ...
    DueDate *time.Time
    RemindAt *time.Time
}
```

This works perfectly for meetings or classes, but for taking medicine, the task would incorrectly be shifted to 8:00 PM every night.

## How Other Apps Handle It

During my vibe coding process, I mainly referenced TickTick and Todoist. In both of their documentations, timed tasks are divided into two categories:

- Fixed Time: When changing time zones, the displayed time converts accordingly. Suitable for meetings.
- Floating Time: Displays the same nominal time wherever you go. Suitable for daily routines like taking medicine or exercising.

The main difference lies in entry points. [Todoist](https://www.todoist.com/help/articles/set-a-fixed-time-or-floating-time-for-a-task-YUYVp27q) uses floating time by default, allowing users to switch individual tasks to fixed time when needed. [TickTick](https://help.ticktick.com/articles/7082251620645339136), on the other hand, requires enabling time zone features in settings before the option appears during task creation.

> Note: This part references help pages fetched by Opus 5.6 in December 2026, which may differ from what I saw when designing the software in June. Back then, when I asked GPT-5.5 to search, it only gave me the concept of floating time, which wasn't fully comprehensive. It's also a testament to how LLMs have improved over time.

## yasumi's Design at the Time

At that time, I had GPT-5.5 reference these implementations while treating tasks without specific times as a separate type:

| Type | Example | Storage Format | After Time Zone Change |
| --- | --- | --- | --- |
| Date Only `date_only` | Submit report on June 5 | `YYYY-MM-DD` | Still June 5 |
| Floating Time `floating` | Take medicine at 9:00 | Local Date + Local Time | Still 9:00 local time |
| Fixed Time `fixed` | Online meeting | UTC Timestamp + Original Time Zone | Converted to local time |

According to this design, newly created tasks in Yasumi default to floating time whenever a time is specified. Fixed time is reserved for events tied to an explicit external schedule, such as meetings imported from a calendar later on.

However, there is actually a problem here regarding the "Date Only" type. If a report is due before June 5, 23:59 Tokyo time, traveling to New York wouldn't logically push the report deadline to June 5, 23:59 New York time—it should instead be June 5, 10:59 New York time.

## Challenges in Time Design

Beyond the problem mentioned in the previous section, cross-time-zone design in To-Do apps is actually a topic worth deep consideration. For instance, both TickTick and Todoist feature keyword parsing for phrases like "Meeting today at 4 PM" or "Go to the cafe tomorrow at 10 AM". This requires determining what counts as "today"—only once "today" is established can "tomorrow" be calculated. For example, at the exact same moment:

```markdown
UTC         2026-06-15 23:30
Asia/Tokyo  2026-06-16 08:30
New_York    2026-06-15 19:30
```

Tokyo is already in the morning of June 16, while New York is still in the evening of June 15. Yasumi's design at the time was to introduce an "App Time Zone", defaulting to the device's time zone so that these "relative dates" aligned with the user's actual local experience—after all, no one stays on Tokyo time while living in New York.

## Final Thoughts

Of course, in practical development and design, you will encounter even more time-related challenges. For example, quick-add features face ambiguities with dates like `06/07`, which could mean `2026-06-07` or `2026-07-06` depending on regional locale preferences. Yasumi has more issues than just these, and I currently don't have the energy to maintain this half-finished project, so I don't recommend using it.
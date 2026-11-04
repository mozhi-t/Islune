# 任务清单 · Task List

Official bundled plugin `official.task-list`, namespace `task_list`, route `/task-list`, package `@islune/plugin-task-list`.

The two-pane task list provides date/category navigation, inline editing, four priorities, pinning, tags, a right-hand creation sheet, version-checked completion/deletion undo, and a 30-day trash. New tasks have no date; opening the date picker selects today. Date-only deadlines and notifications use 23:59 in the task timezone.

Schema v2 separates task instances from RRULE series. Rust materializes the next seven days and retains missed unfinished occurrences. Instance edits and deletion do not affect the series. Core owns multi-lead reminders, notification permission checks, and persistent native/in-app delivery. Scheduling continues in the tray and stops after full exit.

`taskList.list/save/complete/trash/restore/undo/updateSeries/stopSeries/deleteCategory` are the host aggregate APIs. Legacy calendar identities, routes and event references are migrated transactionally; the old completion/scheduling methods remain compatibility adapters. Upgrades preserve explicit permission denials, sync envelopes and recovery snapshots.

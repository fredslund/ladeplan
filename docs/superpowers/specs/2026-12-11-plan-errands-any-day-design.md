# Plan extra drives on any day (#56): design

## Why
A commute day with an errand afterwards (78 + 20 km) is entered as a 98 km override today, because the Extra drive form only takes a time **today**. An override is split evenly between the drive to work and the drive home, so by midday the app assumes 49 km driven instead of 39, and the estimate at work comes out too low. It also muddies learning consumption (#14) and the out/back split (#57).

## Goal
Enter an extra drive (km + time) for any day in Next 7 days. Charging is then planned for the commute **plus** the errand, without counting any of the errand before its time.

## Non-goals
- No change to what an override means (the commute itself was different).
- No conversion of existing overrides into extra drives.
- No change to the planner, the battery estimate or History. Checked on 2026-12-11 with a commute plus a 20 km errand at 15:30:
  - The planner keeps the reserve after both the commute and the errand.
  - The estimate counts 39 km at 12:00, 78 km at 15:10 and 98 km at 16:00.

## Approaches
- **Chosen: a form per row in Next 7 days.** "+ Extra drive" in each row opens km + time under that row, and the row lists that day's drives with Remove. Planning stays where the week's km already are.
- **Not chosen: a day picker on the Battery card's Extra drive form.** It would mean one form instead of one per row, but planning ahead would then happen on the card used for today's level, away from the week.

## Design
- **Each Next 7 days row** shows:
  - that day's extra drives (`s.errands` on that date) as "Extra drive HH:MM · N km", each with Remove;
  - a "+ Extra drive" link.
- **The link opens an inline form** under the row: Km, When (time), Save, Cancel. Only one row's form is open at a time.
- **Default time:** 30 minutes after the return time on a commute day (km > 0 that day), else 10:00. *(My call: errands usually come after work.)*
- **Saving** calls the existing `setErrand(s, at, km, now)` with `at` = that day at that time. A time already passed today is accepted as a past drive, as on the Battery card.
- **Remove** calls `setErrand(..., 0, ...)`.
- **Validation:** km ≥ 1 and a time are required ("Enter the km and a time.").
- **The km field keeps meaning the commute.**
- **The Battery card's Extra drive form stays as it is** (today only). Both forms edit `s.errands`, so each refreshes when the other changes it.
- **Compact rows at ~390 px:** the km field stays the row's main control, and the new lines use the small, muted style of the existing "usual N km · Reset" line.

## Left to the builder
- The markup and CSS details within the existing `.trip` style.
- Where the form state lives: a module variable like the Battery card's `XD`.

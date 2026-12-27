# Statistics: what driving costs and what the plan saves (#66): design

## Why
The owner wants to see what driving costs and whether following the plan pays off. The history (#29) has the drives and charging, but no prices.

## Goal
A card at the top of the History view, for this month and the previous one:

    December so far
    1,014 km · 212 kWh from the grid · 318 kr
    1.50 kr/kWh · 31 kr per 100 km
    Saved 74 kr compared with charging on arrival
    Mostly assumed from the plan. 1 session left out (didn't run fully).

(Example numbers.) When the plan did worse: "Cost 12 kr more than charging on arrival".

## Non-goals
Estimate accuracy, charts, totals beyond the 120 days of history, forecast accuracy.

## Approaches
- **Recommended (A): store the cost on each charge entry once.** Figures don't move when tariffs change, and they are in backups and the CSV.
- **(B): work the cost out from prices each time.** Nothing new is stored, but last month's cost changes whenever a tariff setting does, and up to 120 days of prices must be fetched repeatedly.

## Design
- **Prices for old sessions:** elprisenligenu.dk still serves past days (checked back to January 2025). When History opens, the page fetches only the days needed by sessions without a cost: normally none, but the first time possibly the whole history. A failed fetch leaves those sessions without a cost until next time.
- **Stored per charge entry:** `grid` (kWh from the grid, battery kWh ÷ charging efficiency), `cost` and `costHome` (kr incl. VAT). Written by a pure function in `ladeplan.js` for entries that have none. Existing history is costed at today's tariff settings.
- **Cost:** the session's energy spread evenly over its time, each part at its hour's `totalPrice()`.
- **Charging on arrival (`costHome`):** the same energy at the same power, started when the car got home from the last drive before the session. That is the return time for a commute, and an hour after the start for an extra drive (the app already counts that hour as away). A second session after the same drive starts where the first one's comparison ends. With no earlier drive in the history there is no comparison, and the session is left out of the saving.
- **Changed entries:** when `recordHistory()` or `addCharge()` changes a session's times, its stored figures are dropped and worked out again.
- **Months:** a session belongs to the month it starts in, a drive to its date.
- **kr per 100 km:** average kr per battery kWh × the drives' battery kWh ÷ km. It prices the energy driven, not the energy charged, so a battery that starts full and ends empty doesn't distort it.
- **Left out:** sessions since the previous reading when a reading was explained as "Charging didn't run fully", because the real amount is unknown, and sessions without prices. The card counts both.
- **Assumed charging** counts, and the card says so.
- **Empty states:** no charging in a month shows km only; nothing at all hides the card. Hidden with example data.
- **CSV:** gains `grid_kwh`, `cost_kr` and `cost_on_arrival_kr` columns at the end.
- **CLAUDE.md:** a section for the statistics, and the "charging is assumed" simplification mentions them.

## Tests
- Cost across an hour boundary, a partly used hour, negative spot, the 25-hour DST day.
- Comparison after a commute, an extra drive, two sessions after one drive, and with no earlier drive.
- A tariff change leaves stored costs alone; missing prices leave them empty until filled in.
- Changed entries are worked out again; didn't-run sessions are left out.
- Month boundaries and empty months.

## Left to the builder
Function names, how fetched days are cached during the visit, and the card's exact layout at ~390 px.

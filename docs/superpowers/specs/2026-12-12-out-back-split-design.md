# Learn the split between the drive to work and the drive home (#57): design

## Why
The drive to work is cheaper than the drive home: about 30 vs. 42 battery points/100 km in the owner's data. The way to work runs downhill on country roads, home is 80 m higher, and the drive home starts on the highway with a cold car. The app splits a commute day 50/50, so the estimate while at work comes out about 6 points too low.

The learned consumption from #14 also mixes the two legs. The owner reads the car more often at home than at work (10 drives home vs. 5 to work), so the cheaper leg is under-represented and the learned rate comes out about 5% too high (≈ 38.7 against ≈ 36 per 100 km for a day). Each leg converted to a whole-day equivalent with the split gives about 35.7 for both legs and 36.8 for whole days measured directly, which confirms the split.

## Goal
1. Learn f, the share of a commute day's points spent on the way to work.
2. Use it for the `out` leg and the drive home, in place of half. The day's total is unchanged.
3. Convert `out` and `back` stretches to whole-day equivalents in `consEstimate()`, so the learned rate isn't biased by which leg gets read more.

## Non-goals
- No change to how errands, whole days or mixed stretches are learned.
- No temperature or season dependence of f.
- The km of a leg stays half the day's km; only the energy split changes.

## Approaches
- **Chosen (B): learn f, use it for the legs, and also convert legs to day equivalents in the learned rate.** A few more lines in `consEstimate()`, and it removes a bias the data shows.
- **Not chosen (A): learn f and use it only for the leg estimates**, as the issue first said. Smaller, but the learned rate stays about 5% too high.

## Design
- **Which stretches count:** usable stretches (as in #14) with leg `out` or `back`, whose km equals the one-way distance (`|km − kmOneWay| < 0.5`), i.e. plain commute days. Old km overrides are dropped after 14 days, so the km is what tells an override day apart. On an override day, the extra km often sits on one side.
- **The estimate:**
  - r_out and r_back are ratio estimators (Σ w·points / Σ w·km) with the same weights and window as the learned rate.
  - Each starts from 2 stretches of the one-way km at the season prior (in points), so f begins at 0.5 and needs several readings each way to move.
  - f = r_out / (r_out + r_back), clamped to 0.3–0.7.
- **Order inside `consEstimate()`:**
  1. mark charging, under 10 km, implausible, and older, as now;
  2. compute f from the remaining plain `out`/`back` stretches;
  3. convert each `out` stretch's points to a day equivalent (× 0.5/f) and each `back` stretch's (× 0.5/(1−f));
  4. drop outliers on the converted rates;
  5. take the learned rate.
- **In use:** together with the learned consumption (`active`); otherwise f = 0.5 and nothing changes.
- **Where f is used:**
  - `drivesDone()`: `out` energy = f × the day's energy, `back` = (1−f) × the day's energy;
  - `drivesFor()`: the remaining drive home while away = (1−f) × the day's energy.
  - The reading predictions (`logReading()` via the estimate) follow from these.
- **Settings:** the learned-consumption note adds "Drive to work: {f}% of a commute day ({nOut} + {nBack} drives)." when there is at least one of each.
- **CLAUDE.md:** rewrite the known simplification that each leg is half.

## Expected with the owner's data (2026-10-20 to 12-11)
Only 2 plain "to work" readings (11-09, 11-30) and 6 plain "home" readings, so with the prior f comes out around 0.45–0.46 rather than 0.42. It moves towards the data as readings at work accumulate. The learned rate drops by a few percent.

## Left to the builder
How f is returned (a field on `consEstimate()`'s result), and the helper name for "f in use for this day".

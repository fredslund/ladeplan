# Efficiency: how the car drives and charges (#68): design

## Why
General interest. The readings after drives (`socLog`) and the logged wallbox charges (`charges`) already hold it. Success is a card that's interesting to look at and honest about what was measured.

## Goal
An **Efficiency** card in History, under Cost and savings, with (example numbers):

    22.2 kWh from the wall per 100 km
    37 battery points per 100 km · about 270 km on a full battery
    Last 60 days: 12 drives, 5 charges

    To work      31 points per 100 km (6 drives)
    Home         43 points per 100 km (9 drives)
    Below 5°     41 points per 100 km (6 drives)
    5–15°        35 points per 100 km (9 drives)
    Charging     0.60 kWh from the wall per point

and a chart with one dot per measured drive: points per 100 km against temperature.

## Non-goals
No change to the planner, the learned consumption or the capacity estimate. No charging loss on its own (it can't be told apart from battery capacity), no speed or driving style, no month-by-month trend.

## Approaches
- **Chosen: a separate pure function over all stored readings**, sharing the rules for what counts as a measured drive with the learned consumption.
- **Not chosen: reuse `consEstimate()`'s result.** It is made for planning: it mixes in the season value, forgets after 45 days and drops outliers, so it would hide what this card is meant to show.
- **Not chosen: use the drives in the history.** Their consumption is the app's own estimate, not a measurement.

## Design
- **A measured drive:** a stretch between two readings with no charging in between and at least 10 km, as in `stretchWhy()`. The 15–60 points per 100 km check applies to a drive to work or home after conversion to a whole day, so a cold drive home isn't dropped (the planner's own version of this is #61).
- **Rates:** total points ÷ total km, never an average of averages.
- **Top figures:** the last 60 days, from 3 measured drives. From the wall = points per 100 km × `capEstimate()`'s kWh per point; without a usable charge that line is left out. Range = a full battery at that rate, down to 0%.
- **To work and Home:** plain commute days only (the leg's km is the one-way distance), all stored readings, shown from 2 drives each way.
- **Temperature:** below 5°, 5–15°, above 15°, all stored readings, a band shown from 2 drives. Drives to work and home are converted to whole-day equivalents from the two rates above (once there are 3 each way), so reading more often at one end doesn't look like weather.
- **Chart:** the same converted rates, shown from 5 drives with a temperature. Plain SVG like the price chart, with axis labels, light and dark, and a text summary for screen readers.
- **Older temperatures:** on opening History, readings without one get it from Open-Meteo's archive in one request, at the same two West Denmark points as now, for the drive hours in the history. Stored once. A failure is tried again next time. The card says the temperature is for West Denmark, not measured by the car.
- **Longer history:** keep 400 drive readings (was 60) and 200 charges (was 50). The estimates keep their own windows, so they don't change.
- **Too little data:** lines without enough drives are left out. With no measured drives and no usable charges, the card is hidden. Hidden with example data.
- **CLAUDE.md:** a section for the card, and the new limits.

## Tests
- Rates, range and from-the-wall figure, with and without charges.
- Charging in between, under 10 km and implausible drives are left out; a cold drive home of 62 points per 100 km is kept.
- Temperature bands at exactly 5° and 15°; conversion of drives to work and home.
- Thresholds for each line; no data.
- Filling in temperatures uses the drive's own hours and leaves existing ones alone.
- More than 60 readings are kept, and the learned consumption and capacity are the same as before.

## Left to the builder
Function names, chart size and scale, and exact layout at ~390 px.

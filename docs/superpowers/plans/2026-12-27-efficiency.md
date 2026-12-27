# Efficiency Card Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Efficiency card in History showing measured consumption, charging and the effect of temperature.

**Architecture:** `effStats()` in `ladeplan.js` works over all of `socLog` and shares `stretchWhy()` and `stretchPts()` with the learned consumption. `tempHours()` and `fillTemps()` find and store missing temperatures; the page fetches them from Open-Meteo's archive and renders.

**Tech Stack:** Plain ES modules, no build step; `npm test`.

**Spec:** `docs/superpowers/specs/2026-12-27-efficiency-design.md` (issue #68).

## Global Constraints

- Rates are total points ÷ total km × 100. The plausible band is `CONS_LO`–`CONS_HI` (15–60), on the whole-day equivalent.
- Minimums: top figures 3 drives in the last 60 days; to work/home 2 each; conversion 3 plain drives each way; band 2; chart 5.
- Bands: below 5; 5 to 15, both included; above 15.
- `LOG_MAX` 400, `CHARGES_MAX` 200. `consEstimate()` and `capEstimate()` results don't change.
- Nothing is fetched, stored or shown with example data. UI copy is plain, short English that fits ~390 px.

## Review Focus

1. **A junk reading (charged elsewhere, level typed wrong)** doesn't move the to work/home split. Test in Task 1.
2. **Weekly pattern changed since an old drive:** its temperature comes from the hours in the history, not today's pattern. Test in Task 1.
3. **Only one side read (home only):** no conversion, no crash. Test in Task 1.
4. **Freezing temperatures** (negative x) plot inside the chart. Page check in Task 2.
5. **Archive down or offline:** the card still shows, without those dots. Page check in Task 2.

---

### Task 1: The figures and missing temperatures

**Files:** Modify `ladeplan.js` (after `consEstimate()` and `driveTemp()`, limits at the top, `export`); test in `tests/plan.test.js`.

**Interfaces:**
- Produces:
  - `effStats(s, now) -> { rate, wall, range, nDrives, k, nCharges, out, home, bands, dots }`: `rate` points/100 km, `wall` kWh/100 km, `range` km, each `null` without enough data; `k` kWh per point or `null`; `out`/`home` `{ rate, n }` or `null`; `bands` `[{ label, rate, n }]`; `dots` `[{ at, temp, rate }]`, oldest first
  - `tempHours(s) -> Map(reading at -> [UTC hour ms])` for measured drives without a temperature
  - `fillTemps(log, hours, temps) -> log`: `temps` is `Map(UTC hour ms -> °C)`; an entry is filled only when all its hours are there; the same array back if nothing changed

- [ ] **Step 1: Write the failing tests**

```js
/* ---------- efficiency ---------- */
const nowE = new Date("2026-12-27T12:00");
// A reading at the end of a stretch on `date`: the whole day, the drive to work or the drive home
const er = (date, leg, pts, o = {}) => ({ at: ms(`${date}T${leg === "out" ? "09:00" : "18:00"}`), from: ms(`${date}T${leg === "back" ? "10:00" : "06:00"}`),
  date, leg, km: leg === "day" ? 78 : 39, predKwh: 13, chargedKwh: 0, startKwh: 40, actKwh: 10, fromPct: 90, readPct: 90 - pts, temp: null, ...o });
const eS = (socLog, o = {}) => ({ ...clone(DEF), socLog, ...o });
const wb = date => ({ at: ms(`${date}T06:00`), from: 30, to: 80, kwh: 30, estStart: false, preheat: false });   // 0.6 kWh per point
const close = (a, b, d = 0.05) => assert.ok(Math.abs(a - b) < d, `${a} vs ${b}`);

test("efficiency: from the wall per 100 km and range, from the last 60 days", () => {
  const log = [er("2026-10-05", "day", 40), er("2026-12-01", "day", 29), er("2026-12-02", "day", 30), er("2026-12-03", "day", 28)];
  const e = effStats(eS(log, { charges: [wb("2026-12-02")], battery: 77, effPct: 80 }), nowE);
  close(e.rate, 87 / 234 * 100); close(e.k, 0.6, 0.001); close(e.wall, 87 / 234 * 60); close(e.range, 234 / 87 * 100);
  assert.deepStrictEqual([e.nDrives, e.nCharges], [3, 1]);
  const none = effStats(eS(log), nowE);
  assert.deepStrictEqual([none.wall, none.k, none.nCharges], [null, null, 0]); close(none.rate, 87 / 234 * 100);
  const few = effStats(eS(log.slice(0, 3)), nowE);
  assert.deepStrictEqual([few.rate, few.wall, few.range], [null, null, null]);
  const empty = effStats(eS([]), nowE);
  assert.deepStrictEqual([empty.rate, empty.out, empty.home, empty.bands, empty.dots], [null, null, null, [], []]);
});
test("efficiency: to work and home, junk left out, a cold drive home kept", () => {
  const outs = ["01", "02", "03"].map(d => er(`2026-12-${d}`, "out", 12)), homes = ["01", "02", "03"].map(d => er(`2026-12-${d}`, "back", 16));
  const cold = er("2026-12-04", "back", 24.18);   // 62 per 100 km
  const junk = [er("2026-12-07", "back", 38), er("2026-12-08", "out", 2), er("2026-12-09", "back", 16, { chargedKwh: 5 }),
    er("2026-12-10", "back", 16, { cause: "charging" }), er("2026-12-11", "back", 4, { km: 8 }), er("2026-12-14", "day", 48.4)];
  const e = effStats(eS([...outs, ...homes, cold, ...junk]), nowE);
  assert.deepStrictEqual([e.out.n, e.home.n, e.nDrives], [3, 4, 7]);
  close(e.out.rate, 12 / 39 * 100); close(e.home.rate, 72.18 / 156 * 100);
  const only = effStats(eS(homes), nowE);
  assert.strictEqual(only.out, null); close(only.home.rate, 16 / 39 * 100); close(only.rate, 16 / 39 * 100);
});
test("efficiency: temperature bands, on whole-day equivalents", () => {
  const log = [4.9, 5, 15, 15.1, -3, 20].map((temp, i) => er(`2026-12-0${i + 1}`, "day", 30, { temp }));
  assert.deepStrictEqual(effStats(eS(log), nowE).bands.map(b => [b.label, b.n]), [["Below 5°", 2], ["5–15°", 2], ["Above 15°", 2]]);
  assert.deepStrictEqual(effStats(eS(log.slice(0, 3)), nowE).bands.map(b => b.label), ["5–15°"]);
  // Drives to work when mild and home when cold: the difference is the route, not the weather
  const legs = ["01", "02", "03"].flatMap(d => [er(`2026-12-${d}`, "out", 12, { temp: 10 }), er(`2026-12-${d}`, "back", 16, { temp: 2 })]);
  const e = effStats(eS(legs), nowE);
  close(e.bands[0].rate, e.bands[1].rate); assert.strictEqual(e.dots.length, 6);
  for (const d of e.dots) close(d.rate, 28 / 78 * 100);
});
test("efficiency: missing temperatures come from the hours driven in the history", () => {
  const day = er("2026-12-01", "day", 30), home = er("2026-12-02", "back", 16), had = er("2026-12-03", "day", 30, { temp: 7 }), lost = er("2026-12-04", "day", 30);
  const dr = d => ({ k: "drive", at: ms(`${d}T16:30`), dep: ms(`${d}T08:10`), date: d, km: 78, kwh: 13, cons: 17, src: "schedule" });
  const s = eS([day, home, had, lost], { history: [dr("2026-12-01"), dr("2026-12-02"), dr("2026-12-03")], depart: "05:00", home: "22:00" });
  const h = tempHours(s);
  assert.deepStrictEqual([...h], [[day.at, [ms("2026-12-01T08:00"), ms("2026-12-01T16:00")]], [home.at, [ms("2026-12-02T16:00")]]]);
  const log = fillTemps(s.socLog, h, new Map([[ms("2026-12-01T08:00"), 2], [ms("2026-12-01T16:00"), 5.1]]));
  assert.deepStrictEqual(log.map(e => e.temp), [3.6, null, 7, null]);
  assert.strictEqual(fillTemps(s.socLog, h, new Map([[ms("2026-12-01T08:00"), 2]])), s.socLog);
});
test("efficiency: longer history is kept without changing the estimates", () => {
  const log = Array.from({ length: 70 }, (_, i) => er(dateKeyOf(i), "day", 28 + i % 4));
  assert.strictEqual(stored({ socLog: log }).socLog.length, 70);
  assert.deepStrictEqual([consEstimate(eS(log), nowE).rate, consEstimate(eS(log), nowE).n], [consEstimate(eS(log.slice(-60)), nowE).rate, 20]);
  const charges = Array.from({ length: 60 }, (_, i) => wb(dateKeyOf(i)));
  assert.strictEqual(stored({ charges }).charges.length, 60);
  assert.strictEqual(capEstimate(eS([], { charges })).B, capEstimate(eS([], { charges: charges.slice(-50) })).B);
});
function dateKeyOf(i) { const d = new Date("2026-10-10T12:00"); d.setDate(d.getDate() + i); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
```

- [ ] **Step 2: Run `npm test`.** Expected: `effStats` isn't exported.
- [ ] **Step 3: Implement.** `stretchWhy(e, s, toDay = 1)` checks the band on rate × `toDay`. In `effStats()`: (1) take plain legs that pass a loose raw band, `CONS_LO × 2 × SPLIT_MIN` to `CONS_HI × 2 × SPLIT_MAX`; (2) with 3+ each way, a leg's factor is the mean of the two rates ÷ its own rate, clamped to 0.5/`SPLIT_MAX`–0.5/`SPLIT_MIN`, else 1; (3) drop drives that fail `stretchWhy()` with that factor; (4) sum. The top rate, bands and dots use converted points; to work and home use raw points.
- [ ] **Step 4: Run `npm test`.** Expected: `all passed`.
- [ ] **Step 5: Commit** `Driving and charging efficiency figures; keep more readings and charges (#68)`.

---

### Task 2: The card

**Files:** Modify `index.html` (`#effCard` after `#statsCard`, CSS, `renderEff()` from `renderLog()`, `fillWeather()` from `views()` beside `fillCosts()`), `CLAUDE.md`.

**Interfaces:** Consumes `effStats()`, `tempHours()`, `fillTemps()`.

- [ ] **Step 1: Fetch.** `fillWeather()`: one archive request (`https://archive-api.open-meteo.com/v1/archive`, first two `POINTS`, `temperature_2m`, UTC unixtime, `start_date`–`end_date` spanning the needed hours, never past today); the mean of the two points per hour; then `fillTemps()` on the current log, save, render the card only. One at a time; a failure is silent and retried on the next visit; not with `DEMO`.
- [ ] **Step 2: Render.** Copy as in the spec, with `From {n} drives in the last 60 days and {m} charges.` as the note under the top figures, and `Temperature is the weather in West Denmark, not measured by the car.` under the bands. Rows reuse `.lrow`. Hide the card when it has no lines.
- [ ] **Step 3: Chart.** One series in `--known`, dots of 8+ px with a 2 px surface ring, recessive grid, axis titles, y from a round number below the lowest dot, a readout under it (tap, hover, arrow keys) like the price chart, and an `aria-label` that sums it up.
- [ ] **Step 4: Check in the browser:** 390 px, light and dark; negative temperatures; archive blocked; opening History again fetches nothing; example data and no readings show no card; no console errors.
- [ ] **Step 5: CLAUDE.md:** a 5n section, the archive in 3, the new limits in 5k and 6.
- [ ] **Step 6: Run `npm test`** (expected `all passed`) **and commit** `Efficiency card in History; docs (#68)`, with the spec and plan.

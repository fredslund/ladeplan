# Learn Consumption in Battery Points Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Learn the car's consumption as battery points per 100 km from readings after drives, and use it for every trip once there are enough readings, instead of the season kWh/100 km values.

**Architecture:** Readings already go into `s.socLog` (`logReading()`). They also store the start and read levels in points and the temperature during the drive. A new pure `consEstimate(s, day)` in `ladeplan.js` turns usable entries into a recency-weighted ratio estimate blended with the season prior, mirroring `capEstimate()`. When it is active, `consFor(day, s)` returns the learned rate converted at `capacity(s)`, so every existing caller (planner, battery estimate, history) picks it up without other changes. The page adds a Settings note and toggle and a History list, like #51's.

**Tech Stack:** Plain ES modules, no build step; Node test runner script `tests/plan.test.js` (`TZ=Europe/Copenhagen node tests/plan.test.js`).

**Spec:** GitHub issue #14, https://github.com/fredslund/ladeplan/issues/14 (read it first; `gh issue view 14`). Background on the existing pieces: CLAUDE.md sections 5f, 5h, 5k and 6.

## Global Constraints

- All new logic goes in `ladeplan.js` and its `export` list, with no DOM, storage or network; the page only renders and wires it.
- `capEstimate()` is not changed.
- Units: rates are **battery points per 100 km** ("% per 100 km" in UI copy); kWh only via `capacity(s)`.
- Usable stretch: a reading (`actKwh != null`), `cause !== "charging"`, `chargedKwh` a number ≤ 0.05, `km >= 10`, rate 15–60 points/100 km.
- Weight: `0.5 ** (age_days / 14)`, with age measured from the newest usable entry. Window: the last 20 usable entries within 45 days of the newest.
- Outliers: with 5 or more usable entries in the window, drop any whose rate is more than 40% from the median.
- Prior: the season value for `day`, converted at `capacity(s)` (`cons / capacity × 100`), counts as 100 km of driving and is not decayed.
- Active: `s.useEstCons === true` → when n ≥ 1; `null` → when n ≥ 5; `false` → never.
- With nothing usable, or the estimate inactive, every plan is exactly as today.
- UI copy is English, plain and short. Mobile first (~390 px). No new colours; use the existing classes (`note`, `check`, `lrow`, `card`, `sh`).

## Review Focus

1. **Old `socLog` entries** without `fromPct`/`readPct` (everything logged before this change): they must still count, converted at the current capacity, and must not crash `settingsFrom()`. Test in Task 2.
2. **A reading corrected within 10 minutes** (`logReading()`'s nudge path): `readPct` must follow the new value, or the stretch keeps the first, wrong level. Test in Task 1.
3. **No weather** (Open-Meteo failed, example data, or a drive outside the 22 fetched days): `temp` is `null`, and nothing else changes. Test in Task 1.
4. **Capacity estimate changes** (a new wallbox charge logged): the learned trip must cost the same points. Test in Task 3.
5. **Toggle off, or fewer than 5 stretches with `null`**: plans identical to today's. Test in Task 3.

---

### Task 1: Store points and temperature on each reading

**Files:**
- Modify: `ladeplan.js`: `logReading()` (~line 516); new `driveTemp()` next to it; export list (~line 912)
- Modify: `index.html`: weather parse (~line 377–383), `takeReading()` (~line 421), import list (~line 345)
- Test: `tests/plan.test.js` (new section "consumption log in points", plus the import line)

**Interfaces:**
- Produces: `logReading(log, est, actualPct, s, now, temp = null)`. New entries carry `fromPct` (= `est.fromPct`, rounded with `r2`), `readPct` (= `actualPct`, or `null` when the estimate was accepted) and `temp` (number or `null`). The 10-minute correction path also sets `readPct` to the new `actualPct`.
- Produces: `driveTemp(s, from, to, weather) -> number | null`. `weather` is a `Map` of UTC-hour ms → object with `tdk` (°C). Takes the legs from `drivesDone(s, from, to)` and, for each one, the hour the driving happened: departure for `out`, return for `back`, both for `day` (use `commuteOn()` for the leg's date), and the hour of `at` for an `errand` (`back` holds it). Returns the mean `tdk` over those hours, rounded to 0.1, or `null` if none of them is in the map.
- Page: each weather map entry also gets `tdk`, the mean raw `temperature_2m` of `POINTS[0]` and `POINTS[1]` (DK west coast, Thy). Keep the existing `temp/10` feature unchanged.

- [ ] **Step 1: Write failing tests**

```js
test("readings store the levels in points and the temperature", () => {
  // s with readSoc 80 at readAt Mon 06:00, commute 78 km that day; reading 52% Mon 18:00
  const log = logReading([], readingEst(s, now), 52, s, now, 4.3);
  assert.strictEqual(log[0].fromPct, 80);
  assert.strictEqual(log[0].readPct, 52);
  assert.strictEqual(log[0].temp, 4.3);
});
test("a reading corrected within 10 minutes updates readPct", () => {
  const again = logReading(log, readingEst(s, later5min), 50, s, later5min);
  assert.strictEqual(again.length, 1);
  assert.strictEqual(again[0].readPct, 50);
});
test("driveTemp averages the hours driven, null without weather", () => {
  // weather map with tdk 2 at the departure hour and 6 at the return hour of a "day" leg
  assert.strictEqual(driveTemp(s, from, to, weather), 4);
  assert.strictEqual(driveTemp(s, from, to, new Map()), null);
});
```

Build `s`, `now` and the weather map with the existing helpers in the test file (`clone(DEF)`, `atTime`, `commuteOn`); keys are `Math.floor(t / 3600e3) * 3600e3`.

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: the three new tests FAIL (`fromPct` undefined, `driveTemp` not exported); all others pass.

- [ ] **Step 3: Implement `logReading(..., temp)` and `driveTemp()` in `ladeplan.js`, and export `driveTemp`**

- [ ] **Step 4: Wire the page.** Add `tdk` in the weather parse. In `takeReading()`, pass `driveTemp(S, est.from, t, DATA?.weather || new Map())` as the 6th argument, where `est = readingEst(S, now)` (null `est` → `null` temp).

- [ ] **Step 5: Run the tests and see them pass**

Run: `npm test`
Expected: `all passed`

- [ ] **Step 6: Commit**

```bash
git add ladeplan.js index.html tests/plan.test.js
git commit -m "Store reading levels in points and the temperature during the drive (#14)"
```

---

### Task 2: Estimate consumption in points (`consEstimate`)

**Files:**
- Modify: `ladeplan.js`: replace `usableReading()` (~line 531); add `stretchPts()` and `consEstimate()` next to `capEstimate()` (~line 130) with constants `CONS_MIN_KM = 10, CONS_LO = 15, CONS_HI = 60, CONS_N = 20, CONS_DAYS = 45, CONS_HALF = 14, CONS_OUT = 0.40, CONS_PRIOR_KM = 100, CONS_AUTO = 5`; export `consEstimate`, `stretchPts`
- Test: `tests/plan.test.js` (update the existing `usableReading` tests, ~line 1040–1061; new section "consumption estimate")

**Interfaces:**
- Consumes: `socLog` entries from Task 1 (`fromPct`, `readPct`; older entries have neither).
- Produces: `stretchPts(e, s) -> number | null`: points used. `fromPct − readPct` when both are numbers, else `actKwh / capacity(s) × 100` (old entries), `null` without a reading.
- Produces: `usableReading(e, s) -> boolean`, following the Global Constraints definition (replaces the kWh 8–35 band).
- Produces: `consEstimate(s, day) -> { rate, prior, pm, n, active, kwh, rows }`
  - `prior`: the season value for `day` in points/100 km.
  - `rate`: blended points/100 km (equals `prior` when `n` is 0).
  - `pm`: ± in points/100 km (0 when `n` is 0).
  - `n`: stretches used.
  - `active`: per Global Constraints.
  - `kwh`: `rate × capacity(s) / 100`.
  - `rows`: one per `socLog` entry with a reading, `{ at, km, pts, rate, leg, why }`, where `why` is one of `"charging"` (charged in between, or explained as charging), `"under 10 km"`, `"implausible"`, `"older"`, `"outlier"` or `null`.
- Order, as in `capEstimate()`: mark `why` per entry (`charging`, then `under 10 km`, then `implausible`); then among the rest mark `older` (outside the last 20 / 45 days of the newest); then, with 5 or more left, `outlier`. Recency weights count from the newest usable entry, so the function needs no clock; `day` (Date or ms) only picks the season prior.
- Algorithm: rate = (Σ w·pts + prior) / (Σ w·km + 100) × 100. `pm` is computed the same way as `capEstimate()`'s: ±1 point per stretch in rounding (`sqrt(Σ w²)`) combined with the weighted spread between stretches (n ≥ 2), over the same denominator, × 100.

- [ ] **Step 1: Write failing tests**

```js
const cS = (log, o = {}) => ({ ...clone(DEF), battery: 50, socLog: log, ...o });   // no charges → capacity 50
const st = (i, km, from, to, o = {}) => ({ at: T0 + i * DAYMS, from: T0 + i * DAYMS - 10 * 3600e3, date: null, leg: "day",
  km, predKwh: km * 0.2, chargedKwh: 0, chosenKwh: 0, startKwh: from / 2, actKwh: (from - to) / 2, fromPct: from, readPct: to, ...o });

test("consEstimate: ratio of points to km, blended with the season prior", () => {
  // 6 commute days of 78 km at 37 points/100 km (29 points), one day apart; prior 20 kWh/100 km at 50 kWh = 40
  const e = consEstimate(cS([0,1,2,3,4,5].map(i => st(i, 78, 80, 51))), new Date(T0 + 5 * DAYMS));
  assert.strictEqual(e.prior, 40);
  assert.ok(e.rate > 37 && e.rate < 38, e.rate);     // pulled slightly towards 40 by 100 km of prior
  assert.ok(e.active && e.n === 6);
  assert.ok(Math.abs(e.kwh - e.rate / 2) < 1e-9);
});
test("consEstimate: junk, charging and short stretches are left out with a reason", () => {
  const rows = consEstimate(cS([st(0, 39, 30, 30), st(1, 16, 65, 44), st(2, 39, 80, 64, { chargedKwh: 5 }),
    st(3, 39, 70, 55, { cause: "charging" }), st(4, 3, 50, 48)]), new Date(T0)).rows;
  assert.deepStrictEqual(rows.map(r => r.why), ["implausible", "implausible", "charging", "charging", "under 10 km"]);
});
test("consEstimate: outliers beyond 40% of the median and stretches older than 45 days", () => { /* … */ });
test("consEstimate: fewer than 5 stretches stays inactive unless switched on", () => {
  const three = cS([0,1,2].map(i => st(i, 78, 80, 51)));
  assert.ok(!consEstimate(three, new Date(T0)).active);
  assert.ok(consEstimate({ ...three, useEstCons: true }, new Date(T0)).active);
  assert.ok(!consEstimate({ ...cS([0,1,2,3,4,5].map(i => st(i, 78, 80, 51))), useEstCons: false }, new Date(T0)).active);
});
test("consEstimate: an old entry without levels is converted at the current capacity", () => {
  const old = st(0, 78, 80, 51); delete old.fromPct; delete old.readPct;  // actKwh 14.5 at 50 kWh = 29 points
  assert.strictEqual(stretchPts(old, cS([old])), 29);
});
test("consEstimate on the owner's stretches (km, points) lands near 37–39", () => {
  // From the History CSV 2026-10-20..12-11, one stretch per day in order; the junk ones must be left out
  const R = [[16,-1],[39,15.57],[46,17],[39,30],[39,15],[25,9],[3,2],[39,17.55],[44,14],[44,18],[39,15],[39,11],[59,18],
    [16,21],[78,25],[47.5,13],[54,24],[39,16],[78,30],[55,27],[30,28],[50,15],[50,27],[39,12],[39,20],[39,0],[17,9],[101,42],[78,29],[78,26]];
  const e = consEstimate(cS(R.map(([km, p], i) => st(i * 1.75, km, 80, 80 - p)), { battery: 48.2 }), new Date(T0 + 52 * DAYMS));
  assert.ok(e.rate > 36 && e.rate < 40, e.rate);
});
```

Write the outlier/age test so that it asserts `why` is `"outlier"` for a 60-point stretch among five 37-point ones, and `"older"` for one dated 46 days before the newest. Update the existing `usableReading` tests to the new `(e, s)` signature and the points band.

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: the new tests FAIL (`consEstimate` not exported); the updated `usableReading` tests FAIL on the band.

- [ ] **Step 3: Implement `stretchPts`, `usableReading(e, s)` and `consEstimate` in `ladeplan.js`, and export them**

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `all passed`

- [ ] **Step 5: Commit**

```bash
git add ladeplan.js tests/plan.test.js
git commit -m "Estimate consumption in battery points per 100 km from readings (#14)"
```

---

### Task 3: Use the learned rate for trips

**Files:**
- Modify: `ladeplan.js`: `DEF` (add `useEstCons: null` after `useEstCap`, with a comment like it); `settingsFrom()` (`if (typeof s.useEstCons!=="boolean") s.useEstCons=null;`); `consFor()` (~line 119); `driveEntry()` (~line 561) and the errand history entry (~line 625), which store `cons` rounded to 0.1
- Test: `tests/plan.test.js` (new tests in the "consumption estimate" section)

**Interfaces:**
- Consumes: `consEstimate(s, day)` from Task 2.
- Produces: `consFor(day, s)` returns `consEstimate(s, day).kwh` when the estimate is active, else the season value as now. The function name and signature are unchanged, so `kwhFor`, `drivesFor`, `drivesDone`, `levelEst` and history pick it up as they are. If `s.socLog` is empty, skip `consEstimate` (cheap path, like `capacity()`).

- [ ] **Step 1: Write failing tests**

```js
test("an active estimate sets each trip's energy; inactive leaves plans unchanged", () => {
  const log = [0,1,2,3,4,5].map(i => st(i, 78, 80, 51));
  const day = new Date(T0 + 6 * DAYMS);
  const on = cS(log), off = cS(log, { useEstCons: false });
  assert.ok(Math.abs(kwhFor(78, day, on) - 78 * consEstimate(on, day).kwh / 100) < 1e-9);
  assert.strictEqual(kwhFor(78, day, off), 78 * 20 / 100);
  assert.strictEqual(kwhFor(78, day, cS([0,1,2].map(i => st(i, 78, 80, 51)))), 78 * 20 / 100);  // 3 < 5
});
test("a trip costs the same points whatever capacity is assumed", () => {
  const day = new Date(T0 + 6 * DAYMS), log = [0,1,2,3,4,5].map(i => st(i, 78, 80, 51));
  const pts = s => kwhFor(78, day, s) / capacity(s) * 100;
  // keep the prior equal in points (20/50 = 23.2/58 = 40 per 100 km), so only the capacity differs
  const a = pts(cS(log, { battery: 50 })), b = pts(cS(log, { battery: 58, cons: { s: 14, h: 17, w: 23.2 } }));
  assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
});
test("settingsFrom keeps useEstCons true/false and resets anything else to null", () => {
  assert.strictEqual(stored({ useEstCons: true }).useEstCons, true);
  assert.strictEqual(stored({ useEstCons: "x" }).useEstCons, null);
});
```

Also add a planner test through `run()`: with an active estimate of about 37 points/100 km at 50 kWh, the next commute event's `need` is `78 × rate × 50 / 10000` kWh, i.e. lower than the 15.6 kWh at the season's 20 kWh/100 km.

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: the new tests FAIL; all others pass.

- [ ] **Step 3: Implement the `DEF`, `settingsFrom`, `consFor` and history-rounding changes**

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `all passed`. If an older test now fails because its `socLog` makes the estimate active, set `useEstCons: false` in that test's settings rather than changing its expected values.

- [ ] **Step 5: Commit**

```bash
git add ladeplan.js tests/plan.test.js
git commit -m "Use the learned consumption for trips once there are enough readings (#14)"
```

---

### Task 4: Settings and History UI, docs

**Files:**
- Modify: `index.html`: the Consumption block in Settings (~line 293–297), `bindInputs()` (~line 882, next to `capUse`), a new `renderCons()` next to `renderCap()` (~line 889) and its callers (initial render ~line 1069, after `takeReading()`, after the `capUse` change, after a `cons.*` edit ~line 839, after battery/efficiency edits ~line 840), and a "Drives for consumption" card in the History view next to `renderCharges()` (~line 943)
- Modify: `CLAUDE.md`: section 6 (Consumption), the `socLog` text in 5f, the known simplification about winter k, and remove "Learn consumption from `socLog`" from the Ideas list

**Interfaces:**
- Consumes: `consEstimate(S, new Date())`, `capacity(S)`.

**UI copy (exact):**
- Settings note, under the season fields (`id="consEst"`):
  - n = 0: `Readings after drives teach the app your real consumption.`
  - otherwise: `Learned: {rate} ± {pm}% per 100 km (≈ {kwh} kWh/100 km at {cap} kWh), {day}% per commute day, from {n} drive{s}.`, then one of `In use.` / `Not in use.` (switched off) / `Used once 5 drives are learned.`, where `{rate}` and `{pm}` are rounded to whole numbers (pm at least 1), `{kwh}` to 0.1, `{cap}` to whole kWh, and `{day}` = rate × 2 × `kmOneWay` / 100, rounded.
- Toggle (`id="consUseRow"`, hidden when n = 0): `Use the learned consumption instead of the season values`. It sets `S.useEstCons`, saves, re-renders and recomputes, exactly like `capUse`.
- History card: title `Drives for consumption`. Note: `{rate} ± {pm}% per 100 km from {n} drive{s}{, in use}.` One `lrow` per row, newest first: when = day as in `renderCharges()`; what = `{km} km · {pts} points`; small = `{rate}% per 100 km · {leg label}` plus ` · left out: {why}`. Leg labels: day → `round trip`, out → `to work`, back → `home`, errand → `extra drive`, mixed → `several drives`. No Remove button.

- [ ] **Step 1: Add the Settings note and toggle, and `renderCons()`**

- [ ] **Step 2: Add the History card**

- [ ] **Step 3: Update CLAUDE.md** (the sections listed above; describe `consEstimate()`, `useEstCons`, the points unit and `socLog`'s new `fromPct`/`readPct`/`temp`)

- [ ] **Step 4: Check in the browser.** Run `python3 -m http.server` in the repo, open `http://localhost:8000/`.
  - In the console, set `localStorage["ladeplan.v1"]` to the current value with six synthetic `socLog` entries (as in Task 2's `st()`) and reload.
  - Expected: Settings shows "Learned: 37 ± …% per 100 km … In use." and the toggle is ticked. Turning it off changes the plan's numbers back. History lists the six drives.
  - Check at 390 px width and in dark mode.
  - Restore the saved value afterwards.

- [ ] **Step 5: Run the tests**

Run: `npm test`
Expected: `all passed`

- [ ] **Step 6: Commit**

```bash
git add index.html CLAUDE.md
git commit -m "Show the learned consumption in Settings and History (#14)"
```

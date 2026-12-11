# Out/Back Split Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Learn the share f of a commute day's battery points spent on the way to work, use it for the drive to work and the drive home instead of half, and convert to-work and home stretches to whole-day equivalents in the learned consumption.

**Architecture:** `consEstimate()` in `ladeplan.js` gains the split: it computes f from plain-day `out`/`back` stretches, converts those stretches to day equivalents before the outlier filter and the rate, and returns `f`, `nOut` and `nBack`. A helper `outShare(day, s)` gives the f in use (0.5 unless the learned consumption is active). `drivesDone()` and `drivesFor()` use it in place of half for energy. The page shows the share in Settings.

**Tech Stack:** Plain ES modules, no build step; `npm test` (= `TZ=Europe/Copenhagen node tests/plan.test.js`).

**Spec:** `docs/superpowers/specs/2026-12-12-out-back-split-design.md` (issue #57). Context: CLAUDE.md section 6 and 5f.

## Global Constraints

- Plain-day stretch: usable (`why` null after the charging, under-10-km, implausible and older checks), `leg` is `"out"` or `"back"`, and `Math.abs(km − s.kmOneWay) < 0.5`.
- r_out, r_back = (Σ w·pts + prior) / (Σ w·km + 2·kmOneWay) × 100. The prior is 2 stretches of `kmOneWay` km at the season prior rate (`prior × 2·kmOneWay / 100` points); w is the learned rate's weight.
- f = r_out / (r_out + r_back), clamped to [0.3, 0.7]. It is 0.5 exactly when there are no plain out/back stretches.
- Day equivalent: `out` points × 0.5/f, `back` points × 0.5/(1−f). Other legs are unchanged.
- The outlier filter and the rate use the day-equivalent points. Rows keep the raw `rate` and gain `dayRate`.
- f is used only while the learned consumption is active; otherwise 0.5, and every plan and estimate is exactly as today.
- A leg's km stays half the day's km; only its energy changes. The day's total energy is unchanged.
- UI copy: `Drive to work: {round(f×100)}% of a commute day ({nOut} + {nBack} drives).`, appended to the Settings note when nOut ≥ 1 and nBack ≥ 1.

## Review Focus

1. **Toggle off (`useEstCons: false`) with plenty of out/back data:** f stays 0.5 for legs and plans. Test in Task 2.
2. **The one-way km changed in Settings (39 → 40):** older 39 km legs no longer count as plain, so f falls back towards 0.5 and the app doesn't crash. Test in Task 1.
3. **Mixed and errand stretches:** never converted, and they keep counting in the rate as raw points. Test in Task 1.
4. **Extreme data** (to work 16, home 58 per 100 km): f clamps at 0.3, so no leg gets a near-zero or negative share. Test in Task 1.
5. **The day total:** out + back energy equals the whole day's energy for any f. Test in Task 2.

---

### Task 1: Learn f and convert legs in `consEstimate()`

**Files:**
- Modify: `ladeplan.js`: `consEstimate()` (~line 190–215) and its comment block; constants `SPLIT_PRIOR = 2, SPLIT_MIN = 0.3, SPLIT_MAX = 0.7` next to `CONS_*`
- Test: `tests/plan.test.js` (new section "out/back split", after the consumption estimate tests; reuse `cS`, `st`, `T0`, `DAYMS`)

**Interfaces:**
- Produces: `consEstimate(s, day)` additionally returns `f` (number), `nOut` and `nBack` (plain stretches used each way), and each row has `dayRate` (day-equivalent points/100 km, null when `rate` is null). With no stretches at all, it returns `f: 0.5, nOut: 0, nBack: 0`.

- [ ] **Step 1: Write the failing tests**

```js
/* ---------- out/back split ---------- */
const OUT = i => st(i, 39, 80, 80 - 11.7, { leg: "out" });    // 30 points/100 km
const BACK = i => st(i, 39, 80, 80 - 16.4, { leg: "back" });  // 42 points/100 km

test("split: learned from plain to-work and home stretches, starting from half", () => {
  const e = consEstimate(cS([0, 1, 2, 3, 4].map(OUT).concat([5, 6, 7, 8, 9].map(BACK))), new Date(T0 + 9 * DAYMS));
  assert.deepStrictEqual([e.nOut, e.nBack], [5, 5]);
  assert.ok(e.f > 0.42 && e.f < 0.47, e.f);     // pulled from 30/72 = 0.417 towards 0.5 by the prior
  assert.strictEqual(consEstimate(cS([0, 1, 2].map(i => st(i, 78, 80, 51))), new Date(T0)).f, 0.5);
  assert.strictEqual(consEstimate(cS([]), new Date(T0)).f, 0.5);
});

test("split: override days and another one-way distance don't count", () => {
  const log = [st(0, 44, 80, 66, { leg: "out" }), st(1, 50, 80, 60, { leg: "back" }), OUT(2), BACK(3)];
  const e = consEstimate(cS(log), new Date(T0 + 3 * DAYMS));
  assert.deepStrictEqual([e.nOut, e.nBack], [1, 1]);
  const moved = consEstimate(cS(log, { kmOneWay: 40 }), new Date(T0 + 3 * DAYMS));
  assert.deepStrictEqual([moved.nOut, moved.nBack, moved.f], [0, 0, 0.5]);
});

test("split: clamped to 30–70%", () => {
  const lo = i => st(i, 39, 80, 80 - 6.24, { leg: "out" }), hi = i => st(i, 39, 80, 80 - 22.62, { leg: "back" });   // 16 vs 58
  const e = consEstimate(cS([...Array(10)].map((_, i) => lo(i)).concat([...Array(10)].map((_, i) => hi(10 + i)))), new Date(T0 + 19 * DAYMS));
  assert.strictEqual(e.f, 0.3);
});

test("split: to-work and home stretches count as whole-day equivalents in the rate", () => {
  // 2 to work, 6 home (read more often at home): raw ratio 39.0, converted ≈ 37
  const log = [OUT(0), OUT(1), ...[2, 3, 4, 5, 6, 7].map(BACK)];
  const e = consEstimate(cS(log), new Date(T0 + 7 * DAYMS));
  assert.ok(e.rate > 37 && e.rate < 38.6, e.rate);
  const r = e.rows[0];
  assert.ok(Math.abs(r.dayRate - r.rate * 0.5 / e.f) < 1e-9);
  const mixed = consEstimate(cS([...log, st(8, 59, 80, 62, { leg: "mixed" }), st(9, 20, 80, 72, { leg: "errand" })]), new Date(T0 + 9 * DAYMS));
  assert.deepStrictEqual(mixed.rows.slice(8).map(r => r.dayRate === r.rate), [true, true]);
});
```

Also extend the owner-data test in "consumption estimate" (the one with the 30 `[km, points]` pairs) to give each stretch its leg and assert the split. Use this leg list, in order:

`errand, back, back, back, back, errand, errand, back, out, back, back, out, mixed, errand, day, out, mixed, back, day, back, back, out, back, out, back, back, errand, day, day, day`

Then assert `e.f > 0.42 && e.f < 0.48` and `e.rate < 38.2`. The value before this change was 38.65.

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: the new tests FAIL (`nOut` undefined, `f` undefined); the extended owner-data test FAILS on `f`.

- [ ] **Step 3: Implement in `consEstimate()`**

Follow the spec's order:
1. mark the `why` values (as now);
2. compute f from the plain out/back rows among the remaining ones;
3. set each row's `dayPts` and `dayRate`;
4. drop outliers using `dayRate`;
5. compute the rate and ± from `dayPts`.

`f` is computed whether or not the estimate is active; `outShare()` in Task 2 decides whether it is used.

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `all passed`. If an existing consumption test's expected range is now off only because the legs default to `"day"`, it shouldn't be: `st()` defaults to `leg: "day"`, which isn't converted. A failure there is a real regression, so debug it.

- [ ] **Step 5: Commit**

```bash
git add ladeplan.js tests/plan.test.js
git commit -m "Learn the split between the drive to work and home; count legs as day equivalents (#57)"
```

---

### Task 2: Use f for the legs

**Files:**
- Modify: `ladeplan.js`:
  - new `outShare(day, s)` next to `consFor()` (exported);
  - `drivesDone()` (~line 514): energy of `out` = f × day, `back` = (1−f) × day; km unchanged;
  - `drivesFor()` (~line 369): the returning leg's `need` = (1−f) × day energy.
- Test: `tests/plan.test.js` ("out/back split" section)

**Interfaces:**
- Consumes: `consEstimate(s, day).f` and `.active` from Task 1.
- Produces: `outShare(day, s) -> number`. It returns `consEstimate(s, day).f` when the estimate is active, else `0.5`. With an empty `socLog` it returns 0.5 without estimating.

- [ ] **Step 1: Write the failing tests**

```js
test("split in use: the drive to work costs f of the day, the drive home the rest", () => {
  // Owner-like log: 5 × to work, 5 × home, and 6 whole days so the estimate is active
  const log = [...[0, 1, 2, 3, 4].map(OUT), ...[5, 6, 7, 8, 9].map(BACK), ...[10, 11, 12, 13, 14, 15].map(i => st(i, 78, 80, 51))];
  const s = { ...cS(log), soc: 80, socAt: ms("2026-12-14T06:00"), depart: "07:00", home: "15:00" };
  const day = new Date("2026-12-14T00:00"), f = outShare(day, s), whole = kwhFor(78, day, s);
  assert.ok(f > 0.4 && f < 0.48, f);
  const [out] = drivesDone(s, s.socAt, ms("2026-12-14T12:00"));
  assert.deepStrictEqual([out.leg, out.km], ["out", 39]);
  assert.ok(Math.abs(out.kwh - f * whole) < 1e-9);
  const back = drivesDone({ ...s, socAt: ms("2026-12-14T12:00") }, ms("2026-12-14T12:00"), ms("2026-12-14T16:00"))[0];
  assert.ok(Math.abs(back.kwh - (1 - f) * whole) < 1e-9);
  assert.ok(Math.abs(out.kwh + back.kwh - whole) < 1e-9);   // the day's total is unchanged
  const ret = drivesFor(s, new Date("2026-12-14T12:00"), ms("2026-12-16T00:00")).find(e => e.returning);
  assert.ok(Math.abs(ret.need - (1 - f) * whole) < 1e-9);
});

test("split not in use: half each way when the learned consumption is off", () => {
  const log = [...[0, 1, 2, 3, 4].map(OUT), ...[5, 6, 7, 8, 9].map(BACK), ...[10, 11, 12, 13, 14, 15].map(i => st(i, 78, 80, 51))];
  const s = cS(log, { useEstCons: false });
  assert.strictEqual(outShare(new Date("2026-12-14T00:00"), s), 0.5);
  assert.strictEqual(outShare(new Date("2026-12-14T00:00"), cS([])), 0.5);
});
```

Add `outShare` and `drivesFor` to the test import line if they aren't there.

- [ ] **Step 2: Run them and see them fail**

Run: `npm test`
Expected: the load fails on the missing `outShare` export; after a stub, the first test fails on the leg energies.

- [ ] **Step 3: Implement `outShare()` and use it in `drivesDone()` and `drivesFor()`**

- [ ] **Step 4: Run the tests and see them pass**

Run: `npm test`
Expected: `all passed`. Existing tests whose `socLog` makes the estimate active and that assert exact half-leg energies should set `useEstCons: false`. Record that as a ruling, rather than changing their expected values.

- [ ] **Step 5: Commit**

```bash
git add ladeplan.js tests/plan.test.js
git commit -m "Use the learned split for the drive to work and the drive home (#57)"
```

---

### Task 3: Settings line and docs

**Files:**
- Modify: `index.html`: `renderCons()` (~line 905) appends the split sentence (exact copy in Global Constraints)
- Modify: `CLAUDE.md`:
  - section 6: f, plain days, day equivalents, `outShare()`;
  - 5f: `out`/`back` are f and 1−f of the day's energy, half its km;
  - "Known simplifications": replace the half-each-way line with "Without the learned consumption in use, the drive to work and the drive home are each half the day's energy (no route difference)."
- Also commit this plan file.

- [ ] **Step 1: Add the sentence to `renderCons()`**

- [ ] **Step 2: Update CLAUDE.md**

- [ ] **Step 3: Check in the browser.** Run `python3 -m http.server 8765` and seed `localStorage["ladeplan.v1"]` on localhost (its own origin) with an owner-like `socLog`: 5 to-work and 5 home stretches at 39 km plus 6 whole days, each with `fromPct`/`readPct` and `chargedKwh: 0`.
  - Expected: Settings shows `… Drive to work: 4x% of a commute day (5 + 5 drives).`
  - Remove the key afterwards and stop the server.

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: `all passed`

- [ ] **Step 5: Commit**

```bash
git add index.html CLAUDE.md docs/superpowers/plans/2026-12-12-out-back-split.md
git commit -m "Show the learned split in Settings; docs (#57)"
```

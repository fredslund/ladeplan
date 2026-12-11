# Plan Extra Drives on Any Day Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the owner add an extra drive (km + time) to any day in Next 7 days, so a commute plus an errand is planned as both, without counting the errand before its time.

**Architecture:** Planning, estimating and History already handle `s.errands = [{at, km}]` at any time (`setErrand()`, `drivesFor()`, `drivesDone()`, `recordHistory()`). This adds two small pure helpers in `ladeplan.js` and UI in the Next 7 days rows of `index.html`. No planner changes.

**Tech Stack:** Plain ES modules, no build step; `tests/plan.test.js` (`TZ=Europe/Copenhagen node tests/plan.test.js`, or `npm test`).

**Spec:** `docs/superpowers/specs/2026-12-11-plan-errands-any-day-design.md` (issue #56). Context: CLAUDE.md 5i.

## Global Constraints

- New logic goes in `ladeplan.js` and its `export` list; the page only renders and wires it.
- An override keeps meaning "the commute was different". Existing overrides are not converted.
- Default time: 30 minutes after the return time on a commute day (km > 0 that day), else `10:00`.
- Validation copy: `Enter the km and a time.`
- UI copy is English, plain and short. Mobile first (~390 px). Light and dark via existing tokens; new lines use the existing `.trip .usual` look (12.5 px, muted).
- The Battery card's Extra drive form stays today-only, unchanged.

## Review Focus

1. **A time already past on today's row** (e.g. 08:00 entered at 20:00): it is a past drive, written to History, and an estimated level is corrected, exactly as the Battery card does. Test in Task 1.
2. **A drive on day 4–7** (beyond the planning horizon, the end of the day after tomorrow): stored now, left out of the plan, and planned once the day is within the horizon. Test in Task 1.
3. **A drive during the commute's away hours** (12:00 on a work day): accepted; planned as an event with no crash, and the reserve is still kept. Test in Task 1.
4. **The two forms editing the same list**: removing a drive on the Battery card must also drop it from today's Next 7 days row, and the other way round. Manual check in Task 2.
5. **Midnight**: the page left open past midnight shows yesterday as "Today" until something re-renders. This is the same as today's km rows, so leave it; not tested.

---

### Task 1: Helpers and planning tests

**Files:**
- Modify: `ladeplan.js`: add `errandsOn()` and `errandTime()` next to `setErrand()` (~line 627); export both
- Test: `tests/plan.test.js` (new section "extra drives on any day"; add both to the import line)

**Interfaces:**
- Produces: `errandsOn(s, day) -> [{at, km}]`: `s.errands` whose `dateKey` equals `day`'s (Date or ms), sorted by `at`.
- Produces: `errandTime(day, s) -> "HH:MM"`: if `commuteOn(day, s).km > 0`, `hhmm(back + 30 min)`, else `"10:00"`.

- [ ] **Step 1: Write the tests**

```js
/* ---------- extra drives on any day ---------- */
test("errandsOn lists one day's extra drives in order; errandTime defaults after work", () => {
  const s = clone(DEF);   // commute Mon–Thu, home 17:00
  s.errands = [{ at: ms("2026-12-15T18:00"), km: 20 }, { at: ms("2026-12-15T09:00"), km: 5 }, { at: ms("2026-12-16T10:00"), km: 7 }];
  assert.deepStrictEqual(errandsOn(s, new Date("2026-12-15T12:00")).map(e => e.km), [5, 20]);
  assert.deepStrictEqual(errandsOn(s, new Date("2026-12-17T12:00")), []);
  assert.strictEqual(errandTime(new Date("2026-12-15T00:00"), s), "17:30");   // Tue: commute
  assert.strictEqual(errandTime(new Date("2026-12-18T00:00"), s), "10:00");   // Fri: home
});

test("an extra drive tomorrow is planned with the commute and counted only after its time", () => {
  // Mon 20:00, 40%; Tue commute 07:00–15:00, 78 km, plus 20 km at 15:30
  const now = new Date("2026-12-14T20:00"), s = soc("2026-12-14T20:00", s => { s.soc = 40; s.depart = "07:00"; s.home = "15:00"; });
  Object.assign(s, setErrand(s, ms("2026-12-15T15:30"), 20, now));
  const d = demoData(now), P = plan(buildHours(d.prices, d.weather, s, now).hours, s, now);
  const errand = P.events.find(e => e.errand);
  assert.ok(errand && Math.abs(errand.need - 4) < 1e-9);
  assert.ok(errand.lvlAfter >= 58 * 0.1 - 0.05, errand.lvlAfter);   // reserve kept after the errand
  assert.deepStrictEqual(["12:00", "15:10", "16:00"].map(t => levelEst(s, new Date(`2026-12-15T${t}`)).km), [39, 78, 98]);
  const without = setErrand(s, ms("2026-12-15T15:30"), 0, now);
  assert.ok(!plan(buildHours(d.prices, d.weather, { ...s, ...without }, now).hours, { ...s, ...without }, now).events.some(e => e.errand));
});

test("an extra drive beyond the horizon is kept and planned once it comes within it", () => {
  const s = soc("2026-12-14T20:00"), at = ms("2026-12-18T18:00");   // Fri, four days ahead
  Object.assign(s, setErrand(s, at, 30, new Date("2026-12-14T20:00")));
  assert.deepStrictEqual(s.errands.map(e => e.at), [at]);
  const ev = iso => { const n = new Date(iso), d = demoData(n); return plan(buildHours(d.prices, d.weather, s, n).hours, s, n).events.some(e => e.errand); };
  assert.ok(!ev("2026-12-14T20:00"));
  assert.ok(ev("2026-12-17T20:00"));
});

test("an extra drive during work hours and one already past today are accepted", () => {
  const now = new Date("2026-12-15T20:00"), s = soc("2026-12-15T06:00", s => { s.depart = "07:00"; s.home = "15:00"; });
  const past = setErrand(s, ms("2026-12-15T12:00"), 10, now);   // while at work, already past
  assert.ok(past.history.some(e => e.src === "errand" && e.km === 10));
  const fut = setErrand(s, ms("2026-12-16T12:00"), 10, now), s2 = { ...s, ...fut }, d = demoData(now);
  const P = plan(buildHours(d.prices, d.weather, s2, now).hours, s2, now);
  assert.ok(P.events.filter(e => e.check).every(e => e.lvlAfter >= 58 * 0.1 - 0.05));
});
```

- [ ] **Step 2: Run them**

Run: `npm test`
Expected: the load fails with `does not provide an export named 'errandsOn'`. Once the exports exist, the first test is the only one that should fail. The other three pin behaviour that already exists (see the spec's Non-goals), so they may pass straight away. If one of them fails, that is a real bug, so stop and debug it.

- [ ] **Step 3: Implement `errandsOn` and `errandTime` in `ladeplan.js`, and export them**

- [ ] **Step 4: Run the tests**

Run: `npm test`
Expected: `all passed`

- [ ] **Step 5: Commit**

```bash
git add ladeplan.js tests/plan.test.js
git commit -m "Helpers for extra drives on any day, with planning tests (#56)"
```

---

### Task 2: Next 7 days rows, docs

**Files:**
- Modify: `index.html`:
  - `renderTrips()` (~line 754): new lines in each row;
  - CSS next to `.trip .usual` (~line 136);
  - a module variable `TD` next to `XD`;
  - the Battery card's Save and Remove handlers in `renderExtra()` (~lines 574–582), which also call `renderTrips(new Date())`;
  - the import list (~line 345).
- Modify: `CLAUDE.md` 5i (extra drives can be planned on any day from Next 7 days), and 5h if it mentions where errands come from.

**Interfaces:**
- Consumes: `errandsOn(s, day)`, `errandTime(day, s)` from Task 1; the existing `setErrand(s, at, km, now)`, `atTime(day, "HH:MM")`, `applyChange()`, `saveSettings()`, `recompute()`.

**Behaviour and copy (exact):**
- **Each row** (inside `.d`, below the date and any "usual" line):
  - one line per drive: `Extra drive {HH:MM} · {km} km`, plus a `Remove` link button with `aria-label="Remove extra drive {HH:MM} on {key}"`;
  - then a `+ Extra drive` link button.
- **`TD`** = `{ key, km, time }` or `null`: the one open form. `+ Extra drive` opens it with `km: ""` and `time: errandTime(day, S)`, and focuses the km field. Opening it on another row closes the first.
- **The form** (under the row, spanning both grid columns):
  - fields: `Km` (number, min 1, step 1) and `When` (time);
  - buttons: `Save` (`btn`) and `Cancel` (`linkbtn`), plus an error line (`note err`, hidden).
- **Save:** km must round to ≥ 1 and a time must be set, else show `Enter the km and a time.`. Then `applyChange(setErrand(S, atTime(day, TD.time).getTime(), km, new Date()))`, `saveSettings()`, `TD=null`, `renderTrips(now)`, `recompute()`, and `renderExtra()` if the Battery card panel is open. Return focus to that row's `+ Extra drive`.
- **Remove:** the same calls with km 0.
- **Cancel:** `TD=null`, re-render, and return focus to `+ Extra drive`.
- **The km input is unchanged.**

- [ ] **Step 1: Render the drive lines, the link and the form, with handlers**

- [ ] **Step 2: Have the Battery card's Save and Remove also call `renderTrips(new Date())`**

- [ ] **Step 3: Update CLAUDE.md 5i**

- [ ] **Step 4: Check in the browser.** Run `python3 -m http.server` in the repo and open `http://localhost:8000/` at 390 px. The localhost origin has its own `localStorage`, so the live app's data is not touched; clear it afterwards.
  - Tomorrow's row → `+ Extra drive`: the time is prefilled with the return time + 30 min (or 10:00 on a home day). Enter 20 km and Save. The row shows `Extra drive HH:MM · 20 km`, and the plan's trip list includes it.
  - Empty km → Save shows `Enter the km and a time.`
  - Add a drive to today on the Battery card's Extra drive form: today's row shows it. Remove it in the row: the Battery card's list drops it if open.
  - Remove → the line goes and the plan returns to before.
  - Dark mode: emulate `prefers-color-scheme: dark` (DevTools Rendering), or skip and say so.

- [ ] **Step 5: Run the tests**

Run: `npm test`
Expected: `all passed`

- [ ] **Step 6: Commit**

```bash
git add index.html CLAUDE.md docs/superpowers/plans/2026-12-11-plan-errands-any-day.md
git commit -m "Plan extra drives on any day from Next 7 days (#56)"
```

// Logic tests for Ladeplan. Runs without a browser or network.
// Usage: TZ=Europe/Copenhagen node tests/plan.test.js
import fs from "node:fs";
import assert from "node:assert";
import { demoData, buildHours, plan, DEF, clone, parsePrices, decide, settingsFrom, tariff, priceParts, totalPrice, round5, hm5, hhmm, oneWindow, recentDays, cheapLimit, priceRating, kmOn, patternKm, commuteOn, kwhFor, startOfDay, addDays, atTime, notePlanned, levelEst, socEstimate, readingEst, rollLevel, recordHistory, addReading, addLevel, correctDrive, historyCsv, usableReading, readingQuestion, explainReading, addErrand, setErrand, logReading, relogKm, deviates, commitFrom, timerWindow, addCharge, capEstimate, capacity, logCharge, chargeDraft, chargePrompt, readStart, driveTemp, consEstimate, stretchPts, tellErrand, errandsOn, errandTime, outShare, drivesFor, drivesDone, backupFile, readBackup, backupNote, undoValid, costHistory, costDays, monthStats, effStats, tempHours, fillTemps } from "../ladeplan.js";

if (process.env.TZ !== "Europe/Copenhagen") {
  console.error("Run with TZ=Europe/Copenhagen (the app assumes device time = Danish time).");
  process.exit(1);
}

const fixture = name => JSON.parse(fs.readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8"));
const stored = p => settingsFrom(JSON.stringify(p));

function run(iso, edit) {
  const now = new Date(iso);
  const s = clone(DEF);
  edit && edit(s);
  const d = demoData(now);
  const { hours, model } = buildHours(d.prices, d.weather, s, now);
  return { P: plan(hours, s, now), s, hours, model, now };
}

let failed = 0;
function test(name, fn) {
  try { fn(); console.log("ok  ", name); }
  catch (e) { failed++; console.log("FAIL", name, "\n     ", e.message); }
}

test("reserve is respected on every checked commute", () => {
  for (const iso of ["2026-10-18T17:09", "2026-10-19T21:00", "2026-01-12T19:00"]) {
    const { P, s } = run(iso, s => { s.soc = 20; });
    for (const e of P.events.filter(e => e.check)) {
      assert.ok(e.lvlAfter >= s.battery * s.reserve / 100 - 0.05, `${iso}: arrives with ${e.lvlAfter.toFixed(2)} kWh`);
    }
  }
});

test("charge limit is not exceeded for normal commutes", () => {
  const { P, s } = run("2026-10-19T21:00", s => { s.soc = 20; });
  for (const e of P.events) assert.ok(e.lvlBefore <= s.battery * s.maxSoc / 100 + 0.05);
});

test("no charging planned while the car is away", () => {
  const { P } = run("2026-10-19T14:00", s => { s.soc = 30; });
  for (const sl of P.slots) if (sl.charge > 0) assert.ok(sl.home, new Date(sl.t).toString());
});

test("full battery needs no charging", () => {
  const { P } = run("2026-10-20T22:00", s => { s.soc = 90; });
  assert.strictEqual(P.blocks.length, 0);
});

test("impossible trip is flagged as short", () => {
  const { P } = run("2026-10-21T20:00", s => { s.soc = 25; s.overrides = { "2026-10-22": 400 }; });
  assert.ok(P.events.some(e => e.short > 0));
});

test("seasonal consumption follows the trip date", () => {
  const { P } = run("2026-10-31T20:00", s => { s.overrides = { "2026-11-01": 100 }; });
  for (const e of P.events) assert.strictEqual(+(e.need / e.km * 100).toFixed(1), 20);
  const summer = run("2026-07-14T20:00").P;
  for (const e of summer.events) assert.strictEqual(+(e.need / e.km * 100).toFixed(1), 14);
});

test("forecast model fits example data", () => {
  const { model } = run("2026-10-18T17:09");
  assert.ok(model && model.mae < 100, `MAE ${model && model.mae}`);
});

test("DST change (25 Oct 2026) gives unique hourly slots", () => {
  const { hours } = run("2026-10-24T18:00");
  const ts = hours.map(h => h.t);
  assert.strictEqual(new Set(ts).size, ts.length);
});

test("price files parse to hourly DKK/MWh", () => {
  const m = parsePrices([fixture("2026-10-18_DK1.json"), null]);
  assert.strictEqual(m.size, 24);
  const t0 = new Date("2026-10-18T00:00").getTime();
  assert.ok(Math.abs(m.get(t0) - 1053.92) < 0.01, `got ${m.get(t0)}`);
});

test("DST day price file gives 25 unique hours", () => {
  const m = parsePrices([fixture("2025-10-26_DK1.json")]);
  assert.strictEqual(m.size, 25);
});

test("sub-hourly price records are averaged per hour", () => {
  const m = parsePrices([[
    { DKK_per_kWh: 1, time_start: "2026-10-18T10:00:00+02:00" },
    { DKK_per_kWh: 2, time_start: "2026-10-18T10:15:00+02:00" },
  ]]);
  assert.strictEqual(m.size, 1);
  assert.strictEqual([...m.values()][0], 1500);
});

test("forecast block tonight does not say wait", () => {
  const now = new Date("2026-10-19T09:00"), s = clone(DEF);
  const start = new Date("2026-10-20T02:00").getTime();
  const P = { events: [], slots: [], endLvl: 30, B: 58,
    blocks: [{ start, end: start + 2 * 3600e3, kwh: 10, cost: 20, fc: true }] };
  const d = decide(P, now, s);
  assert.strictEqual(d.title, "Probably charge tonight");
  P.blocks[0].fc = false;
  assert.strictEqual(decide(P, now, s).title, "Charge tonight");
});

test("bad stored settings are clamped or reset", () => {
  const s = stored({ battery: 0, effPct: "x", maxSoc: 120, cons: { w: null } });
  assert.strictEqual(s.battery, 10);
  assert.strictEqual(s.effPct, DEF.effPct);
  assert.strictEqual(s.maxSoc, 100);
  assert.strictEqual(s.cons.w, DEF.cons.w);
});

test("grid tariff follows season and hour band", () => {
  const s = clone(DEF);
  const at = iso => tariff(new Date(iso).getTime(), s);
  assert.strictEqual(at("2026-10-01T18:00"), s.t.winter.peak);
  assert.strictEqual(at("2026-03-31T03:00"), s.t.winter.night);
  assert.strictEqual(at("2026-04-01T03:00"), s.t.summer.night);
  assert.strictEqual(at("2026-09-30T22:00"), s.t.summer.day);
  assert.strictEqual(at("2026-07-14T20:59"), s.t.summer.peak);
});

test("price parts add up to the final price shown on the chart", () => {
  const s = clone(DEF);
  for (const [spot, iso] of [[1350, "2026-10-19T02:00"], [1210, "2026-10-19T13:00"], [-200, "2026-07-12T13:00"]]) {
    const t = new Date(iso).getTime(), p = priceParts(spot, t, s);
    assert.ok(Math.abs(p.spot + p.fees - p.total) < 1e-12);
    assert.ok(Math.abs(p.total - totalPrice(spot, t, s)) < 1e-12);
    assert.ok(Math.abs(p.grid - tariff(t, s) * 1.25) < 1e-12);
    assert.ok(Math.abs(p.spot - spot / 1000 * 1.25) < 1e-12);
  }
  // Monday 19 Oct 2026, real spot: 13:00 is cheaper spot but dearer in total than 02:00 (winter day tariff)
  const at = (spot, iso) => priceParts(spot, new Date(iso).getTime(), s);
  assert.ok(at(1210, "2026-10-19T13:00").spot < at(1350, "2026-10-19T02:00").spot);
  assert.ok(at(1210, "2026-10-19T13:00").total > at(1350, "2026-10-19T02:00").total);
  // every planned hour carries its parts
  const { hours } = run("2026-10-19T21:00");
  for (const h of hours) assert.ok(Math.abs(h.parts.total - h.price) < 1e-12);
});

test("old flat tariffs migrate to both seasons", () => {
  const { t } = stored({ t: { night: 0.11, day: 0.22, peak: 0.66, supplier: 0.02 } });
  assert.deepStrictEqual(t.winter, { night: 0.11, day: 0.22, peak: 0.66 });
  assert.deepStrictEqual(t.summer, { night: 0.11, day: 0.22, peak: 0.66 });
  assert.strictEqual(t.supplier, 0.02);
  assert.ok(!("night" in t));
});

test("partial seasonal tariffs fill in defaults", () => {
  const { t } = stored({ t: { winter: { peak: 0.9 } } });
  assert.strictEqual(t.winter.peak, 0.9);
  assert.strictEqual(t.winter.night, DEF.t.winter.night);
  assert.deepStrictEqual(t.summer, DEF.t.summer);
});

test("decision levels: needed vs optional vs forecast vs nothing before you leave", () => {
  const now = new Date("2026-10-19T09:00"), s = clone(DEF), H = 3600e3;
  const dep = new Date("2026-10-20T07:30").getTime();
  const tonight = new Date("2026-10-20T02:00").getTime(), afterDrive = new Date("2026-10-21T02:00").getTime();
  const mk = (start, fc, must) => ({ events: [{ t: dep, check: true, need: 13, lvlAfter: 20, km: 78 }], slots: [], endLvl: 20, B: 58,
    nextDrive: { t: dep, check: true }, mustKwh: must ? 4 : 0, noChargeLvl: must ? 2 : 30,
    blocks: [{ start, end: start + 2 * H, kwh: 6, cost: 12, fc }] });
  const lv = (...a) => { const d = decide(mk(...a), now, s); return [d.cls, d.lvl, d.title]; };
  assert.deepStrictEqual(lv(tonight, false, true), ["must", "Needed for tomorrow", "Charge tonight"]);
  assert.deepStrictEqual(lv(tonight, true, true), ["must", "Needed for tomorrow", "Charge tonight"]);
  assert.deepStrictEqual(lv(tonight, false, false), ["", "Optional · cheapest ahead", "Charge tonight"]);   // no history: no rating
  assert.deepStrictEqual(lv(tonight, true, false), ["fc", "Forecast", "Probably charge tonight"]);
  assert.deepStrictEqual(lv(afterDrive, true, false), ["ok", "Not needed yet", "No need to charge before you leave"]);
});

test("charge title names the actual time, including days ahead before the next drive", () => {
  const H = 3600e3, s = clone(DEF);
  const card = (nowIso, startIso, depIso, must) => {
    const now = new Date(nowIso), start = new Date(startIso).getTime(), dep = new Date(depIso).getTime();
    return decide({ events: [{ t: dep, check: true, need: 13, lvlAfter: 20 }], slots: [], endLvl: 20, B: 58,
      nextDrive: { t: dep, check: true }, mustKwh: must ? 4 : 0, noChargeLvl: 2,
      blocks: [{ start, end: start + 2 * H, kwh: 6, cost: 12, fc: false }] }, now, s);
  };
  // Thursday evening, Friday is WFH: midday tomorrow
  assert.strictEqual(card("2026-10-22T20:00", "2026-10-23T11:00", "2026-10-26T07:30", true).title, "Charge tomorrow 11:00");
  // Friday morning, next drive Monday: a cheap Sunday midday is still before you leave
  const sun = card("2026-10-23T08:00", "2026-10-25T12:00", "2026-10-26T07:30", true);
  assert.deepStrictEqual([sun.cls, sun.lvl, sun.title], ["must", "Needed for Mon", "Charge Sun 12:00"]);
  assert.strictEqual(card("2026-10-19T09:00", "2026-10-19T09:30", "2026-10-20T07:30", false).title, "Charge now");
  assert.strictEqual(card("2026-10-19T09:00", "2026-10-19T13:00", "2026-10-20T07:30", false).title, "Charge today 13:00");
  assert.strictEqual(card("2026-10-19T09:00", "2026-10-19T22:00", "2026-10-20T07:30", false).title, "Charge tonight");
});

test("planner uses midday on a WFH day and nights on a commute day", () => {
  const plan1 = (iso, edit) => {
    const now = new Date(iso), s = clone(DEF); s.soc = 15; edit(s);
    const d = demoData(now);
    // make 10:00–15:00 clearly the cheapest part of every day
    for (const [t, v] of d.prices) { const h = new Date(t).getHours(); if (h >= 10 && h < 15) d.prices.set(t, v - 600); }
    for (const [t, w] of d.weather) { const h = new Date(t).getHours(); if (h >= 10 && h < 15) w.solar = 1; }
    const { hours } = buildHours(d.prices, d.weather, s, now);
    return { P: plan(hours, s, now), now, s };
  };
  // Thursday evening; Friday is WFH by default, trip on Saturday
  const wfh = plan1("2026-10-22T20:00", s => { s.overrides = { "2026-10-24": 150 }; });
  assert.ok(wfh.P.blocks.length > 0);
  for (const b of wfh.P.blocks) {
    const d = new Date(b.start);
    assert.ok(d.getDay() === 5 && d.getHours() >= 10 && d.getHours() < 15, `WFH charge at ${d}`);
  }
  assert.strictEqual(decide(wfh.P, wfh.now, wfh.s).title, `Charge tomorrow ${hm5(wfh.P.blocks[0].start)}`);
  // Monday evening, Tuesday commute: car is away at midday, so it charges overnight
  const commute = plan1("2026-10-19T20:00", () => {});
  for (const b of commute.P.blocks) assert.ok(new Date(b.start).getHours() < 7, `commute-day charge at ${new Date(b.start)}`);
  assert.strictEqual(decide(commute.P, commute.now, commute.s).title, "Charge tonight");
});

test("charging windows are unbroken and match the planned energy", () => {
  const H = 3600e3;
  for (const [iso, soc] of [["2026-10-19T21:00", 20], ["2026-10-19T21:00", 45], ["2026-10-19T21:20", 10], ["2026-10-22T20:00", 15], ["2026-10-24T18:00", 5]]) {
    const { P, s, now } = run(iso, s => { s.soc = soc; });
    const kw = s.chargerKw * s.effPct / 100;   // battery kWh per hour
    let prevEnd = -Infinity;
    for (const b of P.blocks) {
      assert.ok(b.start >= now.getTime() - 1 && b.start >= prevEnd, `${iso}: windows ordered and not before now`);
      // window length × charger power = battery energy in the window, so charging never pauses inside it
      const energy = b.kwh * s.effPct / 100;
      assert.ok(Math.abs((b.end - b.start) / H * kw - energy) < 0.02, `${iso} ${soc}%: ${hhmm(b.start)}–${hhmm(b.end)} ${energy.toFixed(2)} kWh`);
      // and the slots inside it hold exactly that energy
      const inside = P.slots.filter(sl => sl.t + H > b.start && sl.t < b.end).reduce((a, sl) => a + sl.charge, 0);
      assert.ok(Math.abs(inside - energy) < 0.02, `${iso}: slots inside window`);
      prevEnd = b.end;
    }
  }
});

test("car setup: limit is the level after the session rounded up to 10% (min 50%), timers in 5-minute steps", () => {
  const { P, s, now } = run("2026-10-19T21:00", s => { s.soc = 20; });
  const d = decide(P, now, s);
  const next = P.events.find(e => e.check);
  // nothing charges between the session and departure here, so the limit is the level at departure, rounded up
  // to the car's 10% steps
  const planned = next.lvlBefore / P.B * 100;
  assert.strictEqual(d.setup.limit, Math.max(50, Math.ceil(planned / 10) * 10));
  assert.ok(d.setup.limit >= planned && d.setup.limit % 10 === 0);
  for (const t of d.setup.timers) {
    const m = t.match(/^(now|(\d\d):(\d\d))–(\d\d):(\d\d)$/);
    assert.ok(m, t);
    if (m[3]) assert.strictEqual(+m[3] % 5, 0, t);
    assert.strictEqual(+m[5] % 5, 0, t);
  }
  assert.ok(d.setup.timers.length === 1 || /timer windows/.test(d.setup.hint), d.setup.hint);
});

test("setup hint: run to the end of the hour only when the 10% limit matches the plan", () => {
  const H = 3600e3, s = clone(DEF), now = new Date("2026-10-19T21:00");
  const dep = new Date("2026-10-20T07:30").getTime(), start = new Date("2026-10-20T02:00").getTime();
  const card = (end, pctEnd) => decide({ events: [{ t: dep, check: true, need: 13, lvlAfter: 20 }], slots: [], endLvl: 20, B: 58,
    nextDrive: { t: dep, check: true }, mustKwh: 0, noChargeLvl: 30,
    blocks: [{ start, end, kwh: 10, cost: 20, fc: false, lvlEnd: pctEnd / 100 * 58, hours: Math.ceil((end - start) / H) }] }, now, s).setup;
  const midHour = start + 2 * H + 23 * 60e3;
  // plan ends at 59.6%: the 60% limit stops it at the planned level, so the timer may run to 05:00
  const exact = card(midHour, 59.6);
  assert.deepStrictEqual([exact.limit, exact.timers[0]], [60, "02:00–04:25"]);
  assert.ok(exact.hint.includes("until 05:00"), exact.hint);
  // plan ends at 62.3%: the limit rounds up to 70%, so the timer sets the amount
  const loose = card(midHour, 62.3);
  assert.strictEqual(loose.limit, 70);
  assert.ok(loose.hint.includes("timer sets the amount (to about 62%)") && !loose.hint.includes("until"), loose.hint);
  // below the car's 50% minimum
  assert.strictEqual(card(midHour, 34).limit, 50);
  // ends on the hour: no extension tip
  assert.ok(!card(start + 2 * H, 59.6).hint.includes("until"));
});

test("windows merge when it costs under the one-window setting, else the card offers one window and its extra cost", () => {
  const H = 3600e3, now = new Date("2026-10-19T21:00"), s = clone(DEF); s.soc = 10;
  const mk = spike => {
    const d = demoData(now);
    // flat night prices, with a spike at 02:00–03:00 between two cheap stretches
    for (let h = 0; h < 7; h++) { const t = new Date(`2026-10-20T0${h}:00`).getTime(); d.prices.set(t, h === 2 ? 300 + spike : 300); }
    for (const [t] of d.prices) { const h = new Date(t).getHours(); if (t > now.getTime() && (h >= 21 || h === 22 || h === 23)) d.prices.set(t, 2000); }
    const { hours } = buildHours(d.prices, d.weather, s, now);
    const P = plan(hours, s, now);
    return { P, d: decide(P, now, s) };
  };
  // a small spike isn't worth a second timer: one window
  assert.strictEqual(mk(30).d.setup.timers.length, 1, mk(30).d.setup.timers.join(", "));
  // ...unless the setting says never pay extra for one window
  s.oneWindowKr = 0; assert.strictEqual(mk(30).d.setup.timers.length, 2); s.oneWindowKr = DEF.oneWindowKr;
  // a big spike is: two windows, plus the single-window option with its extra cost
  const big = mk(3000);
  assert.ok(big.d.setup.timers.length === 2, big.d.setup.timers.join(", "));
  assert.match(big.d.setup.hint, /If only one window is possible, use (now|\d\d:\d\d)–\d\d:\d\d \(≈ \d+,\d\d kr more\)/);
  const sess = big.P.blocks.slice(0, 2), one = oneWindow(big.P, sess, s, now);
  const kw = s.chargerKw * s.effPct / 100, E = sess.reduce((a, b) => a + b.kwh * s.effPct / 100, 0);
  assert.ok(Math.abs((one.end - one.start) / H * kw - E) < 0.02, "one window holds the same energy");
  assert.ok(one.extra >= DEF.oneWindowKr, `extra ${one.extra}`);
  // with a high enough setting even the big spike is merged into one window
  s.oneWindowKr = 50; assert.strictEqual(mk(3000).d.setup.timers.length, 1); s.oneWindowKr = DEF.oneWindowKr;
});

test("5-minute rounding never shortens a window", () => {
  const t = new Date("2026-10-20T02:23:10").getTime();
  assert.strictEqual(hhmm(round5(t, false)), "02:20");
  assert.strictEqual(hhmm(round5(t, true)), "02:25");
  const exact = new Date("2026-10-20T02:25:00").getTime();
  assert.strictEqual(hhmm(round5(exact + 0.4, true)), "02:25");   // float noise doesn't add 5 minutes
  assert.strictEqual(hhmm(round5(exact, false)), "02:25");
});

test("planner reports what must be charged before the next drive", () => {
  const low = run("2026-10-19T21:00", s => { s.soc = 20; });
  // 20% of 58 = 11.6 kWh; 78 km at 17 kWh/100 km (October = shoulder) = 13.26 kWh; reserve 5.8 -> must 7.46 kWh
  assert.ok(Math.abs(low.P.mustKwh - 7.46) < 0.01, `mustKwh ${low.P.mustKwh}`);
  const d = decide(low.P, low.now, low.s);
  assert.strictEqual(d.cls, "must");
  const tonightKwh = low.P.blocks.filter(b => b.start < new Date("2026-10-20T07:30").getTime()).reduce((a, b) => a + b.kwh, 0);
  assert.ok(d.big.includes(`${tonightKwh.toFixed(1)} kWh`), `card shows all of tonight: ${d.big}`);
  const high = run("2026-10-19T21:00", s => { s.soc = 70; });
  assert.strictEqual(high.P.mustKwh, 0);
  assert.notStrictEqual(decide(high.P, high.now, high.s).cls, "must");
});

test("untouched old default tariffs move to N1 rates, edited ones stay", () => {
  const load = t => stored({ t }).t;
  // flat pre-seasonal default, copied to both seasons, then replaced
  let t = load({ night: 0.15, day: 0.30, peak: 0.70 });
  assert.deepStrictEqual(t.winter, DEF.t.winter);
  assert.deepStrictEqual(t.summer, DEF.t.summer);
  // seasonal old defaults
  t = load({ winter: { night: 0.15, day: 0.30, peak: 0.70 }, summer: { night: 0.10, day: 0.15, peak: 0.35 } });
  assert.deepStrictEqual(t.winter, DEF.t.winter);
  assert.deepStrictEqual(t.summer, DEF.t.summer);
  // one field edited: keep that season as is
  t = load({ winter: { night: 0.15, day: 0.30, peak: 0.71 }, summer: { night: 0.10, day: 0.15, peak: 0.35 } });
  assert.deepStrictEqual(t.winter, { night: 0.15, day: 0.30, peak: 0.71 });
  assert.deepStrictEqual(t.summer, DEF.t.summer);
});

test("N1 defaults give the published price incl. VAT", () => {
  const s = clone(DEF);
  const gridInclVat = iso => Math.round(tariff(new Date(iso).getTime(), s) * 1.25 * 10000) / 100;   // øre
  assert.strictEqual(gridInclVat("2026-01-15T18:00"), 98.84);
  assert.strictEqual(gridInclVat("2026-01-15T10:00"), 32.95);
  assert.strictEqual(gridInclVat("2026-07-15T18:00"), 42.83);
  assert.strictEqual(gridInclVat("2026-07-15T10:00"), 16.47);
  assert.strictEqual(gridInclVat("2026-07-15T03:00"), 10.98);
});

// Past days i=1..7 before `now`: spot 1000+100*i, 0 while the car is away on driving days (must be ignored),
// and a 600 DKK/MWh dip at 11–13 on days the car is home all day.
function dayHistory(now, s) {
  const prices = new Map(), H = 3600e3, today = startOfDay(now);
  for (let i = 1; i <= 7; i++) {
    const day = addDays(today, -i), km = kmOn(day, s), base = 1000 + 100 * i;
    const dep = atTime(day, s.depart).getTime(), back = atTime(day, s.home).getTime();
    for (let t = day.getTime(); t < addDays(day, 1).getTime(); t += H) {
      const h = new Date(t).getHours();
      prices.set(t, km > 0 && t < back && t + H > dep ? 0 : km === 0 && (h === 11 || h === 12) ? base - 600 : base);
    }
  }
  return prices;
}

test("commute helpers: pattern km, overrides, times and energy", () => {
  const s = clone(DEF), mon = new Date("2026-10-19T12:00"), sat = new Date("2026-10-24T12:00");
  assert.strictEqual(patternKm(mon, s), 78);
  assert.strictEqual(patternKm(sat, s), 0);
  s.overrides["2026-10-19"] = 100;
  assert.deepStrictEqual(commuteOn(mon, s), { key: "2026-10-19", km: 100,
    dep: new Date("2026-10-19T07:30").getTime(), back: new Date("2026-10-19T17:00").getTime() });
  assert.strictEqual(patternKm(mon, s), 78);    // the pattern ignores overrides
  assert.strictEqual(kwhFor(100, mon, s), 17);  // October is shoulder season: 17 kWh/100 km
});

test("recent days use home hours only, including midday on WFH days and weekends", () => {
  const now = new Date("2026-10-19T21:00"), s = clone(DEF);   // Mon; Fri 16, Sat 17, Sun 18 are home days
  const at = (spot, iso) => totalPrice(spot, new Date(iso).getTime(), s);
  const expected = [1, 2, 3, 4, 5, 6, 7].map(i => {
    const day = addDays(startOfDay(now), -i);
    return kmOn(day, s) > 0 ? at(1000 + 100 * i, "2026-10-15T03:00") : at(1000 + 100 * i - 600, "2026-10-15T12:00");
  }).sort((a, b) => a - b);
  const days = recentDays(dayHistory(now, s), s, now, 2);
  assert.strictEqual(days.length, 7);
  days.forEach((v, j) => assert.ok(Math.abs(v - expected[j]) < 1e-9, `day ${j}: ${v} vs ${expected[j]}`));
});

test("price rating thresholds", () => {
  const n = [1, 2, 3, 4, 5, 6, 7];
  assert.strictEqual(priceRating(0.5, n).level, "cheap");
  assert.strictEqual(priceRating(2.5, n).level, "cheap");     // beats 5/7
  assert.strictEqual(priceRating(3.5, n).level, "typical");   // beats 4/7
  assert.strictEqual(priceRating(5.5, n).level, "pricey");    // beats 2/7
  assert.strictEqual(priceRating(1, [1, 2]), null);           // too little history
});

test("cheap limit: the price that would rate cheap against recent days", () => {
  const now = new Date("2026-10-19T21:00"), s = clone(DEF);
  const prices = dayHistory(now, s);
  const k = Math.ceil(58 * 0.7 / 9.9), days = recentDays(prices, s, now, k);
  assert.strictEqual(cheapLimit(prices, s, now), days[2]);   // beats 5 of 7
  assert.strictEqual(priceRating(days[2] - 1e-6, days).level, "cheap");
  assert.strictEqual(cheapLimit(new Map(), s, now), null);
});

test("top-up fills known cheap hours to the charge limit, never forecast hours", () => {
  const { P: base, s, hours, now } = run("2026-10-19T21:00", s => { s.soc = 20; });
  const known = hours.filter(h => !h.fc && h.t >= now.getTime() - 3600e3);
  const below = Math.max(...known.map(h => h.price)) + 0.01;   // every known hour counts as cheap
  const P = plan(hours, s, now, below);
  const kwh = p => p.slots.reduce((a, sl) => a + sl.charge, 0);
  assert.ok(kwh(P) > kwh(base) + 1, `${kwh(P)} vs ${kwh(base)}`);
  assert.ok(Math.max(...P.slots.map(sl => sl.lvl)) <= 58 * s.maxSoc / 100 + 0.05);
  assert.ok(P.slots.every(sl => !sl.fill || !sl.fc));
  assert.deepStrictEqual(plan(hours, s, now, 0).blocks, base.blocks);   // nothing that cheap: unchanged
});

test("decision card says how much is a top-up", () => {
  const { s, hours, now } = run("2026-10-19T21:00", s => { s.soc = 20; });
  const below = Math.max(...hours.filter(h => !h.fc).map(h => h.price)) + 0.01;
  const card = decide(plan(hours, s, now, below), now, s, null);
  assert.ok(/(the rest|kWh of it) tops up to 80% while the price is low/.test(card.sub), card.sub);
  const opt = decide(plan(hours, { ...s, soc: 70 }, now, below), now, { ...s, soc: 70 }, null);
  assert.ok(opt.sub.includes("but the price is low, so it tops up"), opt.sub);
});

test("fillCheap setting defaults on and must be a boolean", () => {
  assert.strictEqual(stored({}).fillCheap, true);
  assert.strictEqual(stored({ fillCheap: false }).fillCheap, false);
  assert.strictEqual(stored({ fillCheap: "no" }).fillCheap, true);
});

test("decision card rates the window against recent days", () => {
  const now = new Date("2026-10-19T21:00"), s = clone(DEF), H = 3600e3;
  const prices = dayHistory(now, s);
  const start = new Date("2026-10-20T02:00").getTime();
  const card = spot => {
    const price = totalPrice(spot, start, s);
    const P = { events: [], slots: [], endLvl: 30, B: 58, mustKwh: 0, nextDrive: { t: new Date("2026-10-20T07:30").getTime(), check: true },
      blocks: [{ start, end: start + 2 * H, kwh: 10, cost: 10 * price, fc: false }] };
    return decide(P, now, s, prices);
  };
  const cheap = card(300), pricey = card(1750);
  assert.strictEqual(cheap.rate.level, "cheap");
  assert.strictEqual(cheap.lvl, "Optional · good price");
  assert.ok(cheap.rate.text.includes("beats 7 of the last 7 days") && cheap.rate.text.includes("cheapest 2 home hours"), cheap.rate.text);
  assert.strictEqual(pricey.rate.level, "pricey");
  assert.strictEqual(pricey.lvl, "Optional · cheapest ahead");
});

/* ---------- battery level after a drive ---------- */
// Mon 19 Oct 2026 is a commute day: 07:30–17:00, 78 km, shoulder season 17 kWh/100 km = 13.26 kWh.
const ms = iso => new Date(iso).getTime();
function soc(at, edit) { const s = clone(DEF); s.soc = 80; s.socAt = ms(at); edit && edit(s); return s; }

test("estimate subtracts a completed commute", () => {
  const e = socEstimate(soc("2026-10-19T06:00"), new Date("2026-10-19T18:00"));
  assert.strictEqual(e.trips.length, 1);
  assert.strictEqual(e.km, 78);
  assert.ok(Math.abs(e.usedKwh - 13.26) < 1e-9, e.usedKwh);
  assert.strictEqual(e.pct, Math.round((0.8 * 58 - 13.26) / 58 * 100));   // 57
});

test("no estimate before the car leaves or without socAt", () => {
  assert.strictEqual(socEstimate(soc("2026-10-19T06:00"), new Date("2026-10-19T07:00")), null);
  assert.strictEqual(socEstimate(soc("2026-10-19T12:00"), new Date("2026-10-19T16:00")), null);
  assert.strictEqual(socEstimate(soc("2026-10-19T18:00"), new Date("2026-10-19T21:00")), null);
  assert.strictEqual(socEstimate(soc("2026-10-19T06:00", s => { s.socAt = null; }), new Date("2026-10-19T18:00")), null);
});

test("level set while away counts half the trip", () => {
  const e = socEstimate(soc("2026-10-19T12:00"), new Date("2026-10-19T18:00"));
  assert.strictEqual(e.km, 39);
  assert.strictEqual(e.trips[0].leg, "back");
});

test("while away, the drive to work counts as done", () => {
  const e = socEstimate(soc("2026-10-19T06:00"), new Date("2026-10-19T12:00"));
  assert.deepStrictEqual(e.trips.map(t => [t.leg, t.km]), [["out", 39]]);
  assert.strictEqual(e.pct, Math.round((0.8 * 58 - 6.63) / 58 * 100));
});

test("plan starts from the estimate: the drive to work is subtracted", () => {
  const now = new Date("2026-10-19T12:00"), d = demoData(now);
  const s = soc("2026-10-18T21:00", s => { s.soc = 30; });
  const { hours } = buildHours(d.prices, d.weather, s, now);
  const P = plan(hours, s, now), back = P.events.find(e => e.returning);
  assert.ok(Math.abs(P.soc0 - (0.3 * 58 - 6.63)) < 1e-9, P.soc0);
  assert.ok(Math.abs(back.lvlBefore - P.soc0) < 1e-9);
  assert.strictEqual(back.need, 6.63);   // only the drive home is still ahead
  // level set at work: nothing driven since, so plan from it
  const s2 = soc("2026-10-19T11:00", s => { s.soc = 30; });
  assert.strictEqual(plan(hours, s2, now).soc0, 0.3 * 58);
  // set at home after the drive: the whole day is subtracted until the level is updated
  const eve = new Date("2026-10-19T19:00"), d2 = demoData(eve), h2 = buildHours(d2.prices, d2.weather, s, eve).hours;
  assert.ok(Math.abs(plan(h2, s, eve).soc0 - (0.3 * 58 - 13.26)) < 1e-9);
});

test("plan counts planned charging since the level was set, before any drive", () => {
  const eve = new Date("2026-10-19T21:00"), d = demoData(eve), s = soc("2026-10-19T21:00", s => { s.soc = 20; });
  const P1 = plan(buildHours(d.prices, d.weather, s, eve).hours, s, eve);
  s.planned = notePlanned([], P1, eve, s);
  const night = P1.blocks.filter(b => b.start < P1.nextDrive.t), kw = 11 * 0.9;
  const stored = s.planned.reduce((a, w) => a + (w[1] - w[0]) / 3600e3 * kw, 0);
  assert.ok(night.length && stored > 5, stored);
  // 06:00, before leaving: the night's charging is in the level, so nothing more is needed
  const morn = new Date("2026-10-20T06:00"), d2 = demoData(morn), h2 = buildHours(d2.prices, d2.weather, s, morn).hours;
  const P2 = plan(h2, s, morn);
  assert.ok(Math.abs(P2.soc0 - (0.2 * 58 + stored)) < 1e-6, P2.soc0);
  assert.strictEqual(socEstimate(s, morn), null);   // no drive yet: no reading to offer
  assert.strictEqual(levelEst(s, morn).trips.length, 0);
  assert.strictEqual(P2.mustKwh, 0);
  assert.ok(!P2.blocks.some(b => b.start < P2.nextDrive.t));
  // halfway through the window: the part so far is in the level, the rest is still planned, no double count
  const mid = new Date((night[0].start + night[0].end) / 2), d3 = demoData(mid);
  const P3 = plan(buildHours(d3.prices, d3.weather, s, mid).hours, s, mid);
  assert.ok(Math.abs(P3.soc0 - (0.2 * 58 + (mid - night[0].start) / 3600e3 * kw)) < 1e-6, P3.soc0);
  const same = soc(mid.toISOString(), x => { x.soc = P3.soc0 / 58 * 100; });   // as if that level were set now
  const r = P => P.blocks.map(b => [b.start, b.end, b.kwh.toFixed(6)]);
  assert.deepStrictEqual(r(P3), r(plan(buildHours(d3.prices, d3.weather, same, mid).hours, same, mid)));
});

test("with Don't charge chosen, the level stays as set", () => {
  const eve = new Date("2026-10-19T21:00"), d = demoData(eve), hours = buildHours(d.prices, d.weather, clone(DEF), eve).hours;
  const s = soc("2026-10-19T21:00", s => { s.soc = 20; s.commit = { kind: "none", until: ms("2026-10-20T07:30"), windows: [], limit: null, at: ms("2026-10-19T21:00") }; });
  s.planned = notePlanned([], plan(hours, s, eve), eve, s);
  assert.deepStrictEqual(s.planned.filter(w => w[0] < ms("2026-10-20T07:30")), []);
  const morn = new Date("2026-10-20T06:00"), d2 = demoData(morn);
  assert.ok(Math.abs(plan(buildHours(d2.prices, d2.weather, s, morn).hours, s, morn).soc0 - 0.2 * 58) < 1e-9);
});

/* ---------- level moved forward (no reading needed) ---------- */
test("old settings: the level set counts as the last reading", () => {
  const s = settingsFrom(JSON.stringify({ soc: 62, socAt: ms("2026-10-19T06:00") }));
  assert.deepStrictEqual([s.readAt, s.readSoc], [ms("2026-10-19T06:00"), 62]);
  assert.deepStrictEqual([settingsFrom(null).readAt, settingsFrom(null).readSoc], [null, null]);
  const kept = settingsFrom(JSON.stringify({ soc: 55.25, socAt: ms("2026-10-20T06:00"), readAt: ms("2026-10-19T06:00"), readSoc: 140 }));
  assert.deepStrictEqual([kept.soc, kept.readAt, kept.readSoc], [55.25, ms("2026-10-19T06:00"), 100]);
});

test("rollLevel moves a day-old level forward without changing the estimate", () => {
  const s = soc("2026-10-19T06:00");
  assert.strictEqual(rollLevel(s, new Date("2026-10-20T05:00")), null);   // under a day
  const now = new Date("2026-10-20T06:00"), r = rollLevel(s, now), e = levelEst(s, now);
  assert.strictEqual(r.socAt, now.getTime());
  assert.ok(Math.abs(r.soc - e.kwh / 58 * 100) < 0.01 && r.soc !== Math.round(r.soc), r.soc);   // unrounded
  const s2 = { ...s, ...r }, later = new Date("2026-10-20T19:00");
  assert.ok(Math.abs(levelEst(s2, later).kwh - levelEst(s, later).kwh) < 0.01);
});

test("no reading for 20 days: the plan follows the estimate, no jump after two weeks", () => {
  let s = soc("2026-10-01T21:00", s => { s.soc = 90; s.overrides = {}; });
  s.readAt = s.socAt; s.readSoc = 90;
  let prev = null;
  for (let i = 1; i <= 20; i++) {
    const now = new Date(ms("2026-10-01T21:00") + i * 864e5), d = demoData(now);
    const r = rollLevel(s, now); if (r) s = { ...s, ...r };
    const { hours } = buildHours(d.prices, d.weather, s, now), P = plan(hours, s, now);
    s.planned = notePlanned(s.planned, P, now, s);
    assert.ok(P.soc0 > 58 * 0.1 - 1e-6, `day ${i}: ${P.soc0}`);   // charging keeps it above the reserve
    if (prev != null) assert.ok(Math.abs(P.soc0 - prev) < 30, `day ${i}: ${prev} → ${P.soc0}`);
    prev = P.soc0;
    assert.ok(s.planned.every(w => w[1] > now - 14 * 864e5), "windows kept at most 14 days");
  }
  assert.strictEqual(s.readAt, ms("2026-10-01T21:00"));   // never a reading
  assert.strictEqual(readingEst(s, new Date("2026-10-21T21:00")), null);   // too old to log against
});

test("a reading is logged from the last reading, across a level moved forward", () => {
  const s = soc("2026-10-19T06:00"); s.readAt = s.socAt; s.readSoc = 80;
  const r = rollLevel(s, new Date("2026-10-20T06:00")); Object.assign(s, r);   // Mon's drive is before the new socAt
  const eve = new Date("2026-10-20T18:00"), e = readingEst(s, eve);
  assert.deepStrictEqual(e.trips.map(t => t.key), ["2026-10-19", "2026-10-20"]);
  assert.strictEqual(e.from, s.readAt);
  assert.deepStrictEqual(socEstimate(s, eve).trips.map(t => t.key), ["2026-10-20"]);
  const log = logReading([], e, 30, s, eve);
  assert.deepStrictEqual([log[0].km, log[0].leg], [156, "day"]);
});

test("a reading at work and one at home log the two drives", () => {
  const s = soc("2026-10-19T06:00"), noon = new Date("2026-10-19T12:00");
  let log = logReading([], socEstimate(s, noon), 70, s, noon);
  assert.strictEqual(log[0].leg, "out");
  assert.strictEqual(log[0].km, 39);
  const s2 = soc("2026-10-19T12:00", s => { s.soc = 70; }), eve = new Date("2026-10-19T19:00");
  log = logReading(log, socEstimate(s2, eve), 64, s2, eve);
  assert.strictEqual(log.length, 2);
  assert.deepStrictEqual([log[1].leg, log[1].km, log[1].predKwh, log[1].actKwh], ["back", 39, 6.63, 3.48]);
  assert.ok(!deviates(log[1], s2));   // 3.5 vs 6.6 kWh on one drive is noise, not a wrong distance
  assert.ok(deviates({ ...log[1], leg: "day" }, s2));
  // km correction (whole day 100 km) recounts the drive home as half of it, not halved twice
  s2.overrides = { "2026-10-19": 100 };
  const fixed = relogKm(log, s2)[1];
  assert.deepStrictEqual([fixed.km, fixed.predKwh], [50, 8.5]);
});

test("planned charging since socAt is added, clipped to socAt and now", () => {
  const s = soc("2026-10-18T20:00", s => { s.soc = 40; s.planned = [[ms("2026-10-18T19:00"), ms("2026-10-18T22:00")], [ms("2026-10-19T18:00"), ms("2026-10-19T20:00")]]; });
  const e = socEstimate(s, new Date("2026-10-19T19:00"));
  const kw = 11 * 0.9;
  assert.ok(Math.abs(e.chargedKwh - 3 * kw) < 1e-9, e.chargedKwh);   // 2 h Sun evening + 1 h so far tonight
  assert.strictEqual(e.pct, Math.round((0.4 * 58 + 3 * kw - 13.26) / 58 * 100));
});

test("estimate uses km overrides and spans several days, clamped at 0", () => {
  const s = soc("2026-10-19T06:00", s => { s.overrides = { "2026-10-19": 300 }; });
  const e = socEstimate(s, new Date("2026-10-20T18:00"));
  assert.deepStrictEqual(e.trips.map(t => t.km), [300, 78]);
  assert.strictEqual(e.pct, 0);
});

test("notePlanned keeps the past part and replaces the future", () => {
  const s = soc("2026-10-19T18:00"), now = new Date("2026-10-19T21:00");
  const old = [[ms("2026-10-19T17:00"), ms("2026-10-19T19:00")], [ms("2026-10-19T20:00"), ms("2026-10-19T23:00")], [ms("2026-10-20T01:00"), ms("2026-10-20T02:00")]];
  const P = { nextDrive: { t: ms("2026-10-20T07:30") }, blocks: [{ start: ms("2026-10-20T02:00"), end: ms("2026-10-20T03:00") }, { start: ms("2026-10-20T19:00"), end: ms("2026-10-20T20:00") }] };
  assert.deepStrictEqual(notePlanned(old, P, now, s), [
    [ms("2026-10-19T17:00"), ms("2026-10-19T19:00")],
    [ms("2026-10-19T20:00"), ms("2026-10-19T21:00")],
    [ms("2026-10-20T02:00"), ms("2026-10-20T03:00")]]);
});

test("readings: nudges within 10 minutes edit the last entry", () => {
  const s = soc("2026-10-19T06:00"), est = socEstimate(s, new Date("2026-10-19T18:00"));
  let log = logReading([], est, null, s, new Date("2026-10-19T18:00"));
  assert.strictEqual(log.length, 1);
  assert.strictEqual(log[0].actKwh, null);
  assert.strictEqual(log[0].date, "2026-10-19");
  log = logReading(log, null, 50, s, new Date("2026-10-19T18:05"));
  assert.strictEqual(log.length, 1);
  assert.strictEqual(log[0].actKwh, Math.round((0.8 * 58 - 0.5 * 58) * 100) / 100);
  log = logReading(log, null, 49, s, new Date("2026-10-19T18:30"));   // too late to be a nudge, no new drive
  assert.strictEqual(log.length, 1);
  assert.strictEqual(log[0].actKwh, Math.round((0.8 * 58 - 0.5 * 58) * 100) / 100);
  const s2 = soc("2026-10-19T18:05", s => { s.soc = 50; });
  const est2 = socEstimate(s2, new Date("2026-10-20T18:00"));
  log = logReading(log, est2, 30, s2, new Date("2026-10-20T18:00"));
  assert.strictEqual(log.length, 2);
});

/* ---------- consumption log in points ---------- */
test("readings store the levels in points and the temperature", () => {
  const s = soc("2026-10-19T06:00"); s.readAt = s.socAt; s.readSoc = 80;
  const now = new Date("2026-10-19T18:00");
  const log = logReading([], readingEst(s, now), 52, s, now, 4.3);
  assert.strictEqual(log[0].fromPct, 80);
  assert.strictEqual(log[0].readPct, 52);
  assert.strictEqual(log[0].temp, 4.3);
  assert.strictEqual(logReading([], readingEst(s, now), null, s, now)[0].readPct, null);   // estimate accepted
  assert.strictEqual(logReading([], readingEst(s, now), 52, s, now)[0].temp, null);
});

test("a reading corrected within 10 minutes updates readPct", () => {
  const s = soc("2026-10-19T06:00"); s.readAt = s.socAt; s.readSoc = 80;
  const now = new Date("2026-10-19T18:00"), later = new Date("2026-10-19T18:05");
  const log = logReading([], readingEst(s, now), 52, s, now, 4.3);
  const again = logReading(log, readingEst(s, later), 50, s, later);
  assert.strictEqual(again.length, 1);
  assert.strictEqual(again[0].readPct, 50);
  assert.strictEqual(again[0].temp, 4.3);
});

test("driveTemp averages the hours driven, null without weather", () => {
  const s = soc("2026-10-19T06:00"), hour = t => Math.floor(t / 3600e3) * 3600e3;
  const { dep, back } = commuteOn(new Date("2026-10-19T12:00"), s);
  const weather = new Map([[hour(dep), { tdk: 2 }], [hour(back), { tdk: 6 }], [hour(dep) + 3600e3, { tdk: 20 }]]);
  const from = ms("2026-10-19T06:00"), to = ms("2026-10-19T18:00");
  assert.strictEqual(driveTemp(s, from, to, weather), 4);
  assert.strictEqual(driveTemp(s, from, ms("2026-10-19T12:00"), weather), 2);   // only the drive to work so far
  assert.strictEqual(driveTemp(s, from, to, new Map()), null);
  s.errands = [{ at: ms("2026-10-19T20:10"), km: 10 }];
  weather.set(hour(ms("2026-10-19T20:10")), { tdk: 1 });
  assert.strictEqual(driveTemp(s, from, ms("2026-10-19T21:00"), weather), 3);   // (2 + 6 + 1) / 3
});

test("deviation needs 5 points and 25% off; km correction recounts", () => {
  const s = soc("2026-10-19T06:00"), est = socEstimate(s, new Date("2026-10-19T18:00"));   // predicts 13.26 kWh
  const at = pct => logReading([], est, pct, s, new Date("2026-10-19T18:00"))[0];
  assert.ok(!deviates(at(57), s));
  assert.ok(!deviates(at(53), s));            // 15.6 kWh: 18% off
  assert.ok(deviates(at(45), s));             // 20.3 kWh: 53% off, 12 points
  assert.ok(!deviates(at(null), s));
  s.overrides = { "2026-10-19": 120 };
  const fixed = relogKm([at(45)], s)[0];
  assert.strictEqual(fixed.km, 120);
  assert.ok(!deviates(fixed, s));             // 120 km × 17 = 20.4 kWh
});

test("settingsFrom drops malformed SOC history", () => {
  const s = stored({ socAt: "x", planned: [[2, 1], [1, 2], "a"], socLog: [{ at: 1 }, { at: 1, from: 0, km: 78, predKwh: 13, startKwh: 40 }] });
  assert.strictEqual(s.socAt, null);
  assert.deepStrictEqual(s.planned, [[1, 2]]);
  assert.strictEqual(s.socLog.length, 1);
  assert.deepStrictEqual(stored({}).planned, []);
});

test("settingsFrom keeps the car name and a valid price area", () => {
  assert.strictEqual(stored({}).car, "ID.3");
  assert.strictEqual(stored({ car: "  Kona  " }).car, "Kona");
  assert.strictEqual(stored({ car: 3 }).car, "ID.3");
  assert.strictEqual(stored({ car: "x".repeat(40) }).car.length, 24);
  assert.strictEqual(stored({ area: "DK2" }).area, "DK2");
  assert.strictEqual(stored({ area: "SE3" }).area, "DK1");
});

/* ---------- accept or reject the plan ---------- */
// Mon 19 Oct 21:00, commute Tue 07:30: from 20% the plan must charge tonight.
const NIGHT = "2026-10-19T21:00";
const before = (P, c) => P.blocks.filter(b => b.start < c.until);

test("accepting locks the session even when prices change", () => {
  const { P, s, now } = run(NIGHT, s => { s.soc = 20; });
  const c = commitFrom(P, "plan", now);
  assert.strictEqual(c.kind, "plan");
  assert.strictEqual(c.until, ms("2026-10-20T07:30"));
  assert.ok(c.windows.length >= 1 && c.limit >= 50);
  s.commit = c;
  const d = demoData(now);
  for (const [t, v] of d.prices) d.prices.set(t, new Date(t).getHours() === 22 ? 50 : v + 400);   // 22:00 now much cheaper
  const P2 = plan(buildHours(d.prices, d.weather, s, now).hours, s, now);
  assert.deepStrictEqual(before(P2, c).map(b => [Math.round(b.start), Math.round(b.end)]), c.windows);
  const card = decide(P2, now, s, null);
  assert.ok(card.committed && card.lvl === "Accepted", card.lvl);
  assert.ok(!card.choose);
});

test("an own timer window becomes the session, stopped at its limit", () => {
  const { P, s, now } = run(NIGHT, s => { s.soc = 20; });
  s.commit = commitFrom(P, "manual", now, { start: "23:00", end: "06:00", limit: 50 });
  assert.deepStrictEqual(s.commit.windows, [[ms("2026-10-19T23:00"), ms("2026-10-20T06:00")]]);
  const { hours } = buildHours(demoData(now).prices, demoData(now).weather, s, now);
  const P2 = plan(hours, s, now), b = before(P2, s.commit);
  assert.strictEqual(b[0].start, ms("2026-10-19T23:00"));
  assert.ok(Math.abs(b[b.length - 1].lvlEnd - 0.5 * 58) < 0.05, b[b.length - 1].lvlEnd);   // 30% → 20% → 50% limit
  const card = decide(P2, now, s, null);
  assert.strictEqual(card.lvl, "Your timer");
  assert.deepStrictEqual(card.setup, { limit: 50, timers: ["23:00–06:00"], hint: "" });
});

test("not charging warns when it leaves the commute short", () => {
  const { P, s, now, hours } = run(NIGHT, s => { s.soc = 20; });
  s.commit = commitFrom(P, "none", now);
  const P2 = plan(hours, s, now);
  assert.strictEqual(before(P2, s.commit).length, 0);
  const card = decide(P2, now, s, null);
  assert.strictEqual(card.cls, "bad");
  assert.ok(card.title.startsWith("Your choice leaves tomorrow short"), card.title);
});

test("not charging with enough battery shows the arrival level", () => {
  const { P, s, now, hours } = run(NIGHT, s => { s.soc = 70; s.cheapFill = 5; });   // cheap fill proposes charging
  s.commit = commitFrom(P, "none", now);
  const card = decide(plan(hours, s, now), now, s, null);
  assert.strictEqual(card.cls, "ok");
  assert.strictEqual(card.title, "No charging before you leave tomorrow 07:30");
  assert.ok(card.sub.includes("You get home from tomorrow's drive with"), card.sub);
});

test("a choice expires when the car leaves", () => {
  const { P, s, now } = run(NIGHT, s => { s.soc = 20; });
  s.commit = commitFrom(P, "none", now);
  const later = new Date("2026-10-20T18:00");
  const d = demoData(later), P2 = plan(buildHours(d.prices, d.weather, s, later).hours, s, later);
  assert.strictEqual(P2.commit, null);
});

test("own timer: start in the past means now, clipped to departure, null if after it", () => {
  const { P, now } = run(NIGHT, s => { s.soc = 20; });
  assert.deepStrictEqual(commitFrom(P, "manual", now, { start: "20:00", end: "09:00", limit: 80 }).windows,
    [[now.getTime(), ms("2026-10-20T07:30")]]);
  assert.strictEqual(commitFrom(P, "manual", now, { start: "08:00", end: "10:00", limit: 80 }), null);
});

test("settingsFrom keeps a valid choice and drops a malformed one", () => {
  const c = { kind: "manual", until: 5, windows: [[1, 2]], limit: 80, at: 0 };
  assert.deepStrictEqual(stored({ commit: c }).commit, c);
  assert.strictEqual(stored({ commit: { ...c, kind: "x" } }).commit, null);
  assert.strictEqual(stored({ commit: { ...c, limit: 30 } }).commit, null);
  assert.strictEqual(stored({ commit: { ...c, windows: [[2, 1]] } }).commit, null);
  assert.strictEqual(stored({ commit: { ...c, kind: "none", limit: null } }).commit.limit, null);
  assert.deepStrictEqual(stored({ planned: [[1, 2, 1], [1, 2, 7]] }).planned, [[1, 2, 1]]);
});

test("estimate tells chosen charging from assumed", () => {
  const s = soc("2026-10-18T20:00", s => { s.soc = 40; s.planned = [[ms("2026-10-18T22:00"), ms("2026-10-18T23:00"), 1], [ms("2026-10-19T01:00"), ms("2026-10-19T02:00")]]; });
  const e = socEstimate(s, new Date("2026-10-19T18:00")), kw = 11 * 0.9;
  assert.ok(Math.abs(e.chargedKwh - 2 * kw) < 1e-9 && Math.abs(e.chosenKwh - kw) < 1e-9);
  const { P, now } = run(NIGHT, s => { s.soc = 20; });
  P.commit = commitFrom(P, "plan", now);
  assert.ok(notePlanned([], P, now, { socAt: null }).every(w => w[2] === 1));
});

/* ---------- history ---------- */
// Mon 19 and Tue 20 Oct 2026 are commute days (07:30–17:00, 78 km, 13.26 kWh).
function hist(at, edit) { const s = soc(at); s.readAt = s.socAt; s.readSoc = 80; edit && edit(s); return s; }

test("history records ended drives and charging once; running it again adds nothing", () => {
  const kw = 11 * 0.9;
  const s = hist("2026-10-18T21:00", s => { s.planned = [[ms("2026-10-19T01:00"), ms("2026-10-19T03:00")], [ms("2026-10-20T01:00"), ms("2026-10-20T02:00"), 1]]; });
  const now = new Date("2026-10-20T12:00"), h = recordHistory(s, now);
  assert.deepStrictEqual(h.history.map(e => [e.k, e.date || new Date(e.at).getHours()]), [["charge", 1], ["drive", "2026-10-19"], ["charge", 1]]);
  const [c1, d, c2] = h.history;
  assert.deepStrictEqual([c1.kwh, c1.chosen, c2.kwh, c2.chosen], [Math.round(2 * kw * 100) / 100, false, kw, true]);
  assert.deepStrictEqual([d.km, d.kwh, d.cons, d.src, d.dep], [78, 13.26, 17, "schedule", ms("2026-10-19T07:30")]);   // Tue still away
  assert.strictEqual(h.histAt, now.getTime());
  const again = recordHistory({ ...s, ...h }, now);
  assert.deepStrictEqual(again.history, h.history);
  const eve = recordHistory({ ...s, ...h }, new Date("2026-10-20T18:00"));
  assert.deepStrictEqual(eve.history.filter(e => e.k === "drive").map(e => e.date), ["2026-10-19", "2026-10-20"]);
});

test("history: past drives keep their km when the pattern changes; a km correction updates them", () => {
  const s = hist("2026-10-18T21:00");
  Object.assign(s, recordHistory(s, new Date("2026-10-19T18:00")));
  s.kmOneWay = 50; s.pattern = [0, 0, 0, 0, 0, 0, 0];
  Object.assign(s, recordHistory(s, new Date("2026-10-20T18:00")));
  assert.deepStrictEqual(s.history.map(e => [e.date, e.km]), [["2026-10-19", 78]]);   // Tue isn't a commute day any more
  s.overrides = { "2026-10-19": 100 };
  const fixed = correctDrive(s.history, "2026-10-19", s)[0];
  assert.deepStrictEqual([fixed.km, fixed.kwh, fixed.src, fixed.at], [100, 17, "override", ms("2026-10-19T17:00")]);
});

test("history joins a charging window split by re-planning", () => {
  const s = hist("2026-10-18T21:00", s => { s.planned = [[ms("2026-10-19T01:00"), ms("2026-10-19T01:20")], [ms("2026-10-19T01:20"), ms("2026-10-19T01:40")]]; });
  Object.assign(s, recordHistory(s, new Date("2026-10-19T01:30")));   // first piece only
  s.planned.push([ms("2026-10-19T01:40"), ms("2026-10-19T02:30")]);
  Object.assign(s, recordHistory(s, new Date("2026-10-19T03:00")));
  const ch = s.history.filter(e => e.k === "charge");
  assert.deepStrictEqual(ch.map(e => [e.at, e.end]), [[ms("2026-10-19T01:00"), ms("2026-10-19T02:30")]]);
  assert.strictEqual(ch[0].kwh, Math.round(1.5 * 11 * 0.9 * 100) / 100);
});

test("history records a whole charging session when the page is opened during it", () => {
  // Same order as recompute(): record the history, then plan and note the windows shown
  const s = hist("2026-10-19T19:00", s => { s.soc = 20; s.readSoc = 20; });
  const d = demoData(new Date("2026-10-19T20:00"));
  for (const at of ["2026-10-19T20:00", "2026-10-19T22:10", "2026-10-19T23:20", "2026-10-20T00:30", "2026-10-20T01:40", "2026-10-20T03:00", "2026-10-20T05:00", "2026-10-20T07:00"]) {
    const now = new Date(at);
    Object.assign(s, recordHistory(s, now));
    const { hours } = buildHours(d.prices, d.weather, s, now);
    s.planned = notePlanned(s.planned, plan(hours, s, now), now, s);
  }
  assert.ok(s.planned.every((w, i) => i === 0 || w[0] - s.planned[i - 1][1] >= 1000), "no touching pieces in planned");
  const ended = s.planned.filter(w => w[1] <= ms("2026-10-20T07:00"));
  assert.ok(ended.length > 0);
  const ch = s.history.filter(e => e.k === "charge");
  assert.deepStrictEqual(ch.map(e => [e.at, e.end]), ended.map(w => [w[0], w[1]]));
  assert.ok(Math.abs(ch.reduce((a, e) => a + e.kwh, 0) - ended.reduce((a, w) => a + (w[1] - w[0]) / 36e5 * 11 * 0.9, 0)) < 0.05);
});

test("notePlanned joins touching windows of the same kind", () => {
  const s = soc("2026-10-19T18:00"), now = new Date("2026-10-19T21:00");
  const old = [[ms("2026-10-19T19:00"), ms("2026-10-19T20:00")], [ms("2026-10-19T20:00"), ms("2026-10-19T21:30")], [ms("2026-10-19T21:30"), ms("2026-10-19T22:00"), 1]];
  const P = { nextDrive: { t: ms("2026-10-20T07:30") }, blocks: [{ start: now.getTime(), end: ms("2026-10-19T23:00") }] };
  assert.deepStrictEqual(notePlanned(old, P, now, s), [[ms("2026-10-19T19:00"), ms("2026-10-19T23:00")]]);
  P.commit = { until: ms("2026-10-20T07:30") };   // chosen now: kept apart from the assumed part
  assert.deepStrictEqual(notePlanned(old, P, now, s), [[ms("2026-10-19T19:00"), ms("2026-10-19T21:00")], [ms("2026-10-19T21:00"), ms("2026-10-19T23:00"), 1]]);
});

test("history readings and levels: nudges correct the reading, old entries drop", () => {
  const s = hist("2026-10-19T06:00"), now = new Date("2026-10-19T18:00"), est = levelEst(s, now);   // 80% − 13.26 kWh
  let h = addReading([], est, 50, 58, now);
  assert.deepStrictEqual([h[0].pct, h[0].estPct, h[0].diffKwh], [50, Math.round(est.kwh / 58 * 1e4) / 100, Math.round((29 - est.kwh) * 100) / 100]);
  h = addReading(h, null, 52, 58, new Date("2026-10-19T18:05"));
  assert.strictEqual(h.length, 1);
  assert.deepStrictEqual([h[0].pct, h[0].diffKwh], [52, Math.round(58 * (52 - h[0].estPct)) / 100]);
  h = addLevel(h, 51.234, "use", new Date("2026-10-19T18:30"));
  assert.deepStrictEqual(h.map(e => e.k), ["reading", "level"]);
  assert.strictEqual(h[1].pct, 51.23);
  assert.strictEqual(addReading(h, null, 40, 58, new Date("2026-10-19T18:32")).length, 3);   // last entry isn't a reading
  assert.strictEqual(addLevel(h, 40, "roll", new Date("2027-03-01T12:00")).length, 1);   // over 120 days old: dropped
});

test("history first run fills in from socLog, and settings validate it", () => {
  const s = hist("2026-10-19T06:00"), now = new Date("2026-10-19T18:00");
  s.socLog = logReading([], socEstimate(s, now), 50, s, now);
  const h = recordHistory(s, new Date("2026-10-19T19:00")).history;
  assert.deepStrictEqual(h.map(e => e.k), ["drive", "reading"]);
  assert.deepStrictEqual([h[1].pct, h[1].diffKwh], [50, Math.round((29 - (46.4 - 13.26)) * 100) / 100]);
  const v = stored({ history: [{ k: "drive", at: 1 }, { k: "x", at: 1 }, { k: "level" }, null], histAt: "x" });
  assert.deepStrictEqual([v.history.length, v.histAt], [1, null]);
  assert.deepStrictEqual([stored({}).history, stored({}).histAt], [[], null]);
});

test("history CSV has one row per entry", () => {
  const s = hist("2026-10-18T21:00", s => { s.planned = [[ms("2026-10-19T01:00"), ms("2026-10-19T02:00"), 1]]; });
  const h = addReading(recordHistory(s, new Date("2026-10-19T18:00")).history, null, 61, 58, new Date("2026-10-19T19:00"));
  assert.deepStrictEqual(historyCsv(h).split("\n"), [
    "start,end,type,km,kwh,pct,est_pct,from_pct,note,grid_kwh,cost_kr,cost_on_arrival_kr",
    "2026-10-19 01:00,2026-10-19 02:00,charge,,9.9,,,,chosen,,,",
    "2026-10-19 07:30,2026-10-19 17:00,drive,78,-13.26,,,,\"17 kWh/100 km, schedule\",,,",
    "2026-10-19 19:00,,reading,,,61,,,,,,"]);
  // Logged charging sessions sit at their end, with the implied capacity and why one is left out
  const charges = [{ at: ms("2026-10-19T06:00"), from: 31, to: 90, kwh: 35.31, estStart: true, preheat: false },
    { at: ms("2026-10-19T20:00"), from: 70, to: 85, kwh: 9, estStart: false, preheat: false }];
  const rows = historyCsv(h, { ...clone(DEF), charges }).split("\n");
  assert.strictEqual(rows.length, 6);
  assert.strictEqual(rows[2], ",2026-10-19 06:00,wallbox,,35.31,90,,31,\"53.9 kWh capacity, start estimated\",,,");
  assert.strictEqual(rows[5], ",2026-10-19 20:00,wallbox,,9,85,,70,\"54.0 kWh capacity, left out: under 20 points\",,,");
});

/* ---------- explaining readings far off the estimate ---------- */
// The reading's history entry and socLog entry (if a drive was in between), as the slider handler makes them
function readAt(s, at, pct) {
  const now = new Date(at), log = logReading(s.socLog || [], readingEst(s, now), pct, s, now);
  const since = levelEst({ ...s, soc: s.readSoc, socAt: s.readAt }, now);
  const history = addReading(s.history || [], levelEst(s, now), pct, s.battery, now, since ? since.chargedKwh : 0);
  const last = log[log.length - 1], logged = last && last.at === now.getTime() ? last : null;
  return { log, history, logged, reading: history[history.length - 1], q: readingQuestion(history[history.length - 1], logged, s) };
}

test("below the estimate after an assumed night charge: asks, and the answer is kept", () => {
  const s = hist("2026-10-19T21:00", s => { s.soc = 20; s.readSoc = 20; s.planned = [[ms("2026-10-20T01:00"), ms("2026-10-20T03:00")]]; });
  const r = readAt(s, "2026-10-20T06:00", 25);   // estimate 20% + 19.8 kWh ≈ 54%
  assert.strictEqual(r.logged, null);   // no drive since: nothing for socLog
  assert.strictEqual(r.q, "low");
  assert.ok(r.reading.chargedKwh > 0.05);   // so "didn't run fully" is offered
  // a nudge a few minutes later keeps that (the charging was before the first change)
  const nudged = addReading(r.history, null, 24, 58, new Date("2026-10-20T06:04"), 0);
  assert.deepStrictEqual([nudged.length, nudged[0].pct, nudged[0].chargedKwh], [1, 24, r.reading.chargedKwh]);
  const x = explainReading(r.history, r.log, r.reading.at, "charging-short");
  assert.strictEqual(x.history[x.history.length - 1].cause, "charging-short");
});

test("below after a drive: drove more corrects the km; charging answers keep it out of consumption", () => {
  const s = hist("2026-10-19T06:00");
  const r = readAt(s, "2026-10-19T18:00", 45);   // estimate 57%, car 45%: 20.3 vs 13.26 kWh
  assert.strictEqual(r.q, "low");
  assert.strictEqual(r.logged.chosenKwh, 0);
  assert.ok(usableReading(r.logged, s));
  s.overrides = { "2026-10-19": 120 };
  let log = relogKm(r.log, s);
  ({ socLog: log } = explainReading(r.history, log, r.reading.at, "drove"));
  assert.deepStrictEqual([log[0].km, log[0].cause], [120, "km"]);
  const c = explainReading(r.history, r.log, r.reading.at, "charged-elsewhere");
  assert.strictEqual(c.socLog[0].cause, "charging");
  assert.ok(!usableReading(c.socLog[0], s));
});

test("above the estimate asks the other way; small differences ask nothing", () => {
  const s = hist("2026-10-19T06:00");
  assert.strictEqual(readAt(s, "2026-10-19T18:00", 70).q, "high");   // 70% vs 57%
  assert.strictEqual(readAt(s, "2026-10-19T18:00", 55).q, null);      // 2 points
  assert.strictEqual(readAt(hist("2026-10-17T10:00"), "2026-10-17T15:00", 77).q, null);   // Sat, 3 points, no drive
  // a single drive home (level set at work) never asks, however far off (#21)
  assert.strictEqual(readAt(hist("2026-10-19T12:00"), "2026-10-19T18:00", 50).q, null);
});

test("Saturday errand: asked with no drive since, recorded as a drive at the reading", () => {
  const s = hist("2026-10-17T10:00");   // Sat, no commute
  const r = readAt(s, "2026-10-17T15:00", 72);   // 8 points below 80%
  assert.deepStrictEqual([r.q, r.logged], ["low", null]);
  // as on the page: the reading sets the level before the errand is told
  const now = new Date("2026-10-17T15:00"), drive = e => e.k === "drive";
  const sr = { ...s, history: r.history, soc: 72, socAt: now.getTime(), readSoc: 72, readAt: now.getTime() };
  let x = addErrand(sr, 25, r.reading.at, now);
  x = addErrand({ ...sr, ...x }, 30, r.reading.at, now);   // changed: replaces
  const d = x.history.filter(drive);
  assert.deepStrictEqual(d.map(e => [e.km, e.src, e.dep, e.at, e.date]), [[30, "errand", null, ms("2026-10-17T15:00") - 1, "2026-10-17"]]);
  assert.deepStrictEqual(x.history.map(e => e.k), ["drive", "reading"]);
  assert.deepStrictEqual(x.errands, [{ at: ms("2026-10-17T15:00") - 1, km: 30 }]);
  // the reading already includes it, so the estimate doesn't subtract it again
  assert.strictEqual(levelEst({ ...sr, ...x }, new Date("2026-10-17T16:00")).trips.length, 0);
  const none = addErrand({ ...sr, ...x }, 0, r.reading.at, now);
  assert.deepStrictEqual([none.history.filter(drive).length, none.errands.length], [0, 0]);
  // an errand on a commute day doesn't stop the commute being recorded, nor follow a km correction
  const m = hist("2026-10-19T05:00"), e = setErrand(m, ms("2026-10-19T06:00"), 10, new Date("2026-10-19T06:30"));
  const rec = recordHistory({ ...m, ...e, histAt: ms("2026-10-19T06:30") }, new Date("2026-10-19T18:00")).history;
  assert.deepStrictEqual(rec.map(x => [x.src, x.km]), [["errand", 10], ["schedule", 78]]);
  m.overrides = { "2026-10-19": 90 };
  assert.deepStrictEqual(correctDrive(rec, "2026-10-19", m).map(x => x.km), [10, 90]);
});

test("extra drive: the estimate subtracts it, and a reading after it is predicted with it", () => {
  const s = hist("2026-10-17T10:00");   // Sat, 80%
  Object.assign(s, setErrand(s, ms("2026-10-17T12:00"), 40, new Date("2026-10-17T12:30")));
  const e = socEstimate(s, new Date("2026-10-17T15:00"));
  assert.deepStrictEqual(e.trips.map(t => [t.leg, t.km]), [["errand", 40]]);
  assert.ok(Math.abs(e.usedKwh - 6.8) < 1e-9, e.usedKwh);
  const r = readAt(s, "2026-10-17T15:00", 68);   // 46.4 − 6.8 kWh ≈ 68%: as predicted, no question
  assert.strictEqual(r.q, null);
  assert.deepStrictEqual([r.logged.leg, r.logged.date, r.logged.km], ["errand", null, 40]);
  // with a commute too, km corrections go to the commute day; legs in the order they ended
  const m = hist("2026-10-19T06:00");
  Object.assign(m, setErrand(m, ms("2026-10-19T19:00"), 20, new Date("2026-10-19T19:30")));
  const em = socEstimate(m, new Date("2026-10-19T20:00"));
  assert.deepStrictEqual(em.trips.map(t => t.leg), ["day", "errand"]);
  assert.strictEqual(readAt(m, "2026-10-19T20:00", 50).logged.date, "2026-10-19");
});

test("an extra drive logged after the level was estimated corrects that level; a later reading already has it", () => {
  const s = hist("2026-10-17T08:00", s => { s.soc = 60; s.socAt = ms("2026-10-17T18:00"); });   // moved forward at 18:00
  const at = ms("2026-10-17T17:00"), now = new Date("2026-10-17T18:30");
  const x = setErrand(s, at, 40, now);
  assert.ok(Math.abs(x.soc - (60 - 6.8 / 58 * 100)) < 1e-9, x.soc);
  assert.ok(Math.abs(setErrand({ ...s, ...x }, at, 20, now).soc - (60 - 3.4 / 58 * 100)) < 1e-9);   // km edited
  assert.ok(Math.abs(setErrand({ ...s, ...x }, at, 0, now).soc - 60) < 1e-9);                      // removed
  assert.strictEqual(levelEst({ ...s, ...x }, now).trips.length, 0);   // not subtracted twice
  assert.strictEqual(readingEst({ ...s, ...x }, now).km, 40);          // but the next reading is predicted with it
  const read = { ...s, readAt: s.socAt, readSoc: 60 };                 // a reading at 18:00 already includes it
  assert.strictEqual(setErrand(read, at, 40, now).soc, 60);
  assert.strictEqual(setErrand(s, ms("2026-10-17T18:15"), 40, now).soc, 60);   // after the level: the estimate subtracts it
});

test("a planned extra drive keeps the reserve; only the hour it starts in is away", () => {
  const at = ms("2026-10-17T14:00");
  const { P, s } = run("2026-10-17T09:00", s => { s.soc = 20; s.errands = [{ at, km: 150 }]; });   // Sat
  const ev = P.events.find(e => e.errand);
  assert.deepStrictEqual([ev.t, ev.check, ev.km], [at, true, 150]);
  assert.strictEqual(P.nextDrive, ev);
  assert.ok(ev.lvlAfter >= s.battery * s.reserve / 100 - 0.05, ev.lvlAfter);
  assert.deepStrictEqual(P.slots.filter(sl => sl.t >= at - 3600e3 && sl.t < at + 2 * 3600e3).map(sl => sl.home), [true, false, true]);
  // charged before it, not moved past it
  assert.ok(P.blocks.some(b => b.end <= at), P.blocks.map(b => new Date(b.start)).join());
});

test("a planned extra drive enters the history once it has happened; edit, remove, prune, validate", () => {
  const s = hist("2026-10-17T08:00"), at = ms("2026-10-17T14:00"), drives = h => h.filter(e => e.k === "drive");
  Object.assign(s, setErrand(s, at, 40, new Date("2026-10-17T09:00")));
  assert.strictEqual(s.history.length, 0);   // not driven yet
  const h1 = recordHistory({ ...s, histAt: ms("2026-10-17T09:00") }, new Date("2026-10-17T13:00"));
  assert.strictEqual(drives(h1.history).length, 0);
  const h2 = recordHistory({ ...s, ...h1 }, new Date("2026-10-17T15:00"));
  assert.deepStrictEqual(drives(h2.history).map(e => [e.src, e.km, e.at]), [["errand", 40, at]]);
  assert.deepStrictEqual(recordHistory({ ...s, ...h2 }, new Date("2026-10-17T16:00")).history, h2.history);
  const ed = setErrand({ ...s, ...h2 }, at, 25, new Date("2026-10-17T15:30"));
  assert.deepStrictEqual([ed.errands, drives(ed.history).map(e => e.km)], [[{ at, km: 25 }], [25]]);
  const rm = setErrand({ ...s, ...ed }, at, 0, new Date("2026-10-17T15:30"));
  assert.deepStrictEqual([rm.errands, drives(rm.history)], [[], []]);
  // errands older than the level and the last reading are dropped on the next change
  const later = { ...s, ...ed, socAt: ms("2026-10-18T10:00"), readAt: ms("2026-10-18T10:00") };
  assert.deepStrictEqual(setErrand(later, ms("2026-10-18T12:00"), 5, new Date("2026-10-18T12:00")).errands, [{ at: ms("2026-10-18T12:00"), km: 5 }]);
  assert.deepStrictEqual(stored({ errands: [{ at: 1, km: 5 }, { at: "x", km: 5 }, { at: 2, km: 0 }, null] }).errands, [{ at: 1, km: 5 }]);
});

test("timer windows: next start for a timer, nearest start for charging that already began", () => {
  const now = new Date("2026-10-27T18:00");
  assert.deepStrictEqual(timerWindow(now, "02:00", "05:00"), [ms("2026-10-28T02:00"), ms("2026-10-28T05:00")]);
  assert.deepStrictEqual(timerWindow(now, "12:00", "14:00", true), [ms("2026-10-27T12:00"), ms("2026-10-27T14:00")]);
  assert.deepStrictEqual(timerWindow(now, "17:00", "01:00", true), [ms("2026-10-27T17:00"), ms("2026-10-28T01:00")]);
  assert.deepStrictEqual(timerWindow(new Date("2026-10-28T01:00"), "23:00", "03:00", true), [ms("2026-10-27T23:00"), ms("2026-10-28T03:00")]);
});

test("ad hoc charging that has ended: a chosen window the estimate counts, in the history", () => {
  const kw = 11 * 0.9, s = hist("2026-10-27T08:00", s => { s.soc = 40; s.readSoc = 40; });   // Tue, WFH via override
  s.overrides = { "2026-10-27": 0 };
  const now = new Date("2026-10-27T18:00"), x = addCharge(s, now, { start: "12:00", end: "14:00", limit: 80 });
  assert.deepStrictEqual(x.planned, [[ms("2026-10-27T12:00"), ms("2026-10-27T14:00"), 1]]);
  assert.strictEqual(x.commit, null);
  assert.deepStrictEqual(x.history.map(e => [e.k, e.chosen, e.kwh]), [["charge", true, 2 * kw]]);
  assert.strictEqual(x.soc, 40);   // the level is from 08:00, so the estimate adds it
  const e = levelEst({ ...s, ...x }, now);
  assert.ok(Math.abs(e.chosenKwh - 2 * kw) < 1e-9 && Math.abs(e.kwh - (0.4 * 58 + 2 * kw)) < 1e-9, e.kwh);
  assert.deepStrictEqual(recordHistory({ ...s, ...x, histAt: now.getTime() }, new Date("2026-10-27T19:00")).history, x.history);
  // a level estimated after it (moved forward at 16:00) is raised instead; a reading after it already has it
  const rolled = { ...s, socAt: ms("2026-10-27T16:00") };
  assert.ok(Math.abs(addCharge(rolled, now, { start: "12:00", end: "14:00", limit: 80 }).soc - (40 + 2 * kw / 58 * 100)) < 1e-9);
  assert.strictEqual(addCharge({ ...rolled, readAt: rolled.socAt }, now, { start: "12:00", end: "14:00", limit: 80 }).soc, 40);
});

test("ad hoc charging replaces assumed charging in the same hours, and isn't counted twice", () => {
  const kw = 11 * 0.9, s = hist("2026-10-27T08:00", s => { s.soc = 40; s.readSoc = 40; });
  s.overrides = { "2026-10-27": 0 };
  s.planned = [[ms("2026-10-27T13:00"), ms("2026-10-27T15:00")]];   // the plan assumed 13–15
  s.history = [{ k: "charge", at: ms("2026-10-27T13:00"), end: ms("2026-10-27T15:00"), kwh: 2 * kw, chosen: false }];
  const now = new Date("2026-10-27T18:00"), x = addCharge(s, now, { start: "12:00", end: "14:00", limit: 80 });
  assert.deepStrictEqual(x.planned, [[ms("2026-10-27T12:00"), ms("2026-10-27T14:00"), 1], [ms("2026-10-27T14:00"), ms("2026-10-27T15:00")]]);
  assert.deepStrictEqual(x.history.map(e => [new Date(e.at).getHours(), new Date(e.end).getHours(), e.chosen]), [[12, 14, true], [14, 15, false]]);
  assert.ok(Math.abs(levelEst({ ...s, ...x }, now).chargedKwh - 3 * kw) < 1e-9);
  // level moved forward at 16:00 (it assumed 13–15): raised only by 12–13
  const rolled = { ...s, socAt: ms("2026-10-27T16:00") };
  assert.ok(Math.abs(addCharge(rolled, now, { start: "12:00", end: "14:00", limit: 80 }).soc - (40 + kw / 58 * 100)) < 1e-9);
});

test("ad hoc charging still running: the rest is a session choice until it ends, then the plan takes over", () => {
  const { s, hours, now } = run(NIGHT, s => { s.soc = 20; s.socAt = ms("2026-10-19T20:00"); s.readAt = s.socAt; s.readSoc = 20; });
  const x = addCharge(s, now, { start: "20:30", end: "22:00", limit: 80 });   // now 21:00
  assert.deepStrictEqual(x.planned, [[ms("2026-10-19T20:30"), now.getTime(), 1]]);
  assert.deepStrictEqual([x.commit.kind, x.commit.until, x.commit.windows], ["adhoc", ms("2026-10-19T22:00"), [[now.getTime(), ms("2026-10-19T22:00")]]]);
  const P = plan(hours, { ...s, ...x }, now), card = decide(P, now, { ...s, ...x }, null);
  assert.ok(P.blocks[0].start === now.getTime() && Math.abs(P.blocks[0].end - ms("2026-10-19T22:00")) < 1000, P.blocks.map(b => new Date(b.start)).join());
  assert.strictEqual(card.lvl, "Charging");
  assert.ok(P.events.filter(e => e.check).every(e => e.lvlAfter >= 58 * 0.1 - 0.05));   // the plan still covers the drive
  // with a choice already made, the window joins it
  const acc = commitFrom(plan(hours, s, now), "plan", now);
  const j = addCharge({ ...s, commit: acc }, now, { start: "21:00", end: "22:00", limit: 90 });
  assert.deepStrictEqual([j.commit.kind, j.commit.until, j.commit.limit], ["plan", acc.until, 90]);
  assert.ok(j.commit.windows.some(w => w[0] === now.getTime()));
  assert.strictEqual(stored({ commit: x.commit }).commit.kind, "adhoc");
});

test("impossible consumption is not usable, without an answer", () => {
  const s = hist("2026-10-19T06:00");
  const neg = readAt(s, "2026-10-19T18:00", 85).logged;   // higher than before the drive
  assert.ok(neg.actKwh < 0 && !usableReading(neg, s));
  assert.ok(!usableReading(readAt(s, "2026-10-19T18:00", 20).logged, s));   // 60 points for 78 km = 77 per 100 km
  assert.ok(usableReading(readAt(s, "2026-10-19T18:00", 36).logged, s));    // 44 points for 78 km = 56 per 100 km
});

/* ---------- battery capacity from logged charging ---------- */
// Sessions from a battery of 54 kWh at 90%: k = 0.6 grid kWh per point. The true levels have decimals; the car
// shows them rounded, so each session is up to ±1 point off.
const DAYMS = 864e5, T0 = new Date("2026-11-01T07:00").getTime();
const sess = (i, from, to, o = {}) => ({ at: T0 + i * DAYMS, from: Math.round(from), to: Math.round(to), kwh: Math.round((to - from) * 0.6 * 100) / 100, estStart: false, preheat: false, ...o });
const TRUE = [[30.4, 90.3], [41.6, 80.4], [22.5, 79.6], [55.4, 90.4], [35.3, 85.6]];
const capS = (charges, o = {}) => ({ ...clone(DEF), charges, ...o });

test("capacity estimate recovers 54 kWh through display rounding", () => {
  const e = capEstimate(capS(TRUE.map(([a, b], i) => sess(i, a, b))));
  assert.strictEqual(e.n, 5);
  assert.ok(Math.abs(e.B - 54) < 1, `got ${e.B}`);
  assert.ok(e.pm > 0 && e.pm < 2, `± ${e.pm}`);
  assert.ok(e.active);
  for (const r of e.rows) assert.ok(Math.abs(r.B - 54) < 2.5);
});

test("capacity estimate leaves out short and pre-heated sessions", () => {
  const good = TRUE.slice(0, 3).map(([a, b], i) => sess(i, a, b));
  const e = capEstimate(capS([...good, { ...sess(3, 70, 85), kwh: 15 }, { ...sess(4, 30, 80), kwh: 40, preheat: true }]));
  assert.deepStrictEqual(e.rows.map(r => r.why), [null, null, null, "under 20 points", "pre-heated"]);
  assert.strictEqual(e.n, 3);
  assert.ok(Math.abs(e.B - 54) < 1);
});

test("capacity estimate drops an outlier once there are 4 sessions", () => {
  const odd = (i) => ({ ...sess(i, 30, 80), kwh: 40 });   // k = 0.8: 72 kWh
  const four = capEstimate(capS([...TRUE.slice(0, 3).map(([a, b], i) => sess(i, a, b)), odd(3)]));
  assert.strictEqual(four.rows[3].why, "outlier");
  assert.ok(Math.abs(four.B - 54) < 1);
  const three = capEstimate(capS([...TRUE.slice(0, 2).map(([a, b], i) => sess(i, a, b)), odd(2)]));
  assert.strictEqual(three.n, 3);
  assert.ok(three.B > 58 && three.pm > 3, `${three.B} ± ${three.pm}`);   // kept, with a wide ±
});

test("capacity estimate uses the last 10 sessions within 60 days", () => {
  const many = Array.from({ length: 12 }, (_, i) => sess(i, 30, 80));
  assert.deepStrictEqual(capEstimate(capS(many)).rows.map(r => r.why).slice(0, 3), ["older", "older", null]);
  const gap = [{ ...sess(-70, 30, 80), kwh: 40 }, ...TRUE.slice(0, 3).map(([a, b], i) => sess(i, a, b))];
  const e = capEstimate(capS(gap));
  assert.strictEqual(e.rows[0].why, "older");
  assert.ok(Math.abs(e.B - 54) < 1);
});

test("estimated capacity is used from 3 sessions with a read start, or when chosen", () => {
  const two = [sess(0, 30, 90), sess(1, 40, 80), sess(2, 25, 85, { estStart: true })];
  const auto = capEstimate(capS(two));
  assert.ok(!auto.active && auto.nRead === 2 && auto.n === 3);
  assert.strictEqual(capacity(capS(two)), 58);
  assert.ok(Math.abs(capacity(capS(two, { useEstCap: true })) - 54) < 1);
  const three = TRUE.slice(0, 3).map(([a, b], i) => sess(i, a, b));
  assert.strictEqual(capacity(capS(three, { useEstCap: false })), 58);
  assert.ok(Math.abs(capacity(capS(three)) - 54) < 1);
  assert.strictEqual(capacity(capS([], { useEstCap: true })), 58);
  // An estimated start counts half and widens the ±
  const est = capEstimate(capS([sess(0, 30, 90, { estStart: true })], { useEstCap: true }));
  const read = capEstimate(capS([sess(0, 30, 90)], { useEstCap: true }));
  assert.ok(est.pm > 2 * read.pm);
});

test("the planner charges grid kWh = points × k with the estimate in use", () => {
  const charges = TRUE.map(([a, b], i) => sess(i, a, b)), e = capEstimate(capS(charges));
  const { P, s } = run("2026-11-18T19:00", s => { s.soc = 20; s.charges = charges; });
  assert.ok(Math.abs(P.B - e.B) < 1e-9);
  const pts = P.slots.reduce((a, sl) => a + sl.charge, 0) / P.B * 100, grid = P.blocks.reduce((a, b) => a + b.kwh, 0);
  assert.ok(pts > 5, `${pts} points`);
  assert.ok(Math.abs(grid / pts - e.k) < 1e-9);
  for (const ev of P.events.filter(ev => ev.check)) assert.ok(ev.lvlAfter >= P.B * s.reserve / 100 - 0.05);
});

test("logged charges are stored, cleaned and replaced by time", () => {
  const s = stored({ charges: [sess(1, 30, 90), { at: 5, from: 30, to: 120, kwh: 10 }, { at: 6, from: 30, to: 80, kwh: -1 }, { ...sess(0, 40, 80), estStart: "yes" }], useEstCap: "x" });
  assert.strictEqual(s.charges.length, 2);
  assert.ok(s.charges[0].at < s.charges[1].at && s.charges[0].estStart === false);
  assert.strictEqual(s.useEstCap, null);
  assert.strictEqual(stored({ useEstCap: false }).useEstCap, false);
  const c = logCharge(s.charges, { ...sess(1, 31, 90), kwh: 35.31 });
  assert.deepStrictEqual([c.length, c[1].from, c[1].kwh], [2, 31, 35.31]);
});

test("log charge form starts from the levels around the last charging", () => {
  const now = new Date("2026-11-19T08:00"), at = iso => new Date(iso).getTime();
  const base = { ...clone(DEF), maxSoc: 80 };
  const reading = (iso, pct) => ({ k: "reading", at: at(iso), pct });
  const charge = (a, b) => ({ k: "charge", at: at(a), end: at(b), kwh: 11, chosen: true });
  const history = [reading("2026-11-18T17:30", 61), charge("2026-11-18T22:00", "2026-11-19T01:00"), charge("2026-11-19T01:00", "2026-11-19T02:30"), reading("2026-11-19T07:00", 90)];
  assert.deepStrictEqual(chargeDraft({ ...base, history }, now),
    { at: at("2026-11-19T02:30"), from: 61, to: 90, estStart: false, startAt: at("2026-11-18T17:30"), endAt: at("2026-11-19T07:00") });
  // A reading during a window is neither the start nor the end
  const mid = [history[0], history[1], reading("2026-11-19T00:30", 75), history[2], reading("2026-11-19T02:00", 85), history[3]];
  const m = chargeDraft({ ...base, history: mid }, now);
  assert.deepStrictEqual([m.from, m.to, m.estStart], [61, 90, false]);
  // A "Use" level before it is an estimate; a drive before the next reading means no end reading
  const h2 = [{ k: "level", at: at("2026-11-18T17:30"), pct: 60.6, how: "use" }, history[1], { k: "drive", at: at("2026-11-19T07:30") }, reading("2026-11-19T17:00", 70)];
  const d2 = chargeDraft({ ...base, history: h2 }, now);
  assert.deepStrictEqual([d2.at, d2.from, d2.to, d2.estStart, d2.endAt], [at("2026-11-19T01:00"), 61, 80, true, null]);
  assert.strictEqual(chargeDraft({ ...base, history: [] }, now).to, 80);
});

test("log this charge is asked only when both ends were read from the car", () => {
  const now = new Date("2026-11-19T07:05"), at = iso => new Date(iso).getTime(), t7 = at("2026-11-19T07:00");
  const read = (iso, pct, o = {}) => ({ k: "reading", at: at(iso), pct, ...o });
  const charge = { k: "charge", at: at("2026-11-18T22:00"), end: at("2026-11-19T02:30"), kwh: 33, chosen: true };
  const s = (start, end = read("2026-11-19T07:00", 90), o = {}) => ({ ...clone(DEF), history: [start, charge, end], soc: end.pct, socAt: end.at, readAt: end.at, readSoc: end.pct, ...o });
  const ok = s(read("2026-11-18T17:30", 61));
  assert.deepStrictEqual([chargePrompt(ok, now).from, chargePrompt(ok, now).to], [61, 90]);
  assert.strictEqual(chargePrompt(s({ k: "level", at: at("2026-11-18T17:30"), pct: 61, how: "use" }), now), null);   // estimate
  assert.strictEqual(chargePrompt(s(read("2026-11-18T17:30", 75)), now), null);                                    // 15 points
  assert.strictEqual(chargePrompt(s(read("2026-11-18T17:30", 61), read("2026-11-19T07:00", 90, { cause: "charged-elsewhere" })), now), null);
  assert.strictEqual(chargePrompt({ ...ok, chargeSkip: charge.end }, now), null);
  assert.strictEqual(chargePrompt({ ...ok, charges: [{ at: charge.end, from: 61, to: 90, kwh: 35, estStart: false, preheat: false }] }, now), null);
  assert.strictEqual(chargePrompt({ ...ok, socAt: t7 + 60e3 }, now), null);   // the level has moved on since ("Use")
  assert.strictEqual(stored({ chargeSkip: "x" }).chargeSkip, null);
});

test("a read start: the level is a reading with no drive or charging since", () => {
  const now = new Date("2026-11-18T19:00"), t = new Date("2026-11-18T18:00").getTime();
  const s = { ...clone(DEF), pattern: [0,0,0,0,0,0,0], soc: 40, socAt: t, readAt: t, readSoc: 40 };
  assert.ok(readStart(s, now));
  assert.ok(!readStart({ ...s, socAt: t + 1 }, now));                                       // "Use" or moved forward
  assert.ok(!readStart({ ...s, planned: [[t + 10 * 60e3, t + 40 * 60e3]] }, now));          // charging since
  assert.ok(!readStart({ ...s, errands: [{ at: t + 30 * 60e3, km: 20 }] }, now));           // a drive since
  assert.ok(!readStart({ ...s, readAt: null }, now));
});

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

/* ---------- consumption estimate ---------- */
// Readings after drives in points: no charging in between, one day apart. Capacity 50 kWh (no logged charges).
const cS = (log, o = {}) => ({ ...clone(DEF), battery: 50, socLog: log, ...o });
const st = (i, km, from, to, o = {}) => ({ at: T0 + i * DAYMS, from: T0 + i * DAYMS - 10 * 3600e3, date: null, leg: "day",
  km, predKwh: km * 0.2, chargedKwh: 0, chosenKwh: 0, startKwh: from / 2, actKwh: (from - to) / 2, fromPct: from, readPct: to, ...o });
const SIX = [0, 1, 2, 3, 4, 5].map(i => st(i, 78, 80, 51));   // 29 points for 78 km = 37.2 per 100 km

test("consEstimate: ratio of points to km, blended with the season prior", () => {
  const e = consEstimate(cS(SIX), new Date(T0 + 5 * DAYMS));
  assert.strictEqual(e.prior, 40);                  // 20 kWh/100 km at 50 kWh
  assert.ok(e.rate > 37 && e.rate < 38, e.rate);    // pulled slightly towards 40 by 100 km of prior
  assert.ok(e.active && e.n === 6);
  assert.ok(Math.abs(e.kwh - e.rate / 2) < 1e-9);
  assert.ok(e.pm > 0 && e.pm < 2, e.pm);
});

test("consEstimate: junk, charging and short stretches are left out with a reason", () => {
  const rows = consEstimate(cS([st(0, 39, 30, 30), st(1, 16, 65, 44), st(2, 39, 80, 64, { chargedKwh: 5 }),
    st(3, 39, 70, 55, { cause: "charging" }), st(4, 3, 50, 48), st(5, 39, 60, 60, { actKwh: null, readPct: null })]), new Date(T0)).rows;
  assert.deepStrictEqual(rows.map(r => r.why), ["implausible", "implausible", "charging", "charging", "under 10 km"]);
  assert.deepStrictEqual([rows[1].km, rows[1].pts, rows[1].rate.toFixed(1)], [16, 21, "131.3"]);
});

test("consEstimate: outliers beyond 40% of the median and stretches older than 45 days", () => {
  const old = st(-46, 78, 80, 51), odd = st(6, 78, 80, 80 - 78 * 0.55);
  const e = consEstimate(cS([old, ...SIX.slice(0, 5), odd]), new Date(T0));
  assert.deepStrictEqual(e.rows.map(r => r.why), ["older", null, null, null, null, null, "outlier"]);
  assert.strictEqual(e.n, 5);
  const many = consEstimate(cS([...Array(25)].map((_, i) => st(i, 78, 80, 51))), new Date(T0));
  assert.strictEqual(many.n, 20);
  assert.deepStrictEqual(many.rows.slice(0, 6).map(r => r.why), ["older", "older", "older", "older", "older", null]);
});

test("consEstimate: recent stretches count more", () => {
  const e = consEstimate(cS([st(0, 78, 80, 60), st(28, 78, 80, 40)]), new Date(T0));   // 25.6, then 51.3 per 100 km
  const flat = (20 + 40 + 40) / (78 + 78 + 100) * 100;
  assert.ok(e.rate > flat + 2, `${e.rate} vs ${flat}`);
});

test("consEstimate: fewer than 5 stretches stays inactive unless switched on", () => {
  const three = cS(SIX.slice(0, 3));
  assert.ok(!consEstimate(three, new Date(T0)).active);
  assert.ok(consEstimate({ ...three, useEstCons: true }, new Date(T0)).active);
  assert.ok(!consEstimate(cS(SIX, { useEstCons: false }), new Date(T0)).active);
  const none = consEstimate(cS([]), new Date(T0));
  assert.deepStrictEqual([none.rate, none.n, none.active, none.pm], [40, 0, false, 0]);
  assert.ok(!consEstimate({ ...cS([]), useEstCons: true }, new Date(T0)).active);
});

test("consEstimate: an old entry without levels is converted at the current capacity", () => {
  const old = st(0, 78, 80, 51); delete old.fromPct; delete old.readPct;   // actKwh 14.5 at 50 kWh = 29 points
  assert.strictEqual(stretchPts(old, cS([old])), 29);
  assert.strictEqual(stretchPts({ ...old, actKwh: null }, cS([old])), null);
  assert.strictEqual(consEstimate(cS([old]), new Date(T0)).n, 1);
});

test("consEstimate on the owner's stretches (km, points) lands near 37–39", () => {
  // From the History CSV 2026-10-20..12-11, in order; the junk ones (rising level, 0 points, 21 points on 16 km,
  // readings taken as "at work" before leaving) must be left out
  const R = [[16, -1], [39, 15.57], [46, 17], [39, 30], [39, 15], [25, 9], [3, 2], [39, 17.55], [44, 14], [44, 18], [39, 15], [39, 11], [59, 18],
    [16, 21], [78, 25], [47.5, 13], [54, 24], [39, 16], [78, 30], [55, 27], [30, 28], [50, 15], [50, 27], [39, 12], [39, 20], [39, 0], [17, 9], [101, 42], [78, 29], [78, 26]];
  const LEGS = ["errand", "back", "back", "back", "back", "errand", "errand", "back", "out", "back", "back", "out", "mixed", "errand", "day",
    "out", "mixed", "back", "day", "back", "back", "out", "back", "out", "back", "back", "errand", "day", "day", "day"];
  const e = consEstimate(cS(R.map(([km, p], i) => st(i * 1.75, km, 80, 80 - p, { leg: LEGS[i] })), { battery: 48.2 }), new Date(T0 + 52 * DAYMS));
  assert.ok(e.rate > 36 && e.rate < 40, e.rate);   // 39.1: only 2 plain to-work readings, so f ≈ 0.47 corrects little yet
  assert.ok(e.n >= 15, e.n);
  assert.ok(e.f > 0.42 && e.f < 0.48, e.f);
});

test("an active estimate sets each trip's energy; inactive leaves plans unchanged", () => {
  const day = new Date(T0 + 6 * DAYMS), on = cS(SIX);
  assert.ok(Math.abs(kwhFor(78, day, on) - 78 * consEstimate(on, day).kwh / 100) < 1e-9);
  assert.ok(kwhFor(78, day, on) < 78 * 20 / 100);
  assert.strictEqual(kwhFor(78, day, cS(SIX, { useEstCons: false })), 78 * 20 / 100);
  assert.strictEqual(kwhFor(78, day, cS(SIX.slice(0, 3))), 78 * 20 / 100);   // 3 < 5
  assert.strictEqual(kwhFor(78, day, cS([])), 78 * 20 / 100);
});

test("a trip costs the same points whatever capacity is assumed", () => {
  // 20 stretches at 37.2 per 100 km; the season value (20 kWh/100 km) is 40 points at 50 kWh but 34.5 at 58 kWh,
  // so only its 100 km of prior weight can still tell the two apart
  const log = [...Array(20)].map((_, i) => st(i, 78, 80, 51)), day = new Date(T0 + 20 * DAYMS);
  const pts = s => kwhFor(78, day, s) / capacity(s) * 100;
  const a = pts(cS(log, { battery: 50 })), b = pts(cS(log, { battery: 58 }));
  assert.ok(Math.abs(a - b) < 0.5, `${a} vs ${b}`);
});

test("the planner uses the learned consumption for the next commute", () => {
  const iso = "2026-11-16T21:00", learned = s => { s.battery = 50; s.socLog = SIX; };
  const { P, s } = run(iso, learned), base = run(iso, s => { learned(s); s.useEstCons = false; }).P;
  const ev = P.events.find(e => e.check), ev0 = base.events.find(e => e.check);
  assert.ok(Math.abs(ev0.need - 78 * 20 / 100) < 1e-9);
  assert.ok(Math.abs(ev.need - 78 * consEstimate(s, startOfDay(new Date(ev.t))).rate * 50 / 1e4) < 1e-9, ev.need);
  assert.ok(ev.need < ev0.need - 0.5, `${ev.need} vs ${ev0.need}`);   // 37.7 vs 40 points: 0.9 kWh less
});

test("settingsFrom keeps useEstCons true/false and resets anything else to null", () => {
  assert.strictEqual(stored({ useEstCons: true }).useEstCons, true);
  assert.strictEqual(stored({ useEstCons: false }).useEstCons, false);
  assert.strictEqual(stored({ useEstCons: "x" }).useEstCons, null);
  assert.strictEqual(stored({}).useEstCons, null);
});

test("history keeps the consumption used, rounded to 0.1", () => {
  const s = { ...cS(SIX), soc: 80, socAt: T0 + 6 * DAYMS + 3600e3 }, h = recordHistory(s, new Date(T0 + 8 * DAYMS));
  const d = h.history.find(e => e.k === "drive");
  assert.ok(d && d.cons === Math.round(d.cons * 10) / 10 && d.cons < 20, d && d.cons);
});

test("an old entry takes its levels from the history readings, not today's capacity", () => {
  // Logged at 58 kWh (29 points = 16.82 kWh); capacity is 48 kWh now
  const old = { ...st(0, 78, 80, 51), actKwh: 16.82 }; delete old.fromPct; delete old.readPct;
  const history = [{ k: "reading", at: old.from, pct: 80 }, { k: "reading", at: old.at, pct: 51 }];
  assert.strictEqual(stretchPts(old, cS([old], { battery: 48, history })), 29);
  assert.strictEqual(stretchPts(old, cS([old], { battery: 48, history: history.slice(1) })), 35.04);   // no start: capacity
});

test("an extra drive told with a low reading is counted in that reading's km", () => {
  const s = hist("2026-10-19T06:00"), r = readAt(s, "2026-10-19T18:00", 40);   // 40 points: 78 km + an errand
  const x = tellErrand({ ...s, socLog: r.log, history: r.history }, 20, r.reading.at, new Date("2026-10-19T18:01"));
  assert.strictEqual(x.socLog[0].km, 98);
  assert.ok(x.errands.some(e => e.km === 20));
});

test("a told errand keeps the earlier errands in the reading's km", () => {
  // 15 km errand at 10:00; at 18:00 a low reading; the owner tells another 20 km
  const s = soc("2026-12-12T08:00"); s.readAt = s.socAt; s.readSoc = 80;
  Object.assign(s, setErrand(s, ms("2026-12-12T10:00"), 15, new Date("2026-12-12T10:05")));
  const now = new Date("2026-12-12T18:00");
  s.socLog = logReading([], readingEst(s, now), 50, s, now);
  assert.strictEqual(s.socLog[0].km, 15);
  s.socAt = s.readAt = now.getTime(); s.readSoc = 50;
  const x = tellErrand(s, 20, now.getTime(), new Date("2026-12-12T18:01"));
  assert.strictEqual(x.socLog[0].km, 35);
  assert.strictEqual(tellErrand({ ...s, ...x }, 25, now.getTime(), new Date("2026-12-12T18:02")).socLog[0].km, 40);   // told again: replaces
});

test("a told errand with no reading logged leaves older entries alone", () => {
  const s = soc("2026-12-12T18:00"); s.readAt = s.socAt; s.readSoc = 40;
  s.socLog = [{ at: ms("2026-12-10T18:00"), from: ms("2026-12-10T06:00"), km: 50, predKwh: 10, chargedKwh: 0, startKwh: 40, actKwh: 14 }];
  const x = tellErrand(s, 20, ms("2026-12-12T18:00"), new Date("2026-12-12T18:01"));
  assert.deepStrictEqual(x.socLog, s.socLog);
  assert.ok(x.errands.some(e => e.km === 20));
});

test("a learned rate fades towards the season value and lapses after 45 days without readings", () => {
  const at = d => new Date(T0 + d * DAYMS);   // SIX: newest on day 5, 37.2 points/100 km; prior 40
  const soon = consEstimate(cS(SIX), at(6)), later = consEstimate(cS(SIX), at(35)), gone = consEstimate(cS(SIX), at(51));
  assert.ok(soon.rate < later.rate && later.rate < 40, `${soon.rate} ${later.rate}`);
  assert.ok(!gone.active && gone.n === 0);
  assert.strictEqual(kwhFor(78, at(51), cS(SIX)), 78 * 20 / 100);
});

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

test("split: stays at half until there are plain readings both ways", () => {
  const days = [5, 6, 7, 8, 9].map(i => st(i, 78, 80, 80 - 28.5));
  const e = consEstimate(cS([0, 1, 2, 3, 4].map(BACK).concat(days)), new Date(T0 + 10 * DAYMS));
  assert.deepStrictEqual([e.f, e.nOut, e.nBack], [0.5, 0, 5]);
  assert.strictEqual(consEstimate(cS([0, 1, 2, 3, 4].map(OUT).concat(days)), new Date(T0 + 10 * DAYMS)).f, 0.5);
});

test("split: a stretch left out as an outlier doesn't move it", () => {
  const base = [OUT(0), OUT(1), ...[2, 3, 4, 5].map(BACK), ...[6, 7, 8, 9].map(i => st(i, 78, 80, 80 - 28.5))];
  const day = new Date(T0 + 12 * DAYMS), clean = consEstimate(cS(base), day);
  const e = consEstimate(cS([...base, st(10, 39, 80, 80 - 21.45, { leg: "out" })]), day);   // 55/100 km, read late
  assert.strictEqual(e.rows[10].why, "outlier");
  assert.ok(Math.abs(e.f - clean.f) < 1e-9, `${e.f} vs ${clean.f}`);
  assert.deepStrictEqual([e.nOut, e.nBack], [2, 4]);
  assert.ok(Math.abs(e.rate - clean.rate) < 1e-9);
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

test("split in use: the drive to work costs f of the day, the drive home the rest", () => {
  // Owner-like log: 5 × to work, 5 × home, and 6 whole days so the estimate is active
  const log = [...[0, 1, 2, 3, 4].map(OUT), ...[5, 6, 7, 8, 9].map(BACK), ...[10, 11, 12, 13, 14, 15].map(i => st(i, 78, 80, 51))];
  const s = { ...cS(log), soc: 80, socAt: ms("2026-11-17T06:00"), depart: "07:00", home: "15:00" };
  const day = new Date("2026-11-17T00:00"), f = outShare(day, s), whole = kwhFor(78, day, s);
  assert.ok(f > 0.4 && f < 0.48, f);
  const [out] = drivesDone(s, s.socAt, ms("2026-11-17T12:00"));
  assert.deepStrictEqual([out.leg, out.km], ["out", 39]);
  assert.ok(Math.abs(out.kwh - f * whole) < 1e-9);
  const back = drivesDone({ ...s, socAt: ms("2026-11-17T12:00") }, ms("2026-11-17T12:00"), ms("2026-11-17T16:00"))[0];
  assert.ok(Math.abs(back.kwh - (1 - f) * whole) < 1e-9);
  assert.ok(Math.abs(out.kwh + back.kwh - whole) < 1e-9);   // the day's total is unchanged
  const ret = drivesFor(s, new Date("2026-11-17T12:00"), ms("2026-11-19T00:00")).find(e => e.returning);
  assert.ok(Math.abs(ret.need - (1 - f) * whole) < 1e-9);
});

test("split not in use: half each way when the learned consumption is off", () => {
  const log = [...[0, 1, 2, 3, 4].map(OUT), ...[5, 6, 7, 8, 9].map(BACK), ...[10, 11, 12, 13, 14, 15].map(i => st(i, 78, 80, 51))];
  const s = cS(log, { useEstCons: false });
  assert.strictEqual(outShare(new Date("2026-12-14T00:00"), s), 0.5);
  assert.strictEqual(outShare(new Date("2026-12-14T00:00"), cS([])), 0.5);
});

/* ---------- backup ---------- */
test("backup: round trip keeps everything and marks the backup time", () => {
  const now = new Date("2026-12-11T20:15");
  const s = settingsFrom(JSON.stringify({ kmOneWay: 41, soc: 63, history: [{ k: "reading", at: ms("2026-12-10T08:00"), pct: 60, estPct: 58 }, { k: "drive", at: ms("2026-12-10T17:00"), km: 78 }],
    charges: [{ at: ms("2026-12-09T06:00"), from: 30, to: 80, kwh: 27 }] }));
  const f = backupFile(s, now);
  assert.strictEqual(f.name, "ladeplan-backup-2026-12-11.json");
  const r = readBackup("\n  " + f.text + "\n");
  assert.ok(r.ok, r.why);
  assert.strictEqual(r.exported, now.getTime());
  assert.deepStrictEqual(r.counts, { history: 2, readings: 1, charges: 1 });
  assert.deepStrictEqual([r.s.kmOneWay, r.s.soc, r.s.backupAt], [41, 63, now.getTime()]);
  assert.strictEqual(s.backupAt, null);   // backupFile doesn't change its input
});

test("backup: refuses what isn't a Ladeplan backup, or is from a newer version", () => {
  const bad = "Not a Ladeplan backup.";
  for (const t of ["", "hello", "[]", '{"app":"other","version":1,"data":{}}', '{"app":"ladeplan","version":1,"data":"x"}', '{"app":"ladeplan","version":1}', '{"app":"ladeplan","data":{}}'])
    assert.deepStrictEqual(readBackup(t), { ok: false, why: bad }, t);
  assert.deepStrictEqual(readBackup('{"app":"ladeplan","version":2,"exported":1,"data":{}}'), { ok: false, why: "Made by a newer version of Ladeplan." });
});

test("backup: junk values are cleaned like stored data on load", () => {
  const r = readBackup(JSON.stringify({ app: "ladeplan", version: 1, exported: 1, data: { soc: "abc", kmOneWay: 9999, history: [{ k: "drive" }, { k: "reading", at: 5, pct: 50 }], backupAt: "x" } }));
  assert.ok(r.ok);
  assert.strictEqual(r.s.soc, DEF.soc);
  assert.ok(r.s.kmOneWay < 9999);
  assert.strictEqual(r.s.history.length, 1);
  assert.strictEqual(r.s.backupAt, null);
});

test("backup: note says when, and nudges from 30 days", () => {
  const at = t => ({ ...clone(DEF), backupAt: ms(t) });
  const now = new Date("2026-12-11T00:10");
  assert.strictEqual(backupNote(clone(DEF), now), "No backup yet.");
  assert.strictEqual(backupNote(at("2026-12-11T00:05"), now), "Last backup today.");
  assert.strictEqual(backupNote(at("2026-12-10T23:50"), now), "Last backup yesterday.");
  assert.strictEqual(backupNote(at("2026-12-03T12:00"), now), "Last backup 3 Dec.");
  assert.strictEqual(backupNote(at("2026-11-12T12:00"), now), "Last backup 12 Nov.");
  assert.strictEqual(backupNote(at("2026-11-11T12:00"), now), "Last backup 30 days ago. Save one now?");
});

test("backup: Undo import is offered for a day, and only while nothing new is recorded", () => {
  const at = ms("2026-12-11T10:00"), u = { at, raw: null };
  const s = h => ({ ...clone(DEF), history: h });
  const old = [{ k: "drive", at: ms("2026-12-10T17:00"), km: 78 }];   // backfilled on load: before the import
  assert.strictEqual(undoValid(u, s(old), new Date("2026-12-11T20:00")), true);
  assert.strictEqual(undoValid(u, s(old), new Date("2026-12-12T10:01")), false);           // over a day
  assert.strictEqual(undoValid(u, s([...old, { k: "level", at: at + 60e3, pct: 55 }]), new Date("2026-12-11T12:00")), false);
  assert.strictEqual(undoValid(null, s(old), new Date("2026-12-11T12:00")), false);
  // The app moving a day-old level forward on load isn't something the user added
  assert.strictEqual(undoValid(u, s([...old, { k: "level", at: at + 2e3, pct: 55, how: "roll" }]), new Date("2026-12-11T12:00")), true);
});

/* ---------- statistics ---------- */
const zero = o => { for (const k in o) if (typeof o[k] === "number") o[k] = 0; else if (o[k] && typeof o[k] === "object") zero(o[k]); };
const stS = () => { const s = clone(DEF); zero(s.t); s.chargerKw = 11; s.effPct = 90; return s; };   // total = spot × 1.25
const HR = 3600e3;
// kr(iso) gives the final price for each hour; 0.8 × 1000 DKK/MWh = 1 kr
const priceMap = (from, to, kr) => { const m = new Map(); for (let t = ms(from); t < ms(to); t += HR) m.set(t, kr(new Date(t)) * 800); return m; };
const chg = (a, b, x = {}) => ({ k: "charge", at: ms(a), end: ms(b), kwh: Math.round((ms(b) - ms(a)) / HR * 9.9 * 100) / 100, chosen: false, ...x });
const drv = (at, x = {}) => ({ k: "drive", at: ms(at), dep: ms(at) - 9 * HR, date: at.slice(0, 10), km: 78, kwh: 15.6, cons: 20, src: "schedule", ...x });
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.011, `${a} vs ${b}`);
const charges = h => h.filter(e => e.k === "charge");

test("cost: hours at their own price, partly used hours, against charging on arrival", () => {
  const p = priceMap("2026-12-01T00:00", "2026-12-03T00:00", d => d.getHours() >= 17 ? 3 : d.getHours() === 1 ? 2 : 1);
  const [c] = charges(costHistory([drv("2026-12-01T17:00"), chg("2026-12-02T00:00", "2026-12-02T01:30")], p, stS()));
  near(c.grid, 16.5); near(c.cost, 11 * 1 + 5.5 * 2); near(c.costHome, 16.5 * 3);
});
test("cost: negative prices, and the 25-hour day", () => {
  const neg = priceMap("2026-12-01T00:00", "2026-12-02T00:00", () => -0.5);
  const [n] = charges(costHistory([chg("2026-12-01T12:00", "2026-12-01T13:00")], neg, stS()));
  near(n.cost, -5.5); assert.strictEqual(n.costHome, null);
  const dst = priceMap("2026-10-25T00:00", "2026-10-26T00:00", () => 1);
  const [d] = charges(costHistory([chg("2026-10-25T01:00", "2026-10-25T04:00")], dst, stS()));   // 4 real hours
  near(d.cost, 44);
});
test("cost: arrival after an extra drive, and two sessions after one drive", () => {
  const p = priceMap("2026-12-05T00:00", "2026-12-07T00:00", d => d.getDate() === 5 ? d.getHours() / 10 : 1);
  const h = [drv("2026-12-05T10:00", { src: "errand", dep: null }), chg("2026-12-05T20:00", "2026-12-05T21:00"), chg("2026-12-06T02:00", "2026-12-06T03:00")];
  const c = charges(costHistory(h, p, stS()));
  near(c[0].costHome, 11 * 1.1);   // 11:00–12:00
  near(c[1].costHome, 11 * 1.2);   // continues 12:00–13:00
  const soon = charges(costHistory([h[0], chg("2026-12-05T10:30", "2026-12-05T11:30")], p, stS()))[0];
  near(soon.costHome, soon.cost);  // never later than the session itself
});
test("cost: fixed once stored; missing prices leave it for later", () => {
  const p = priceMap("2026-12-01T00:00", "2026-12-03T00:00", () => 1), s = stS();
  const h = [drv("2026-12-01T17:00"), chg("2026-12-02T00:00", "2026-12-02T01:00")];
  assert.deepStrictEqual(costDays(h).map(d => d.getTime()), [ms("2026-12-01T00:00"), ms("2026-12-02T00:00")]);
  const part = new Map([...p].filter(([t]) => t >= ms("2026-12-02T00:00")));   // the arrival's price is missing
  assert.strictEqual(costHistory(h, part, s), h);
  const done = costHistory(h, p, s);
  assert.deepStrictEqual(costDays(done), []);
  s.t.elafgift = 5; s.effPct = 80;
  assert.strictEqual(costHistory(done, p, s), done);
  assert.strictEqual(h[1].cost, undefined);   // input untouched
});
test("cost: dropped when a session's times change, checked on load, in the CSV", () => {
  const paid = { grid: 22, cost: 22, costHome: 60 };
  const s = { ...stS(), histAt: ms("2026-12-02T02:00"), history: [chg("2026-12-02T00:00", "2026-12-02T02:00", paid)],
    planned: [[ms("2026-12-02T02:00"), ms("2026-12-02T03:00")]] };
  const joined = charges(recordHistory(s, new Date("2026-12-02T04:00")).history);
  assert.strictEqual(joined.length, 1); assert.ok(!("cost" in joined[0]) && !("grid" in joined[0]) && !("costHome" in joined[0]));
  const cut = charges(addCharge({ ...s, planned: [] }, new Date("2026-12-02T03:00"), { start: "00:30", end: "01:00", limit: 80 }).history);
  assert.strictEqual(cut.length, 3); assert.ok(cut.every(e => !("cost" in e)));
  // Charging elsewhere in time leaves the stored cost alone
  const other = charges(addCharge({ ...s, planned: [] }, new Date("2026-12-02T05:00"), { start: "03:00", end: "04:00", limit: 80 }).history);
  assert.strictEqual(other[0].cost, 22);
  const [ok, bad] = stored({ history: [chg("2026-12-01T00:00", "2026-12-01T01:00", { ...paid, costHome: null }), chg("2026-12-02T00:00", "2026-12-02T01:00", { ...paid, cost: "x" })] }).history;
  assert.strictEqual(ok.cost, 22); assert.ok(!("cost" in bad) && !("grid" in bad));
  const csv = historyCsv(s.history).split("\n");
  assert.ok(csv[0].endsWith(",note,grid_kwh,cost_kr,cost_on_arrival_kr")); assert.ok(csv[1].endsWith(",assumed,22,22,60"));
});
test("stats: a month's cost, cost per 100 km and saving", () => {
  const h = [drv("2026-12-01T17:00"), chg("2026-12-02T00:00", "2026-12-02T02:00", { grid: 22, cost: 22, costHome: 60 }),
    chg("2026-12-03T00:00", "2026-12-03T01:00", { grid: 11, cost: 22, costHome: null, chosen: true }), chg("2026-12-04T00:00", "2026-12-04T01:00")];
  const [m, prev] = monthStats(h, new Date("2026-12-27T12:00"));
  assert.strictEqual(m.key, "2026-12"); assert.strictEqual(m.km, 78);
  assert.deepStrictEqual([m.n, m.assumed, m.short, m.noPrice], [2, 1, 0, 1]);
  near(m.grid, 33); near(m.cost, 44); near(m.krPerKwh, 44 / 33); near(m.saved, 38);
  near(m.per100, 44 / 29.7 * 15.6 / 78 * 100);
  assert.deepStrictEqual([prev.key, prev.km, prev.n, prev.krPerKwh, prev.per100, prev.saved], ["2026-11", 0, 0, null, null, null]);
});
test("stats: charging that didn't run fully is left out, back to the reading before", () => {
  const c = { grid: 11, cost: 10, costHome: 30 }, rd = (at, cause) => ({ k: "reading", at: ms(at), pct: 50, ...(cause ? { cause } : {}) });
  const h = [chg("2026-12-01T00:00", "2026-12-01T01:00", c), rd("2026-12-01T08:00"), chg("2026-12-02T00:00", "2026-12-02T01:00", c),
    rd("2026-12-02T08:00", "charging-short"), chg("2026-12-03T00:00", "2026-12-03T01:00", c)];
  const [m] = monthStats(h, new Date("2026-12-27T12:00"));
  assert.deepStrictEqual([m.n, m.short, m.noPrice], [2, 1, 0]); near(m.cost, 20);
});
test("stats: a session belongs to the month it starts in, also over New Year", () => {
  const h = [chg("2026-12-31T23:00", "2027-01-01T02:00", { grid: 33, cost: 30, costHome: null })];
  const [jan, dec] = monthStats(h, new Date("2027-01-01T12:00"));
  assert.deepStrictEqual([jan.key, jan.n, dec.key, dec.n], ["2027-01", 0, "2026-12", 1]);
});

test("cost: a commute corrected to 0 km is no arrival, and correcting it works the comparison out again", () => {
  const p = priceMap("2026-11-30T00:00", "2026-12-03T00:00", d => d.getDate() === 1 ? 5 : d.getDate() === 30 ? 3 : 1), s = stS();
  const h = costHistory([drv("2026-11-30T17:00"), drv("2026-12-01T17:00"), chg("2026-12-02T00:00", "2026-12-02T01:00")], p, s);
  near(charges(h)[0].costHome, 55);
  s.overrides = { "2026-12-01": 0 };
  near(charges(costHistory(correctDrive(h, "2026-12-01", s), p, s))[0].costHome, 33);
  s.overrides = { "2026-12-01": 50 };   // still a drive: the stored cost stays
  assert.strictEqual(charges(correctDrive(h, "2026-12-01", s))[0].cost, 11);
});
test("cost: an extra drive or earlier charging added afterwards works the comparison out again", () => {
  const p = priceMap("2026-12-01T00:00", "2026-12-03T00:00", d => d.getDate() === 1 ? 5 : d.getHours() === 15 ? 2 : 1), now = new Date("2026-12-02T22:30");
  const s = { ...stS(), socAt: ms("2026-12-01T06:00"), readAt: ms("2026-12-01T06:00"), readSoc: 50 };
  s.history = costHistory([drv("2026-12-01T17:00"), chg("2026-12-02T20:00", "2026-12-02T21:00")], p, s);
  near(charges(s.history)[0].costHome, 55);
  const added = setErrand(s, ms("2026-12-02T14:00"), 20, now);
  const h = costHistory(added.history, p, s);
  near(charges(h)[0].costHome, 22);
  const gone = setErrand({ ...s, ...added, history: h }, ms("2026-12-02T14:00"), 0, now);
  near(charges(costHistory(gone.history, p, s))[0].costHome, 55);
  const more = addCharge(s, now, { start: "18:00", end: "19:00", limit: 80 }).history;
  assert.ok(charges(more).every(e => !("cost" in e)));
});
test("history keeps the part of a session that ran before it was interrupted, once", () => {
  const w = (a, b, ...c) => [ms(`2026-10-19T${a}`), ms(`2026-10-19T${b}`), ...c];
  const s = hist("2026-10-18T21:00", s => { s.planned = [w("01:00", "03:00")]; });
  const ch = () => charges(s.history).map(e => [hhmm(e.at), hhmm(e.end), e.chosen]);
  Object.assign(s, recordHistory(s, new Date("2026-10-19T02:00")));
  s.planned = [w("01:00", "02:00"), w("02:00", "03:00", 1)];   // accepted while running
  Object.assign(s, recordHistory(s, new Date("2026-10-19T02:10")));
  Object.assign(s, recordHistory(s, new Date("2026-10-19T04:00")));
  Object.assign(s, recordHistory(s, new Date("2026-10-19T05:00")));
  assert.deepStrictEqual(ch(), [["01:00", "02:00", false], ["02:00", "03:00", true]]);
  // Interrupted and resumed within a second (dragging the level): notePlanned() joins the window again
  Object.assign(s, { history: [], histAt: ms("2026-10-19T02:00"), planned: [w("01:00", "02:00")] });
  Object.assign(s, recordHistory(s, new Date("2026-10-19T02:00:00.500")));
  s.planned = [w("01:00", "03:00")];
  Object.assign(s, recordHistory(s, new Date("2026-10-19T04:00")));
  assert.deepStrictEqual(ch(), [["01:00", "03:00", false]]);
});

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
test("efficiency: a wrong reading doesn't move the to work/home conversion", () => {
  const legs = ["01", "02", "03"].flatMap(d => [er(`2026-12-${d}`, "out", 12, { temp: 10 }), er(`2026-12-${d}`, "back", 16, { temp: 2 })]);
  for (const [leg, pts] of [["back", 30], ["back", 28], ["back", 4], ["out", 28], ["out", 4]]) {
    const e = effStats(eS([...legs, er("2026-12-04", leg, pts, { temp: 5 })]), nowE);
    assert.strictEqual(e.nDrives, 6, `${leg} ${pts}`);
    for (const d of e.dots) close(d.rate, 28 / 78 * 100);
  }
});
test("efficiency: says whether drives to work and home were converted", () => {
  const home = d => er(`2026-12-0${d}`, "back", 16), out = d => er(`2026-12-0${d}`, "out", 12);
  assert.strictEqual(effStats(eS([1, 2, 3].flatMap(d => [home(d), out(d)])), nowE).legs, "converted");
  assert.strictEqual(effStats(eS([home(1), home(2), home(3), out(1), out(2)]), nowE).legs, "raw");
  assert.strictEqual(effStats(eS([er("2026-12-01", "day", 30)]), nowE).legs, null);
});
function dateKeyOf(i) { const d = new Date("2026-10-10T12:00"); d.setDate(d.getDate() + i); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);

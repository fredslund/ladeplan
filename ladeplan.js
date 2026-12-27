// Ladeplan: pure planning logic (no DOM, no storage, no network), shared by index.html and the tests.
// All times are device-local, which is assumed to be Danish time.
/* ---------- settings ---------- */
const H = 3600e3;
const DEF = {
  car: "ID.3",                         // shown in the header only
  soc: 50, kmOneWay: 39, depart: "07:30", home: "17:00",
  pattern: [1,1,1,1,0,0,0],           // Mon..Sun, 1 = commute
  battery: 58, reserve: 10, maxSoc: 80, chargerKw: 11, effPct: 90, cheapFill: 0,
  fillCheap: true,                     // top up to the charge limit in known hours that are cheap vs. recent days
  oneWindowKr: 5,                      // accept up to this many kr extra to charge in one timer window
  cons: { s: 14, h: 17, w: 20 },        // kWh/100 km: summer, shoulder, winter
  seasons: "wwwhhssshhww",             // Jan..Dec
  area: "DK1",
  // Grid tariff: N1 C-customer rates from 1 Jan 2026 (n1.dk), converted from øre incl. VAT to kr excl. VAT
  t: { winter: { night: 0.08784, day: 0.2636, peak: 0.79072 },   // Oct–Mar: 10.98 / 32.95 / 98.84 øre incl. VAT
       summer: { night: 0.08784, day: 0.13176, peak: 0.34264 },  // Apr–Sep: 10.98 / 16.47 / 42.83 øre incl. VAT
       energinet: 0.14, elafgift: 0.008, supplier: 0.05 },
  overrides: {},                       // "YYYY-MM-DD" -> round-trip km
  socAt: null,                         // ms when soc was last set (by a reading, "Use" or moved forward by rollLevel())
  readAt: null, readSoc: null,         // the last reading of the car (slider moved), for the consumption log
  planned: [],                         // [start,end] ms of charging windows shown since then (assumed done)
  errands: [],                         // { at, km }: drives outside the commute ("Extra drive"), see setErrand()
  socLog: [],                          // readings after drives, for tuning consumption later
  history: [], histAt: null,           // what happened (drives, charging, readings, level set), see recordHistory()
  charges: [],                         // logged charging sessions { at, from, to, kwh, estStart, preheat }, see capEstimate()
  useEstCap: null,                     // use the estimated capacity: null = once 3+ sessions with a read start, or true/false
  backupAt: null,                      // when a backup was last saved (ms), for the reminder in Settings
  useEstCons: null,                    // use the consumption learned from readings: null = once 5+ drives, or true/false
  chargeSkip: null,                    // end (ms) of the charge whose "Log this charge?" was skipped, see chargePrompt()
  commit: null                         // session choice: { kind: plan|manual|adhoc|none, until, windows, limit, at }
};
const STORE = "ladeplan.v1";
const LOG_MAX = 400;
const HIST_DAYS = 120;
const HIST_KINDS = ["drive","charge","reading","level"];
const CAR_MAX = 24;
const CHARGES_MAX = 200;
// Allowed range per numeric setting; out-of-range values are clamped, non-numbers fall back to the default.
const LIMITS = {
  soc:[0,100], kmOneWay:[0,500], battery:[10,200], reserve:[0,50], maxSoc:[50,100], chargerKw:[1,22], effPct:[50,100], cheapFill:[0,5], oneWindowKr:[0,50],
  "cons.s":[5,50], "cons.h":[5,50], "cons.w":[5,50],
  "t.winter.night":[0,5], "t.winter.day":[0,5], "t.winter.peak":[0,5], "t.summer.night":[0,5], "t.summer.day":[0,5], "t.summer.peak":[0,5], "t.energinet":[0,5], "t.elafgift":[0,5], "t.supplier":[-1,5]
};
function clone(o){ return JSON.parse(JSON.stringify(o)); }
function getPath(o,p){ return p.split(".").reduce((a,k)=>a[k], o); }
function setPath(o,p,v){ const ks=p.split("."); const last=ks.pop(); ks.reduce((a,k)=>a[k], o)[last]=v; }
function clampSetting(k, v){
  const [lo,hi]=LIMITS[k];
  return typeof v==="number" && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : getPath(DEF,k);
}
// Earlier default grid tariffs (rough estimates); a season still set to one of these was never edited.
const OLD_GRID_DEFAULTS = [{ night: 0.15, day: 0.30, peak: 0.70 }, { night: 0.10, day: 0.15, peak: 0.35 }];
// Before seasonal tariffs, t had flat night/day/peak; keep them for both seasons so nothing changes.
function migrateTariffs(t){
  if (t.night!=null || t.day!=null || t.peak!=null){
    const flat={ night:t.night, day:t.day, peak:t.peak };
    t.winter=Object.assign({}, t.winter, flat); t.summer=Object.assign({}, t.summer, flat);
    delete t.night; delete t.day; delete t.peak;
  }
  t.winter=Object.assign(clone(DEF.t.winter), t.winter); t.summer=Object.assign(clone(DEF.t.summer), t.summer);
  for (const k of ["winter","summer"]){
    const g=t[k];
    if (OLD_GRID_DEFAULTS.some(o=>o.night===g.night && o.day===g.day && o.peak===g.peak)) t[k]=clone(DEF.t[k]);
  }
  return t;
}
// Settings from the stored JSON string (or null); pure, so the page reads storage and the tests don't need to.
function settingsFrom(raw){
  let s = clone(DEF);
  try { if (raw){ const p = JSON.parse(raw); s = Object.assign(s, p); s.t = migrateTariffs(Object.assign(clone(DEF.t), p.t || {})); s.cons = Object.assign(clone(DEF.cons), p.cons || {}); delete s.kwhPer100; if (!/^[shw]{12}$/.test(s.seasons)) s.seasons = DEF.seasons; } } catch(e){}
  for (const k in LIMITS) setPath(s, k, clampSetting(k, getPath(s,k)));
  s.car = typeof s.car==="string" ? s.car.trim().slice(0, CAR_MAX) : DEF.car;
  if (!["DK1","DK2"].includes(s.area)) s.area = DEF.area;
  if (typeof s.fillCheap!=="boolean") s.fillCheap = DEF.fillCheap;
  const num=Number.isFinite;
  if (!num(s.socAt)) s.socAt=null;
  // Before readAt existed, every level set counted as a reading
  if (!num(s.readAt) || !num(s.readSoc)){ s.readAt=s.socAt; s.readSoc=s.socAt==null ? null : s.soc; }
  else s.readSoc=Math.min(100, Math.max(0, s.readSoc));
  const win=w=>Array.isArray(w) && num(w[0]) && num(w[1]) && w[0]<w[1];
  s.planned=Array.isArray(s.planned) ? s.planned.filter(w=>win(w) && (w.length===2 || (w.length===3 && w[2]===1))) : [];
  s.errands=Array.isArray(s.errands) ? s.errands.filter(e=>e && num(e.at) && num(e.km) && e.km>0).slice(-50) : [];
  const c=s.commit;
  s.commit = c && ["plan","manual","adhoc","none"].includes(c.kind) && num(c.until) && num(c.at) && Array.isArray(c.windows)
    && c.windows.every(w=>win(w) && w.length===2) && (c.kind==="none" || (num(c.limit) && c.limit>=50 && c.limit<=100))
    ? { kind:c.kind, until:c.until, windows:c.windows, limit:c.kind==="none" ? null : c.limit, at:c.at } : null;
  s.history=Array.isArray(s.history) ? s.history.filter(e=>e && HIST_KINDS.includes(e.k) && num(e.at)).slice(-2000)
    .map(e=>(e.cost!=null || e.grid!=null || e.costHome!=null) && !(num(e.grid) && num(e.cost) && (e.costHome===null || num(e.costHome))) ? noCost(e) : e) : [];
  if (!num(s.histAt)) s.histAt=null;
  s.socLog=Array.isArray(s.socLog) ? s.socLog.filter(e=>e && num(e.at) && num(e.from) && num(e.km) && num(e.predKwh) && num(e.startKwh)).slice(-LOG_MAX) : [];
  const pctOk=v=>num(v) && v>=0 && v<=100;
  s.charges=Array.isArray(s.charges) ? s.charges.filter(e=>e && num(e.at) && pctOk(e.from) && pctOk(e.to) && num(e.kwh) && e.kwh>0 && e.kwh<=200)
    .map(e=>({ at:e.at, from:e.from, to:e.to, kwh:e.kwh, estStart:e.estStart===true, preheat:e.preheat===true })).sort((a,b)=>a.at-b.at).slice(-CHARGES_MAX) : [];
  if (typeof s.useEstCap!=="boolean") s.useEstCap=null;
  if (typeof s.useEstCons!=="boolean") s.useEstCons=null;
  if (!num(s.backupAt)) s.backupAt=null;
  if (!num(s.chargeSkip)) s.chargeSkip=null;
  return s;
}

/* ---------- time helpers (device local time = Danish time) ---------- */
const pad = n => String(n).padStart(2,"0");
const dateKey = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const DOW = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];
const shortDay = (t, now) => dateKey(new Date(t))===dateKey(now) ? "Today" : DOW[new Date(t).getDay()];
const monIdx = d => (d.getDay()+6)%7;
function atTime(day, hhmm){ const [h,m]=hhmm.split(":").map(Number); const d=new Date(day); d.setHours(h,m,0,0); return d; }
function startOfDay(d){ const x=new Date(d); x.setHours(0,0,0,0); return x; }
function addDays(d,n){ const x=new Date(d); x.setDate(x.getDate()+n); return x; }
// Car and wallbox timers take 5-minute steps: starts round down, ends round up, so there's never less charging
// time than planned. 1 s of slack absorbs float noise from the duration arithmetic.
const round5 = (t, up) => { const m=5*60e3; return up ? Math.ceil((t-1000)/m)*m : Math.floor((t+1000)/m)*m; };
const hm5 = (t, up) => hhmm(round5(t, up));
const hhmm = t => { const d=new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
function dayLabel(t, now){
  const d0=startOfDay(now).getTime(), d=startOfDay(new Date(t)).getTime();
  const diff=Math.round((d-d0)/864e5);
  return diff===0?"Today":diff===1?"Tomorrow":DOW[new Date(t).getDay()];
}

/* ---------- consumption ---------- */
const SEASON = { s:"Summer", h:"Shoulder", w:"Winter" };
// kWh/100 km for a drive on `day`: the consumption learned from readings when it's in use (consEstimate()),
// else the season value
function consFor(day, s){
  if (s.socLog && s.socLog.length){ const e=consEstimate(s, day); if (e.active) return e.kwh; }
  return s.cons[s.seasons[new Date(day).getMonth()]];
}

// Share of a commute day's energy on the way to work for a drive on `day`: the learned split while the learned
// consumption is in use (consEstimate()), else half
function outShare(day, s){
  if (!s.socLog || !s.socLog.length) return 0.5;
  const e=consEstimate(s, day);
  return e.active ? e.f : 0.5;
}
/* ---------- battery capacity from logged charging ---------- */
// The wallbox's kWh over the points the battery gained gives grid kWh per point, k = capacity / (100 × efficiency).
// Capacity and efficiency can't be told apart from it, so the efficiency setting stays and capacity = 100 × k × eff.
// That makes charging exact (grid kWh = points × k) whatever the split; trips use the capacity, so if a drop is
// really efficiency (winter), trips are predicted slightly high, which errs on the safe side.
// Valid sessions: 20+ points, not pre-heated while plugged in. The last CAP_N of them within CAP_DAYS of the
// newest; with 4+, any more than 10% from the median k is left out. A start % that was an estimate counts half
// and isn't counted towards the 3 needed to use the estimate by default.
const CAP_MIN = 20, CAP_N = 10, CAP_DAYS = 60, CAP_OUT = 0.10, CAP_AUTO = 3;
function capEstimate(s){
  const eff=s.effPct/100, charges=s.charges || [];
  const rows=charges.map(e=>{ const d=e.to-e.from, k=d>0 ? e.kwh/d : null;
    return { ...e, d, k, B:k==null ? null : 100*k*eff, why:d<CAP_MIN ? "under 20 points" : e.preheat ? "pre-heated" : null }; });
  const valid=rows.filter(r=>!r.why), newest=valid.length ? valid[valid.length-1].at : 0;
  for (const [i,r] of valid.entries()) if (i<valid.length-CAP_N || r.at<newest-CAP_DAYS*DAY) r.why="older";
  let used=valid.filter(r=>!r.why);
  if (used.length>=4){
    const ks=used.map(r=>r.k).sort((a,b)=>a-b), m=ks.length/2, med=ks.length%2 ? ks[Math.floor(m)] : (ks[m-1]+ks[m])/2;
    for (const r of used) if (Math.abs(r.k/med-1)>CAP_OUT) r.why="outlier";
    used=used.filter(r=>!r.why);
  }
  const nRead=used.filter(r=>!r.estStart).length;
  const active=s.useEstCap===true ? used.length>0 : s.useEstCap===null && nRead>=CAP_AUTO;
  if (!used.length) return { k:null, B:null, pm:null, n:0, nRead:0, active:false, rows };
  // Ratio estimator: large charges weigh more, which suits ±1 point of display rounding per session
  const w=r=>r.estStart ? 0.5 : 1, D=used.reduce((a,r)=>a+w(r)*r.d, 0);
  const k=used.reduce((a,r)=>a+w(r)*r.kwh, 0)/D;
  // Uncertainty: ±1 point per session (±3 with an estimated start), plus the spread between sessions (n ≥ 2)
  const round=k*Math.sqrt(used.reduce((a,r)=>a+(w(r)*(r.estStart ? 3 : 1))**2, 0))/D;
  const n=used.length, spread=n<2 ? 0 : Math.sqrt(used.reduce((a,r)=>a+(w(r)*(r.kwh-k*r.d))**2, 0)*n/(n-1))/D;
  const sd=Math.sqrt(round*round+spread*spread);
  return { k, B:100*k*eff, pm:100*sd*eff, n, nRead, active, rows };
}
// Usable battery (kWh) the app works with: the estimate when it's in use, else the setting
function capacity(s){
  if (!s.charges || !s.charges.length) return s.battery;
  const e=capEstimate(s);
  return e.active ? e.B : s.battery;
}
/* ---------- consumption learned from readings ---------- */
// Readings after drives (socLog) give battery points used over known km. Learning points per 100 km, not kWh, keeps
// it apart from the capacity estimate: a trip then costs the points the car really used whatever capacity is assumed.
// Usable stretch: a reading with no charging in between (assumed, chosen, or explained as charging), 10+ km, and
// 15–60 points/100 km (junk such as a rising level or a reading taken before leaving falls outside). The last
// CONS_N of them within CONS_DAYS of the newest; with 5+, any more than 40% from the median rate is left out.
// Window and weights count back from `day` (or the newest stretch, if later), so without new readings the
// learned rate fades towards the season value (weights halve every CONS_HALF days, the season value for `day` counts
// as CONS_PRIOR_KM of driving) and lapses after CONS_DAYS.
// The drive to work and the drive home differ (route, a cold start): f, the share of a commute day's points spent on
// the way to work, is learned from plain days' "out" and "back" stretches (leg km = the one-way distance; an
// override day often has its extra km on one side). Each side is a ratio estimator starting from SPLIT_PRIOR
// stretches of the one-way km at the season value, so f starts at 0.5; clamped to SPLIT_MIN..SPLIT_MAX. "out" and
// "back" stretches then count as whole-day equivalents (× 0.5/f, × 0.5/(1−f)), so reading more often at one end
// doesn't bias the rate.
const SPLIT_PRIOR = 2, SPLIT_MIN = 0.3, SPLIT_MAX = 0.7;
const CONS_MIN_KM = 10, CONS_LO = 15, CONS_HI = 60, CONS_N = 20, CONS_DAYS = 45, CONS_HALF = 14, CONS_OUT = 0.40, CONS_PRIOR_KM = 100, CONS_AUTO = 5;
// Points used over a socLog entry: from the stored levels; for entries from before they were stored, from the
// history readings at its start and end (the car's own %), else its kWh at the current capacity (which may differ
// from the capacity it was logged at). null without a reading.
function stretchPts(e, s){
  if (e.actKwh==null) return null;
  if (Number.isFinite(e.fromPct) && Number.isFinite(e.readPct)) return r2(e.fromPct-e.readPct);
  const pctAt=t=>(s.history || []).find(h=>h.k==="reading" && h.at===t)?.pct;
  const a=pctAt(e.from), b=pctAt(e.at);
  return Number.isFinite(a) && Number.isFinite(b) ? r2(a-b) : r2(e.actKwh/capacity(s)*100);
}
// Why a socLog entry with a reading can't teach consumption, or null if it can. toDay: factor from the entry's rate
// to a whole day's, for the plausible band
function stretchWhy(e, s, toDay=1){
  if (!(Number.isFinite(e.chargedKwh) && e.chargedKwh<=0.05) || e.cause==="charging") return "charging";
  if (!(e.km>=CONS_MIN_KM)) return "under 10 km";
  const rate=stretchPts(e, s)/e.km*100*toDay;
  return rate>=CONS_LO && rate<=CONS_HI ? null : "implausible";
}
// { rate, prior, pm, n, active, kwh, f, nOut, nBack, rows }: points/100 km blended with the season value for `day`
// (Date or ms), its ± (points/100 km), stretches used, whether trips use it (s.useEstCons: null = once CONS_AUTO),
// kWh/100 km at the capacity, the out/back split and the plain stretches it's learned from each way, and one row per
// reading { at, km, pts, rate, dayRate, leg, why } (dayRate: as a whole-day equivalent).
function consEstimate(s, day){
  const B=capacity(s), prior=s.cons[s.seasons[new Date(day).getMonth()]]/B*100;
  const rows=(s.socLog || []).filter(e=>e.actKwh!=null).map(e=>{ const pts=stretchPts(e, s);
    return { at:e.at, km:e.km, pts, rate:e.km>0 ? pts/e.km*100 : null, leg:e.leg, why:stretchWhy(e, s) }; });
  const valid=rows.filter(r=>!r.why), ref=Math.max(new Date(day).getTime(), valid.length ? valid[valid.length-1].at : 0);
  for (const [i,r] of valid.entries()) if (i<valid.length-CONS_N || r.at<ref-CONS_DAYS*DAY) r.why="older";
  let used=valid.filter(r=>!r.why);
  const w=r=>0.5**((ref-r.at)/DAY/CONS_HALF);
  // The out/back split from plain days, then each stretch's points as a whole-day equivalent
  const plain=leg=>used.filter(r=>r.leg===leg && Math.abs(r.km-s.kmOneWay)<0.5), pk=SPLIT_PRIOR*s.kmOneWay;
  const side=rs=>(rs.reduce((a,r)=>a+w(r)*r.pts, 0)+prior*pk/100)/(rs.reduce((a,r)=>a+w(r)*r.km, 0)+pk);
  // Half until there are plain stretches both ways (one side alone would only be compared with the season value)
  const learnSplit=()=>{ const outs=plain("out"), backs=plain("back");
    const f=outs.length && backs.length ? Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, side(outs)/(side(outs)+side(backs)))) : 0.5;
    for (const r of rows){
      const k=r.leg==="out" ? 0.5/f : r.leg==="back" ? 0.5/(1-f) : 1;
      r.dayPts=r.pts==null ? null : r.pts*k; r.dayRate=r.rate==null ? null : r.rate*k;
    }
    return { f, nOut:outs.length, nBack:backs.length };
  };
  let split=learnSplit();
  if (used.length>=5){
    const rs=used.map(r=>r.dayRate).sort((a,b)=>a-b), m=rs.length/2, med=rs.length%2 ? rs[Math.floor(m)] : (rs[m-1]+rs[m])/2;
    for (const r of used) if (Math.abs(r.dayRate/med-1)>CONS_OUT) r.why="outlier";
    // Learn the split again without the outliers (no second outlier pass)
    if (used.some(r=>r.why)){ used=used.filter(r=>!r.why); split=learnSplit(); }
  }
  const n=used.length, active=n>0 && (s.useEstCons===true || (s.useEstCons==null && n>=CONS_AUTO));
  if (!n) return { rate:prior, prior, pm:0, n:0, active:false, kwh:prior*B/100, ...split, rows };
  const D=used.reduce((a,r)=>a+w(r)*r.km, 0)+CONS_PRIOR_KM;
  const rate=(used.reduce((a,r)=>a+w(r)*r.dayPts, 0)+prior*CONS_PRIOR_KM/100)/D*100;
  // ±1 point per stretch from the display's rounding, plus the spread between stretches (n ≥ 2)
  const round=Math.sqrt(used.reduce((a,r)=>a+w(r)**2, 0))/D*100;
  const spread=n<2 ? 0 : Math.sqrt(used.reduce((a,r)=>a+(w(r)*(r.dayPts-rate*r.km/100))**2, 0)*n/(n-1))/D*100;
  return { rate, prior, pm:Math.sqrt(round*round+spread*spread), n, active, kwh:rate*B/100, ...split, rows };
}
// Add a logged charging session (at: when it ended), or replace the one at the same time; at most CHARGES_MAX
function logCharge(charges, e){
  return [...charges.filter(c=>c.at!==e.at), e].sort((a,b)=>a.at-b.at).slice(-CHARGES_MAX);
}
// Form values for logging the last charging in the history: { at, from, to, estStart, startAt, endAt } (from may be
// null). The session is the last run of charge entries, with any level set during a window inside it. Start % is the
// level set just before it (an estimate unless it was a reading), end % the first reading after it ended (before any
// drive), else the charge limit; startAt/endAt are those entries' times, or null. With no charging: the level now.
function chargeDraft(s, now){
  const h=s.history, li=h.findLastIndex(e=>e.k==="charge"), lim=s.commit && s.commit.limit!=null ? s.commit.limit : s.maxSoc;
  if (li<0) return { at:now.getTime(), from:Math.round(s.soc), to:lim, estStart:s.readAt!==s.socAt, startAt:null, endAt:null };
  const inside=(e,j)=>h.some((c,x)=>x<j && c.k==="charge" && c.end>e.at);
  let j=li-1; while (j>=0 && (h[j].k==="charge" || (h[j].k!=="drive" && inside(h[j],j)))) j--;
  const set=j>=0 && (h[j].k==="reading" || h[j].k==="level") ? h[j] : null;
  const next=h.slice(li+1).find(e=>e.k!=="level" && !(e.k==="reading" && e.at<h[li].end)), after=next && next.k==="reading" ? next : null;
  return { at:h[li].end, from:set ? Math.round(set.pct) : null, to:after ? Math.round(after.pct) : lim, estStart:!set || set.k!=="reading",
    startAt:set ? set.at : null, endAt:after ? after.at : null };
}
// The charge to ask the wallbox's kWh for, right after the reading that ended it (that reading is still the level):
// its start must be a reading too (slider or "Car shows"), not an estimate, it gained CAP_MIN+ points, the reading
// wasn't explained as charged elsewhere, and it isn't logged or skipped (s.chargeSkip). Else null.
function chargePrompt(s, now){
  if (!s.history.some(e=>e.k==="charge")) return null;
  const d=chargeDraft(s, now), end=s.history.find(e=>e.k==="reading" && e.at===d.endAt);
  return end && d.endAt===s.readAt && s.socAt===s.readAt && !d.estStart && d.to-d.from>=CAP_MIN && end.cause!=="charged-elsewhere"
    && !s.charges.some(c=>c.at===d.at) && s.chargeSkip!==d.at ? d : null;
}
// Whether the level now is a reading of the car with no drive or charging since, so charging from now on would
// have a start read from the car
function readStart(s, now){
  if (s.readAt==null || s.socAt!==s.readAt) return false;
  const e=levelEst(s, now);
  return !e || (!e.trips.length && e.chargedKwh<0.05);
}

/* ---------- prices ---------- */
const isTariffWinter = t => { const m=new Date(t).getMonth(); return m>=9 || m<=2; };   // Oct–Mar
function tariff(t, s){
  const d=new Date(t), h=d.getHours(), g=isTariffWinter(t) ? s.t.winter : s.t.summer;
  return h<6 ? g.night : (h>=17 && h<21) ? g.peak : g.day;
}
// Final price per kWh split into its parts, each incl. 25% VAT, in kr/kWh. fees = everything except spot.
function priceParts(spotMWh, t, s){
  const v=1.25, p={ spot:spotMWh/1000*v, grid:tariff(t,s)*v, energinet:s.t.energinet*v, elafgift:s.t.elafgift*v, supplier:s.t.supplier*v };
  p.fees=p.grid+p.energinet+p.elafgift+p.supplier; p.total=p.spot+p.fees;
  return p;
}
function totalPrice(spotMWh, t, s){ return priceParts(spotMWh,t,s).total; }

/* ---------- forecast model ---------- */
const wpow = ws => Math.min(1, Math.max(0, (ws-3)/9));   // rough wind-turbine output curve, 0..1
function features(t, w){
  const d=new Date(t), h=d.getHours(), dow=d.getDay();
  const f=[1, w.wind, w.wind*w.wind, w.solar, w.temp, (dow===0||dow===6)?1:0];
  for (let i=1;i<24;i++) f.push(h===i?1:0);
  return f;
}
function solve(A,b){
  const n=b.length, M=A.map((r,i)=>[...r,b[i]]);
  for (let c=0;c<n;c++){
    let p=c; for (let r=c+1;r<n;r++) if (Math.abs(M[r][c])>Math.abs(M[p][c])) p=r;
    [M[c],M[p]]=[M[p],M[c]];
    const piv=M[c][c]||1e-12;
    for (let r=0;r<n;r++){ if(r===c) continue; const f=M[r][c]/piv; if(!f) continue; for (let k=c;k<=n;k++) M[r][k]-=f*M[c][k]; }
  }
  return M.map((r,i)=>r[n]/(r[i]||1e-12));
}
function fitModel(rows, nowMs){
  // rows: [{t, x:[...], y}] ; recency-weighted ridge regression
  const p=rows[0].x.length, A=Array.from({length:p},()=>new Array(p).fill(0)), b=new Array(p).fill(0);
  const halfLife=7*24*H;
  for (const r of rows){
    const w=Math.pow(0.5,(nowMs-r.t)/halfLife);
    for (let i=0;i<p;i++){ b[i]+=w*r.x[i]*r.y; for (let j=0;j<p;j++) A[i][j]+=w*r.x[i]*r.x[j]; }
  }
  for (let i=1;i<p;i++) A[i][i]+=2;    // light ridge, intercept free
  const beta=solve(A,b);
  const pred=x=>x.reduce((a,v,i)=>a+v*beta[i],0);
  let se=0, ae=0, n=0;
  for (const r of rows){ if (nowMs-r.t>7*24*H) continue; const e=r.y-pred(r.x); se+=e*e; ae+=Math.abs(e); n++; }
  return { pred, sigma: Math.sqrt(se/Math.max(1,n)), mae: ae/Math.max(1,n), n: rows.length };
}

/* ---------- data fetch ---------- */
// One file per day from elprisenligenu.dk: [{DKK_per_kWh, time_start:"…+02:00"}], spot excl. VAT.
// Returns Map(UTC hour ms -> DKK/MWh); sub-hourly records are averaged.
function parsePrices(days){
  const acc=new Map();
  for (const recs of days) for (const rec of recs||[]){
    if (rec.DKK_per_kWh==null) continue;
    const t=Math.floor(Date.parse(rec.time_start)/H)*H;
    if (!isFinite(t)) continue;
    const a=acc.get(t)||[0,0]; a[0]+=rec.DKK_per_kWh*1000; a[1]++; acc.set(t,a);
  }
  const m=new Map(); for (const [t,[s,n]] of acc) m.set(t,s/n); return m;
}
function demoData(now){
  const prices=new Map(), weather=new Map();
  const t0=Math.floor(addDays(now,-22).getTime()/H)*H, t1=startOfDay(addDays(now,3)).getTime();
  const cut = now.getHours()>=13 ? startOfDay(addDays(now,2)).getTime() : startOfDay(addDays(now,1)).getTime();
  let seed=7; const rnd=()=>{ seed=(seed*16807)%2147483647; return seed/2147483647-0.5; };
  for (let t=t0;t<t1;t+=H){
    const d=new Date(t), h=d.getHours();
    const wind=Math.min(1,Math.max(0,0.5+0.45*Math.sin(t/(H*29))+0.2*Math.sin(t/(H*71))));
    const solar=Math.max(0,Math.sin((h-7)/10*Math.PI))*0.35;
    const temp=0.9+0.3*Math.sin(t/(H*120));
    weather.set(t,{wind,solar,temp});
    const prof=[-.15,-.2,-.22,-.22,-.18,-.05,.15,.3,.25,.1,0,-.05,-.08,-.05,0,.08,.2,.35,.4,.3,.15,.05,-.02,-.1][h];
    const wk=(d.getDay()===0||d.getDay()===6)?-120:0;
    if (t<cut) prices.set(t, Math.max(-50, 1050 - 950*wind - 500*solar + 600*prof + wk + 80*rnd()));
  }
  return {prices, weather};
}

/* ---------- build hours and plan ---------- */
function buildHours(prices, weather, s, now){
  const nowMs=now.getTime();
  const rows=[];
  for (const [t,y] of prices){ const w=weather.get(t); if (w) rows.push({t, x:features(t,w), y}); }
  const model = rows.length>200 ? fitModel(rows, nowMs) : null;
  const startH=Math.floor(nowMs/H)*H;
  const end=startOfDay(addDays(now,3)).getTime();
  const hours=[];
  for (let t=startH;t<end;t+=H){
    let spot=prices.get(t), fc=false, sig=0;
    if (spot==null){
      const w=weather.get(t); if(!w || !model) continue;
      spot=model.pred(features(t,w)); fc=true;
      sig=model.sigma*Math.min(1.6, 1+(t-startH)/(72*H));   // uncertainty grows with lead time
    }
    const parts=priceParts(spot,t,s);
    hours.push({ t, spot, fc, parts, price: parts.total, sigma: sig/1000*1.25 });
  }
  return { hours, model };
}

// Round-trip km from the weekly pattern alone (0 = car home all day)
function patternKm(day, s){ return s.pattern[monIdx(day)] ? 2*s.kmOneWay : 0; }
// Round-trip km on a date: per-date override, else the weekly pattern (0 = car home all day)
function kmOn(day, s){ const key=dateKey(day); return s.overrides[key]!=null ? s.overrides[key] : patternKm(day, s); }
// The commute on a date: round-trip km, departure and return (ms). The car is away between dep and back if km>0.
function commuteOn(day, s){ return { key:dateKey(day), km:kmOn(day, s), dep:atTime(day,s.depart).getTime(), back:atTime(day,s.home).getTime() }; }
// Energy for km driven on a date, at that date's season consumption
const kwhFor = (km, day, s) => km*consFor(day, s)/100;

function drivesFor(s, now, horizonEnd){
  const ev=[];
  for (let i=0;i<4;i++){
    const day=addDays(startOfDay(now),i), {key, km, dep, back}=commuteOn(day, s);
    if (km<=0 || dep>=horizonEnd) continue;
    if (dep>now.getTime()) ev.push({t:dep, back, km, need:kwhFor(km,day,s), key, check:true});
    else if (back>now.getTime()) ev.push({t:back, back, km:km/2, need:kwhFor(km,day,s)*(1-outShare(day, s)), key, check:false, returning:true});
  }
  // Errands later today or on a later day: a drive at that moment that must also keep the reserve. Only the hour it
  // starts in counts as away (back just after t), which also keeps charging from being moved across it.
  for (const e of s.errands) if (e.at>now.getTime() && e.at<horizonEnd)
    ev.push({t:e.at, back:e.at+60e3, km:e.km, need:kwhFor(e.km,new Date(e.at),s), key:dateKey(new Date(e.at)), check:true, errand:true});
  return ev;
}

// fillBelow (kr/kWh, from cheapLimit()): also top up to the charge limit in known-price hours below it.
function plan(hours, s, now, fillBelow=null){
  const nowMs=now.getTime(), B=capacity(s), eff=s.effPct/100;
  // Start from the level now: the level set, plus charging planned and drives made since (levelEst())
  const est=levelEst(s, now), res=B*s.reserve/100, soc0=est ? est.kwh : B*s.soc/100;
  const end = hours.length ? hours[hours.length-1].t+H : nowMs;
  const events=drivesFor(s, now, end).sort((a,b)=>a.t-b.t);
  // Energy that must be charged before the next departure to keep the reserve, whatever the price.
  const nextDrive=events.find(e=>e.check);
  let mustKwh=0, noChargeLvl=null;
  if (nextDrive){
    let used=0; for (const e of events){ used+=e.need; if (e===nextDrive) break; }
    noChargeLvl=soc0-used; mustKwh=Math.max(0, res-noChargeLvl);
  }
  const away=(t0,t1)=>events.some(e=>{ const dep=e.returning?nowMs:e.t; return t0<e.back && t1>dep; });
  const slots=hours.map(h=>{
    const st=Math.max(h.t,nowMs), frac=(h.t+H-st)/H;
    return {...h, home:!away(h.t,h.t+H), capK:s.chargerKw*eff*frac, charge:0, rank:h.price+(h.fc?0.5*h.sigma:0)};
  });
  // A session the user chose (s.commit) is fixed until the car leaves: those slots get the chosen windows'
  // energy, stopped at the chosen limit, and the planner doesn't touch them. A deficit before then stays short.
  const commit = s.commit && s.commit.until>nowMs ? s.commit : null;
  if (commit){
    const kw=s.chargerKw*eff, cap=commit.limit!=null ? B*commit.limit/100 : B;
    let lvl=soc0, ei=0;
    for (const sl of slots){
      if (sl.t>=commit.until) break;
      while (ei<events.length && events[ei].t<=sl.t){ lvl-=events[ei].need; ei++; }
      sl.locked=true;
      const a=Math.max(sl.t,nowMs), b=sl.t+H;
      let dur=0, x=null;
      for (const [w0,w1] of commit.windows){ const o0=Math.max(a,w0), o1=Math.min(b,w1); if (o1>o0){ dur+=o1-o0; if (x==null) x=o0; } }
      const amt=sl.home ? Math.min(dur/H*kw, Math.max(0, cap-lvl)) : 0;
      if (amt>0.01){ sl.charge=amt; sl.at=[x, x+amt/kw*H]; lvl+=amt; }
    }
  }
  const free=i=>slots[i].home && !slots[i].locked;
  function sim(){
    let lvl=soc0, ei=0; const after=[], before=[];
    for (let i=0;i<slots.length;i++){
      while (ei<events.length && events[ei].t<=slots[i].t){ before[ei]=lvl; lvl-=events[ei].need; ei++; }
      lvl+=slots[i].charge; after[i]=lvl;
    }
    while (ei<events.length){ before[ei]=lvl; lvl-=events[ei].need; ei++; }
    return {after, before, endLvl:lvl};
  }
  function headroom(i, cap){ const {after}=sim(); let mx=-Infinity; for (let j=i;j<after.length;j++) mx=Math.max(mx,after[j]); return cap-mx; }
  const order = idx => idx.sort((a,b)=>slots[a].rank-slots[b].rank);
  events.forEach((ev,k)=>{
    if (!ev.check) return;
    for (const cap of [B*s.maxSoc/100, B]){
      let def=res+ev.need-sim().before[k];
      if (def<=0.01) break;
      const cand=order(slots.map((_,i)=>i).filter(i=>free(i) && slots[i].t+H<=ev.t));
      for (const i of cand){
        if (def<=0.01) break;
        const amt=Math.min(slots[i].capK-slots[i].charge, def, headroom(i,cap));
        if (amt>0.01){ slots[i].charge+=amt; def-=amt; }
      }
      ev.short = def>0.05 ? def : 0;
    }
  });
  // Top-ups: below the always-fill price, or (known prices only) cheap compared with recent days.
  // sl.fill keeps the extra energy so the card can say why it charges more than needed.
  const cheap=sl=>(s.cheapFill>0 && sl.price<=s.cheapFill) || (fillBelow!=null && !sl.fc && sl.price<fillBelow);
  for (const i of order(slots.map((_,i)=>i).filter(i=>free(i) && cheap(slots[i])))){
    const amt=Math.min(slots[i].capK-slots[i].charge, headroom(i,B*s.maxSoc/100));
    if (amt>0.01){ slots[i].charge+=amt; slots[i].fill=amt; }
  }
  // Prices are fixed per hour, so only the energy in each hour matters. In each run of consecutive charging
  // hours, move charge so at most one hour is partly used and it sits at one end of the run (whichever is
  // cheaper, and only if that doesn't cost more). The run then maps to one unbroken timer window.
  for (const sl of slots) if (sl.charge<=0.01) sl.charge=0;
  const runs=[]; let run=null;
  slots.forEach((sl,i)=>{ if (sl.charge>0){ if (run && run[run.length-1]===i-1) run.push(i); else runs.push(run=[i]); } else run=null; });
  for (const r of runs){
    if (r.length<2 || r.some(i=>slots[i].locked)) continue;
    const E=r.reduce((a,i)=>a+slots[i].charge,0), cost=m=>r.reduce((a,i)=>a+m(i)*slots[i].price,0);
    const fill=idx=>{ let left=E; const m=new Map(); for (const i of idx){ const v=Math.min(slots[i].capK,left); m.set(i,v); left-=v; } return i=>m.get(i); };
    const now_=i=>slots[i].charge, fwd=fill(r), back=fill([...r].reverse());
    const best=[fwd,back].reduce((x,y)=>cost(y)<cost(x)-1e-9?y:x);
    if (cost(best)<=cost(now_)+1e-9) for (const i of r) slots[i].charge=best(i)>0.01?best(i):0;
  }
  // Charging windows with exact times. A partly used hour charges at its end when the next hour also charges
  // (so the window is unbroken), otherwise at its start.
  const windows=()=>{
    const out=[]; let cur=null;
    slots.forEach((sl,i)=>{
      if (!(sl.charge>0)){ cur=null; return; }
      const a=Math.max(sl.t,nowMs), b=sl.t+H, dur=sl.charge/(s.chargerKw*eff)*H;
      const prev=i>0 && slots[i-1].charge>0, next=i+1<slots.length && slots[i+1].charge>0;
      const [x,y] = sl.at ? sl.at : dur>=b-a-1000 ? [a,b] : (!prev && next) ? [b-dur,b] : [a,a+dur];
      const grid=sl.charge/eff, cost=grid*sl.price;
      if (cur && Math.abs(cur.end-x)<1000){ cur.end=y; cur.kwh+=grid; cur.cost+=cost; cur.fc=cur.fc||sl.fc; cur.idx.push(i); }
      else { cur={start:x, end:y, kwh:grid, cost, fc:sl.fc, idx:[i]}; out.push(cur); }
    });
    return out;
  };
  // One timer window is easier to set up: merge neighbouring windows when the car is home in between and the
  // cheaper of front- or back-filling the span costs less than s.oneWindowKr more.
  const MERGE_KR=s.oneWindowKr;
  for (let guard=0; guard<50; guard++){
    const w=windows(); let merged=false;
    for (let k=1;k<w.length && !merged;k++){
      const span=[]; for (let i=w[k-1].idx[0]; i<=w[k].idx[w[k].idx.length-1]; i++) span.push(i);
      if (span.some(i=>!free(i))) continue;
      const E=span.reduce((x,i)=>x+slots[i].charge,0), cur=span.reduce((x,i)=>x+slots[i].charge*slots[i].price,0);
      let best=null;
      for (const list of [span, [...span].reverse()]){
        let left=E, c=0; const m=new Map();
        for (const i of list){ const v=Math.min(slots[i].capK,left); m.set(i,v); c+=v*slots[i].price; left-=v; }
        if (left<=0.01 && (!best || c<best.c)) best={c,m};
      }
      if (best && (best.c-cur)/eff < MERGE_KR){ for (const i of span) slots[i].charge=best.m.get(i)>0.01?best.m.get(i):0; merged=true; }
    }
    if (!merged) break;
  }
  const {before, endLvl, after}=sim();
  slots.forEach((sl,i)=>{ sl.lvl=after[i]; });
  events.forEach((e,k)=>{ e.lvlBefore=before[k]; e.lvlAfter=before[k]-e.need; });
  const blocks=windows().map(w=>({ start:w.start, end:w.end, kwh:w.kwh, cost:w.cost, fc:w.fc, lvlEnd:slots[w.idx[w.idx.length-1]].lvl, hours:w.idx.length }));
  return { slots, events, blocks, endLvl, B, soc0, nextDrive, mustKwh, noChargeLvl, res, commit };
}

/* ---------- battery level after a drive ---------- */
const DAY = 864e5;
// Drives between `from` and `to`, as legs: the whole trip ("day") if it left after `from` and is back by `to`;
// half if `from` fell while the car was away ("back", same rule as drivesFor()) or the car is still away at `to`
// ("out": the drive to work counts as done once the departure time has passed). Errands (s.errands) are legs
// of their own ("errand") at their time. Sorted by when each leg ended.
function drivesDone(s, from, to){
  const out=[];
  for (let day=startOfDay(new Date(from)); day.getTime()<=to; day=addDays(day,1)){
    const {key, km, dep, back}=commuteOn(day, s); if (km<=0) continue;
    const leg = dep>from && back<=to ? "day" : dep<=from && back>from && back<=to ? "back" : dep>from && dep<=to && back>to ? "out" : null;
    if (!leg) continue;
    // km: half each way; energy: the learned split (outShare())
    const part=leg==="day" ? 1 : 0.5, share=leg==="day" ? 1 : leg==="out" ? outShare(day, s) : 1-outShare(day, s);
    out.push({ key, back, leg, km:km*part, cons:consFor(day, s), kwh:kwhFor(km, day, s)*share });
  }
  for (const e of s.errands) if (e.at>from && e.at<=to){
    const day=new Date(e.at);
    out.push({ key:dateKey(day), back:e.at, leg:"errand", km:e.km, cons:consFor(day, s), kwh:kwhFor(e.km, day, s) });
  }
  return out.sort((a,b)=>a.back-b.back);
}
// Charging windows the app has shown, kept so a later estimate can assume they were used. The part of each
// stored window before `now` stays (back to socAt or the last reading, max 14 days); from `now` on, the current plan's windows before the
// next departure replace them. Windows the user chose (P.commit) are marked with a third element 1.
// A running window is cut at `now` on every recompute; touching windows of the same kind are joined again, so it
// stays one window (recordHistory() records it whole once it ends).
function notePlanned(planned, P, now, s){
  const t=now.getTime(), from=Math.max(Math.min(s.socAt||t, s.readAt||t), t-14*DAY), leave=P.nextDrive ? P.nextDrive.t : Infinity;
  const past=planned.filter(([a,b])=>a<t && b>from).map(([a,b,c])=>c ? [a, Math.min(b,t), 1] : [a, Math.min(b,t)]);
  const chosen=b=>P.commit && b.start<P.commit.until;
  const all=[...past, ...P.blocks.filter(b=>b.start<leave).map(b=>[Math.round(b.start), Math.round(b.end), ...(chosen(b)?[1]:[])])];
  const out=[];
  for (const w of all.sort((x,y)=>x[0]-y[0])){
    const last=out[out.length-1];
    if (last && Math.abs(w[0]-last[1])<1000 && last[2]===w[2]) last[1]=Math.max(last[1], w[1]);
    else out.push([...w]);
  }
  return out;
}
// Battery level now, from the level set at s.socAt, plus planned charging since then (assumes the plan was
// followed), minus the drives (legs, see drivesDone()) since then at the season's consumption. null if socAt
// is unknown. plan() starts from this; rollLevel() keeps socAt recent, so it never runs out.
function levelEst(s, now){
  const to=now.getTime(), from=s.socAt;
  if (!(from>0) || from>to) return null;
  const trips=drivesDone(s, from, to);
  const B=capacity(s), kw=s.chargerKw*s.effPct/100;
  const kwhIn=w=>Math.max(0, Math.min(w[1],to)-Math.max(w[0],from))/H*kw;
  const chargedKwh=s.planned.reduce((a,w)=>a+kwhIn(w), 0), chosenKwh=s.planned.reduce((a,w)=>a+(w[2] ? kwhIn(w) : 0), 0);
  const usedKwh=trips.reduce((a,t)=>a+t.kwh,0), km=trips.reduce((a,t)=>a+t.km,0);
  const startKwh=B*s.soc/100+chargedKwh;
  const kwh=Math.min(B, Math.max(0, startKwh-usedKwh));
  return { from, fromPct:s.soc, B, chargedKwh, chosenKwh, trips, km, usedKwh, cons:km ? usedKwh/km*100 : null, startKwh, kwh, pct:Math.round(kwh/B*100) };
}
// The estimate to offer as a reading after a drive: null if no drive was made since the level was set.
function socEstimate(s, now){ const e=levelEst(s, now); return e && e.trips.length ? e : null; }
// The estimate since the last reading of the car, which a new reading is logged against (so a level moved forward
// in between doesn't split the interval). null without a drive since, or if that reading is over two weeks old.
function readingEst(s, now){
  if (!(s.readAt>0) || now.getTime()-s.readAt>14*DAY) return null;
  return socEstimate({...s, soc:s.readSoc, socAt:s.readAt}, now);
}
// Once the level is a day old, replace it with the estimate (unrounded, not a reading), so it never goes stale
// and the stored windows and km overrides it needs stay short. null if nothing to do.
function rollLevel(s, now){
  if (!(s.socAt>0) || now.getTime()-s.socAt<DAY) return null;
  const e=levelEst(s, now);
  return e ? { soc:Math.round(e.kwh/capacity(s)*1e4)/100, socAt:now.getTime() } : null;
}
const r2 = v => Math.round(v*100)/100;
// Log a reading after a drive (actualPct null = the estimate was accepted). Entries also keep the levels in points
// (fromPct, readPct) for consEstimate() and the temperature during the drives (temp, driveTemp(), or null). A change within 10 minutes of the
// last reading with no drive ended since is a nudge of the slider: it corrects that reading instead of adding one.
function logReading(log, est, actualPct, s, now, temp=null){
  const t=now.getTime(), last=log[log.length-1];
  const act=start=>actualPct==null ? null : r2(start-capacity(s)*actualPct/100);
  if (last && t-last.at<10*60e3 && !drivesDone(s, last.at, t).length)
    return [...log.slice(0,-1), {...last, at:t, actKwh:act(last.startKwh), readPct:actualPct}];
  if (!est) return log;
  const legs=est.trips.map(x=>x.leg), leg=legs.every(l=>l==="day") ? "day" : legs.length===1 ? legs[0] : "mixed";
  // date: the commute day a km correction applies to (an errand has no commute km to correct)
  const commute=est.trips.filter(x=>x.leg!=="errand"), date=commute.length ? commute[commute.length-1].key : null;
  const entry={ at:t, from:est.from, date, leg, km:r2(est.km), predKwh:r2(est.usedKwh),
    chargedKwh:r2(est.chargedKwh), chosenKwh:r2(est.chosenKwh), startKwh:r2(est.startKwh), actKwh:act(est.startKwh),
    fromPct:r2(est.fromPct), readPct:actualPct, temp };
  return [...log, entry].slice(-LOG_MAX);
}
// Mean temperature (°C, weather map entries' tdk, keyed by UTC hour) over the hours driven between from and to:
// departure for the drive to work, return for the drive home, both for a whole day, the hour of an errand.
// null if none of those hours has weather. Stored with readings for a later temperature model of consumption.
function driveTemp(s, from, to, weather){
  const hrs=[];
  for (const l of drivesDone(s, from, to)){
    if (l.leg==="errand"){ hrs.push(l.back); continue; }
    const {dep, back}=commuteOn(new Date(l.key+"T00:00"), s);
    if (l.leg!=="back") hrs.push(dep);
    if (l.leg!=="out") hrs.push(back);
  }
  const ts=hrs.map(t=>weather.get(Math.floor(t/H)*H)).filter(w=>w && Number.isFinite(w.tdk)).map(w=>w.tdk);
  return ts.length ? Math.round(ts.reduce((a,v)=>a+v, 0)/ts.length*10)/10 : null;
}
/* ---------- efficiency (measured drives and charges, for interest only) ---------- */
// Everything here comes from readings: drives between two readings with no charging in between, over the whole
// socLog, and logged wallbox charges. Nothing in the planner uses it. Rates are points per 100 km, total ÷ total.
// A drive to work or home counts as a whole-day equivalent (toDay) once there are EFF_LEGS plain ones each way, so
// reading more often at one end doesn't look like weather, and a cold drive home isn't dropped as implausible.
const EFF_DAYS = 60, EFF_TOP = 3, EFF_MIN = 2, EFF_LEGS = 3;
function measuredDrives(s){
  const all=(s.socLog || []).filter(e=>e.actKwh!=null).map(e=>({ e, pts:stretchPts(e, s), toDay:1 }));
  // The median, so a wrong reading that happens to fit the wide band doesn't move the conversion
  const mid=rs=>{ const v=rs.map(r=>r.pts/r.e.km*100).sort((a,b)=>a-b), m=v.length/2; return v.length%2 ? v[Math.floor(m)] : (v[m-1]+v[m])/2; };
  // Legs of a plain commute day, in a band wide enough for either side of the split
  const lo=2*SPLIT_MIN, hi=2*SPLIT_MAX;
  const plain=leg=>all.filter(r=>r.e.leg===leg && Math.abs(r.e.km-s.kmOneWay)<0.5 && (!stretchWhy(r.e, s, 1/lo) || !stretchWhy(r.e, s, 1/hi)));
  const outs=plain("out"), backs=plain("back");
  if (outs.length>=EFF_LEGS && backs.length>=EFF_LEGS){
    const o=mid(outs), b=mid(backs), k=x=>Math.min(1/lo, Math.max(1/hi, (o+b)/2/x));
    for (const r of all) if (r.e.leg==="out" || r.e.leg==="back") r.converted=true;
    for (const r of all) r.toDay = r.e.leg==="out" ? k(o) : r.e.leg==="back" ? k(b) : 1;
  }
  return all.filter(r=>!stretchWhy(r.e, s, r.toDay)).map(r=>({ ...r, plain:outs.includes(r) || backs.includes(r) }));
}
// { rate, wall, range, nDrives, k, nCharges, out, home, legs, bands, dots }: points and wallbox kWh per 100 km and km on a
// full battery over the last EFF_DAYS (null with under EFF_TOP drives; wall also without a usable charge); k: wallbox
// kWh per point (capEstimate()), so wall depends on neither the capacity nor the efficiency setting; the drives to
// work and home { rate, n }; legs: whether those were "converted" to a whole day or are "raw" (null: none); by temperature [{ label, rate, n }]; and one dot { at, temp, rate } per drive.
function effStats(s, now){
  const ds=measuredDrives(s), sum=(xs, f)=>xs.reduce((a,x)=>a+f(x), 0);
  const day=rs=>sum(rs, r=>r.pts*r.toDay)/sum(rs, r=>r.e.km)*100;
  const recent=ds.filter(r=>r.e.at>=now.getTime()-EFF_DAYS*DAY), cap=capEstimate(s);
  const rate=recent.length>=EFF_TOP ? day(recent) : null;
  const leg=l=>{ const rs=ds.filter(r=>r.plain && r.e.leg===l); return rs.length>=EFF_MIN ? { rate:sum(rs, r=>r.pts)/sum(rs, r=>r.e.km)*100, n:rs.length } : null; };
  const warm=ds.filter(r=>Number.isFinite(r.e.temp));
  const bands=[["Below 5°", t=>t<5], ["5–15°", t=>t>=5 && t<=15], ["Above 15°", t=>t>15]]
    .map(([label, f])=>{ const rs=warm.filter(r=>f(r.e.temp)); return { label, n:rs.length, rate:rs.length ? day(rs) : null }; }).filter(b=>b.n>=EFF_MIN);
  return { rate, wall:rate!=null && cap.k!=null ? rate*cap.k : null, range:rate!=null ? 1e4/rate : null, nDrives:recent.length,
    k:cap.k, nCharges:cap.n, out:leg("out"), home:leg("back"),
    legs:ds.some(r=>r.converted) ? "converted" : ds.some(r=>r.e.leg==="out" || r.e.leg==="back") ? "raw" : null, bands, dots:warm.map(r=>({ at:r.e.at, temp:r.e.temp, rate:r.pts*r.toDay/r.e.km*100 })) };
}
// The hours driven in each measured drive without a temperature, from the history (so a later change of the weekly
// pattern doesn't matter): Map(reading at -> [UTC hour ms]), same hours as driveTemp()
function tempHours(s){
  const out=new Map();
  for (const { e } of measuredDrives(s)){
    if (Number.isFinite(e.temp)) continue;
    const hrs=s.history.filter(h=>h.k==="drive" && h.km>0).flatMap(h=>h.dep ? [h.dep, h.at] : [h.at])
      .filter(t=>t>e.from && t<=e.at).map(t=>Math.floor(t/H)*H);
    if (hrs.length) out.set(e.at, hrs);
  }
  return out;
}
// Store the mean temperature of those hours (temps: UTC hour ms -> °C) where all are known
function fillTemps(log, hours, temps){
  let changed=false;
  const next=log.map(e=>{
    const hrs=hours.get(e.at);
    if (!hrs || Number.isFinite(e.temp) || !hrs.every(t=>Number.isFinite(temps.get(t)))) return e;
    changed=true; return { ...e, temp:Math.round(hrs.reduce((a,t)=>a+temps.get(t), 0)/hrs.length*10)/10 };
  });
  return changed ? next : log;
}
// Whether a log entry can teach consumption (see consEstimate()): a reading with no charging in between, 10+ km,
// and 15–60 points/100 km, so a missed or unknown charge doesn't count as driving.
function usableReading(e, s){ return e.actKwh!=null && !stretchWhy(e, s); }
// After a km correction: recount the last reading's km and predicted energy (the overrides now apply).
function relogKm(log, s){
  const last=log[log.length-1]; if (!last) return log;
  const trips=drivesDone(s, last.from, last.at);
  return [...log.slice(0,-1), {...last, km:r2(trips.reduce((a,t)=>a+t.km,0)), predKwh:r2(trips.reduce((a,t)=>a+t.kwh,0))}];
}
// A reading far enough off the prediction to ask about the distance: 5+ points of battery and 25%+ off.
// Not for a single drive to or from work: on half a trip, rounding and morning/evening differences dominate.
function deviates(e, s){
  return e.leg!=="out" && e.leg!=="back" && e.actKwh!=null && e.predKwh>0 && Math.abs(e.actKwh-e.predKwh)>=0.05*capacity(s) && Math.abs(e.actKwh/e.predKwh-1)>0.25;
}

/* ---------- history ---------- */
// What the app assumes happened, written once it's in the past and not recalculated afterwards (so changing the
// weekly pattern doesn't rewrite past days). Entries, sorted by `at` (ms), kept HIST_DAYS:
//   drive   { at: back, dep, date, km, kwh, cons, src: schedule|override }  the day's round trip, once it has ended
//   charge  { at: start, end, kwh, chosen, grid?, cost?, costHome? }  a charging window the app showed (assumed)
//           or the user chose; what it cost is added by costHistory()
//   drive   { …, dep: null, src: errand }   an errand (s.errands, setErrand()) at its time; one told with a
//           reading (addErrand()) sits just before the reading
//   reading { at, pct, estPct, diffKwh, chargedKwh, cause? }  a level set from the car, vs. the estimate then
//           (diff = car − estimate), with the charging assumed since the previous reading
//   level   { at, pct, how: use|roll }       the estimate taken as the level ("Use", or moved forward by rollLevel())
const histSort = (h, t) => h.filter(e=>e.at>=t-HIST_DAYS*DAY).sort((a,b)=>a.at-b.at);
function driveEntry(day, s){
  const {key, km, dep, back}=commuteOn(day, s);
  return { k:"drive", at:back, dep, date:key, km, kwh:r2(kwhFor(km, day, s)), cons:Math.round(consFor(day, s)*10)/10,
    src: s.overrides[key]!=null ? "override" : "schedule" };
}
// Add the drives and charging windows that have ended since s.histAt (on the first run: since the oldest stored
// reading, level or window, max 14 days, plus the readings in socLog). Running it twice adds nothing.
function recordHistory(s, now){
  const t=now.getTime(), hist=s.history.map(h=>({...h}));   // copies: a charge entry may be extended below
  let from=s.histAt;
  if (!(from>0)){
    from=Math.max(t-14*DAY, Math.min(t, s.readAt||t, s.socAt||t, ...s.socLog.map(e=>e.from), ...s.planned.map(w=>w[0])));
    for (const e of s.socLog) if (e.actKwh!=null && e.at>=from)
      hist.push({ k:"reading", at:e.at, pct:r2((e.startKwh-e.actKwh)/capacity(s)*100), estPct:r2((e.startKwh-e.predKwh)/capacity(s)*100), diffKwh:r2(e.predKwh-e.actKwh) });
  }
  from=Math.max(from, t-HIST_DAYS*DAY);
  for (let day=startOfDay(new Date(from)); day.getTime()<=t; day=addDays(day,1)){
    const {key, km, back}=commuteOn(day, s);
    if (km<=0 || back<=from || back>t || hist.some(h=>h.k==="drive" && h.date===key && h.src!=="errand")) continue;
    hist.push(driveEntry(day, s));
  }
  for (const e of s.errands) if (e.at>from && e.at<=t && !hist.some(h=>h.src==="errand" && h.at===e.at)) hist.push(errandEntry(e, s));
  // The plan re-clips a running window on every recompute, so `planned` holds it in pieces: join touching ones
  const kw=s.chargerKw*s.effPct/100;
  for (const [a,b,c] of [...s.planned].sort((x,y)=>x[0]-y[0])){
    if (b>t || b<from) continue;   // b===from: cut at the last run, when it was still running
    const ch=hist.filter(h=>h.k==="charge");
    if (ch.some(h=>h.at<=a && h.end>=b)) continue;
    // Parts of it recorded while it was interrupted for a moment
    for (const h of ch) if (h.at>=a && h.end<=b) hist.splice(hist.indexOf(h), 1);
    const prev=ch.find(h=>Math.abs(h.end-a)<1000 && h.chosen===(c===1));
    if (prev) hist[hist.indexOf(prev)]={ ...noCost(prev), end:b, kwh:r2((b-prev.at)/H*kw) };
    else hist.push({ k:"charge", at:a, end:b, kwh:r2((b-a)/H*kw), chosen:c===1 });
  }
  return { history:histSort(hist, t), histAt:t };
}
// A level set from the car, against the estimate before it (est from levelEst(), or null), with the charging
// assumed since the previous reading (chargedKwh). A change within 10 minutes of the last entry, if that is a
// reading, corrects it (like logReading()) and keeps its estimate and charging.
function addReading(history, est, pct, B, now, chargedKwh=0){
  const t=now.getTime(), last=history[history.length-1];
  if (last && last.k==="reading" && t-last.at<10*60e3)
    return [...history.slice(0,-1), {...last, at:t, pct, diffKwh:last.estPct==null ? null : r2(B*(pct-last.estPct)/100)}];
  return histSort([...history, { k:"reading", at:t, pct, estPct:est ? r2(est.kwh/B*100) : null, diffKwh:est ? r2(B*pct/100-est.kwh) : null,
    chargedKwh:r2(chargedKwh) }], t);
}
function addLevel(history, pct, how, now){
  return histSort([...history, { k:"level", at:now.getTime(), pct:r2(pct), how }], now.getTime());
}
// Ask about a reading (history entry from addReading()) far off the estimate: "low" (car below it) or "high",
// else null. Needs 5+ points; when the interval had a drive (logged, a socLog entry), also deviates().
function readingQuestion(reading, logged, s){
  if (!reading || reading.diffKwh==null || Math.abs(reading.diffKwh)<0.05*capacity(s)) return null;
  if (logged && !deviates(logged, s)) return null;
  return reading.diffKwh<0 ? "low" : "high";
}
const LOG_CAUSE = { drove:"km", "charging-short":"charging", "charged-elsewhere":"charging", ok:"ok" };
// The user's answer for the reading at `at`: drove (distance corrected), charging-short (planned charging didn't
// run fully), charged-elsewhere or ok (just off). Kept on the history reading and the socLog entry (if any).
function explainReading(history, log, at, cause){
  return { history:history.map(e=>e.k==="reading" && e.at===at ? {...e, cause} : e),
    socLog:log.map(e=>e.at===at ? {...e, cause:LOG_CAUSE[cause]} : e) };
}
// How much of [t0, t1] (ms) happened before the level at socAt without being in it: the level was an estimate
// ("Use", rollLevel()) set after the last reading. A reading includes everything before it, so only (readAt, socAt].
function missedMs(s, t0, t1){ const r=s.readAt||0; return s.socAt>r ? Math.max(0, Math.min(t1, s.socAt)-Math.max(t0, r)) : 0; }
function errandEntry(e, s){
  const day=new Date(e.at);
  return { k:"drive", at:e.at, dep:null, date:dateKey(day), km:e.km, kwh:r2(kwhFor(e.km, day, s)), cons:Math.round(consFor(day, s)*10)/10, src:"errand" };
}
// Set the km of the errand at `at` (a drive outside the commute; 0 km removes it). A past one goes into the history
// now (recordHistory() adds a future one once it has happened). Errands older than the level and the last reading
// (max 14 days) are dropped: the estimate no longer needs them. Returns { errands, history, soc }.
// soc: the level, corrected when it was estimated ("Use", rollLevel()) after the errand without it; a reading
// after the errand already includes it.
function setErrand(s, at, km, now){
  const t=now.getTime(), keep=Math.max(Math.min(s.socAt||t, s.readAt||t), t-14*DAY);
  const old=s.errands.find(e=>e.at===at)?.km || 0;
  const errands=[...s.errands.filter(e=>e.at!==at && e.at>keep), ...(km>0 ? [{ at, km }] : [])].sort((a,b)=>a.at-b.at);
  const rest=s.history.filter(e=>!(e.k==="drive" && e.src==="errand" && e.at===at));
  const soc=missedMs(s, at-1, at)>0 ? Math.min(100, Math.max(0, s.soc-kwhFor(km-old, new Date(at), s)/capacity(s)*100)) : s.soc;
  return { errands, history:recost(s.history, km>0 && at<=t ? histSort([...rest, errandEntry({ at, km }, s)], t) : rest), soc };
}
// The extra drives on the date of `day` (Date or ms), in time order, for the Next 7 days rows
function errandsOn(s, day){
  const key=dateKey(new Date(day));
  return s.errands.filter(e=>dateKey(new Date(e.at))===key).sort((a,b)=>a.at-b.at);
}
// Default time for a new extra drive on `day`: 30 minutes after the return time on a commute day, else 10:00
function errandTime(day, s){
  const c=commuteOn(day, s);
  return c.km>0 ? hhmm(c.back+30*60e3) : "10:00";
}
// An errand told with a reading at `at` (it explains a low reading with no drive logged): just before the reading,
// so it sorts first and the level the reading set already includes it. Replaces an errand told within the 10
// minutes before (the reading may have been nudged since). 0 km removes it. Returns { errands, history, soc }.
function addErrand(s, km, at, now){
  const old=s.errands.filter(e=>e.at<at && e.at>at-10*60e3).concat(s.history.filter(e=>e.k==="drive" && e.src==="errand" && e.at<at && e.at>at-10*60e3));
  let r={ errands:s.errands, history:s.history, soc:s.soc };
  for (const e of old) r=setErrand({ ...s, ...r }, e.at, 0, now);
  return setErrand({ ...s, ...r }, at-1, km, now);
}
// An extra drive told with a low reading (addErrand()), counted in that reading's km and predicted energy too, if
// that reading was logged (the last socLog entry, at `at`). setErrand() drops errands older than the level, so the
// recount uses the errands as they were (and those already in the history), with the told one in place of any told
// in the 10 minutes before.
function tellErrand(s, km, at, now){
  const r=addErrand(s, km, at, now), last=s.socLog[s.socLog.length-1];
  if (!last || last.at!==at) return { ...r, socLog:s.socLog };
  const told=e=>e.at<at && e.at>at-10*60e3;
  const known=[...s.errands, ...s.history.filter(h=>h.k==="drive" && h.src==="errand" && !s.errands.some(e=>e.at===h.at)).map(h=>({ at:h.at, km:h.km }))];
  const errands=[...known.filter(e=>!told(e)), ...(km>0 ? [{ at:at-1, km }] : [])];
  return { ...r, socLog:relogKm(s.socLog, { ...s, ...r, errands }) };
}
// After a km correction for a day: its drive entry (if recorded) takes the new distance.
function correctDrive(history, key, s){
  return recost(history, history.map(e=>e.k==="drive" && e.date===key && e.src!=="errand" ? {...driveEntry(new Date(key+"T12:00"), s), at:e.at, dep:e.dep} : e));
}
// What each charging session cost, stored on its history entry once and never recalculated (so a tariff change
// doesn't move past figures): grid (kWh from the grid), cost and costHome (kr incl. VAT). costHome is the same
// energy charged on arrival instead, null when there is no earlier drive to arrive from. Dropped (noCost()) when
// the session's times change, or the drive or charging before it does (recost()), and then worked out again.
const noCost = ({ grid, cost, costHome, ...e }) => e;
const uncosted = history => history.filter(e=>e.k==="charge" && e.end>e.at && e.kwh>0 && e.cost==null);
// When charging on arrival would have started for session e: home from the last drive before it (an extra drive
// counts as an hour away), after any sessions since that drive, and never later than e itself. null: no drive.
function arrivalStart(history, e){
  const last=history.filter(h=>h.k==="drive" && h.km>0 && h.at<=e.at).reduce((a,h)=>!a || h.at>a.at ? h : a, null);
  if (!last) return null;
  const since=history.filter(h=>h.k==="charge" && h.at>=last.at && h.at<e.at).reduce((a,h)=>a+h.end-h.at, 0);
  return Math.min(e.at, last.at+(last.src==="errand" ? H : 0)+since);
}
// After a change to past drives or charging: drop the cost of the sessions whose comparison now starts elsewhere
function recost(before, after){
  return after.map(e=>e.k==="charge" && e.cost!=null && arrivalStart(before, e)!==arrivalStart(after, e) ? noCost(e) : e);
}
// [UTC hour, share of the time] for each clock hour touched by [a, b)
function hourShares(a, b){
  const out=[];
  for (let t=Math.floor(a/H)*H; t<b; t+=H) out.push([t, (Math.min(b,t+H)-Math.max(a,t))/(b-a)]);
  return out;
}
// Fill in the sessions without a cost whose hours all have a price; the same array back if there is nothing to add.
function costHistory(history, prices, s){
  const add=new Map();
  for (const e of uncosted(history)){
    const grid=e.kwh/(s.effPct/100), start=arrivalStart(history, e);
    const kr=a=>hourShares(a, a+e.end-e.at).reduce((sum,[t,f])=>sum+(prices.has(t) ? grid*f*totalPrice(prices.get(t), t, s) : NaN), 0);
    const cost=kr(e.at), costHome=start==null ? null : kr(start);
    if (!isNaN(cost) && !isNaN(costHome)) add.set(e, { ...e, grid:r2(grid), cost:r2(cost), costHome:costHome==null ? null : r2(costHome) });
  }
  return add.size ? history.map(e=>add.get(e) || e) : history;
}
// The days (local midnight, oldest first) whose prices the sessions without a cost need
function costDays(history){
  const days=new Set();
  for (const e of uncosted(history)) for (const a of [e.at, arrivalStart(history, e)])
    if (a!=null) for (const [t] of hourShares(a, a+e.end-e.at)) days.add(startOfDay(new Date(t)).getTime());
  return [...days].sort((a,b)=>a-b).map(t=>new Date(t));
}
// This month and the previous one: { key, km, n, assumed, grid, cost, krPerKwh, per100, saved, short, noPrice }.
// n sessions counted (assumed: not chosen by the user), with their grid kWh and kr; saved: kr less than charging on
// arrival, over the sessions that can be compared. Left out: short (a reading said the charging since the reading
// before didn't run fully) and noPrice. per100 prices the energy driven, not charged, so a change in battery level
// over the month doesn't distort it. A session belongs to the month it starts in.
function monthStats(history, now){
  const notRun=[]; let prev=-Infinity;
  for (const h of history) if (h.k==="reading"){ if (h.cause==="charging-short") notRun.push([prev, h.at]); prev=h.at; }
  const sum=(xs, f)=>xs.reduce((a,x)=>a+f(x), 0);
  return [0,1].map(back=>{
    const key=dateKey(new Date(now.getFullYear(), now.getMonth()-back, 1)).slice(0,7);
    const own=history.filter(h=>dateKey(new Date(h.at)).slice(0,7)===key);
    const drives=own.filter(h=>h.k==="drive" && h.km>0), km=sum(drives, d=>d.km);
    const all=own.filter(h=>h.k==="charge"), ran=all.filter(c=>!notRun.some(([a,b])=>c.at<b && c.end>a));
    const paid=ran.filter(c=>c.cost!=null), cmp=paid.filter(c=>c.costHome!=null);
    const grid=sum(paid, c=>c.grid), cost=sum(paid, c=>c.cost);
    return { key, km, n:paid.length, assumed:paid.filter(c=>!c.chosen).length, grid, cost,
      krPerKwh: paid.length ? cost/grid : null,
      per100: paid.length && km>0 ? cost/sum(paid, c=>c.kwh)*sum(drives, d=>d.kwh)/km*100 : null,
      saved: cmp.length ? sum(cmp, c=>c.costHome-c.cost) : null,
      short:all.length-ran.length, noPrice:ran.length-paid.length };
  });
}
// One row per entry, for checking in a spreadsheet.
function historyCsv(history, s=null){
  const ts=t=>`${dateKey(new Date(t))} ${hhmm(t)}`;
  const v=x=>{ const q=x==null ? "" : String(x); return /[",\n]/.test(q) ? `"${q.replace(/"/g,'""')}"` : q; };
  const rows=history.map(e=>[e.at, e.k==="drive" ? [ts(e.dep||e.at), e.dep ? ts(e.at) : "", "drive", e.km, -e.kwh, "", "", "", `${e.cons} kWh/100 km, ${e.src}`]
    : e.k==="charge" ? [ts(e.at), ts(e.end), "charge", "", e.kwh, "", "", "", e.chosen ? "chosen" : "assumed", e.grid, e.cost, e.costHome]
    : e.k==="reading" ? [ts(e.at), "", "reading", "", e.diffKwh, e.pct, e.estPct, "", e.cause||""]
    : [ts(e.at), "", "level", "", "", e.pct, "", "", e.how]]);
  // Logged charging sessions (s.charges) at their end: wallbox kWh from from_pct to pct, with the implied capacity
  if (s) for (const r of capEstimate(s).rows) rows.push([r.at, ["", ts(r.at), "wallbox", "", r.kwh, r.to, "", r.from,
    [r.B==null ? "no gain" : `${r.B.toFixed(1)} kWh capacity`, r.estStart && "start estimated", r.preheat && "pre-heated", r.why && `left out: ${r.why}`].filter(Boolean).join(", ")]]);
  rows.sort((a,b)=>a[0]-b[0]);
  return [["start","end","type","km","kwh","pct","est_pct","from_pct","note","grid_kwh","cost_kr","cost_on_arrival_kr"], ...rows.map(r=>Array.from({ length:12 }, (_,i)=>r[1][i]))].map(r=>r.map(v).join(",")).join("\n");
}

/* ---------- decision card ---------- */
const fmtKr = v => v.toFixed(2).replace(".",",");
const pct = (kwh,B) => Math.round(kwh/B*100);

// Price check: for each of the last `days` full days, the average of its cheapest k hours while the car was
// home (whole day on WFH days and weekends, outside departure–return on driving days), at today's tariffs.
// Tells whether a window is actually cheap or just the least bad option ahead.
function recentDays(prices, s, now, k, days=7){
  const out=[], today=startOfDay(now);
  for (let i=1;i<=days;i++){
    const day=addDays(today,-i), next=addDays(day,1).getTime(), {km, dep, back}=commuteOn(day, s);
    const ps=[];
    for (let t=day.getTime(); t<next; t+=H){
      if (km>0 && t<back && t+H>dep) continue;   // away, same rule as plan()
      const sp=prices.get(t); if (sp!=null) ps.push(totalPrice(sp,t,s));
    }
    if (ps.length<k) continue;
    ps.sort((a,b)=>a-b); out.push(ps.slice(0,k).reduce((a,b)=>a+b,0)/k);
  }
  return out.sort((a,b)=>a-b);
}
// Price below which an hour counts as cheap for a top-up: it would rate "cheap" (beat at least 70% of recent
// days) against the cheapest home hours of each day, k = hours to charge from the reserve to the charge limit.
// null with under 3 days of history.
function cheapLimit(prices, s, now){
  const k=Math.max(1, Math.ceil(capacity(s)*(s.maxSoc-s.reserve)/100/(s.chargerKw*s.effPct/100)));
  const days=recentDays(prices, s, now, k), n=days.length;
  return n<3 ? null : days[n-Math.ceil(0.7*n-1e-9)];
}
// Rank price x against recent days: "cheap" if it beats at least 70% of them, "pricey" if at most 30%.
function priceRating(x, days){
  const n=days.length; if (n<3) return null;
  const beat=days.filter(v=>v>x).length, f=beat/n;
  return { level: f>=0.7 ? "cheap" : f<=0.3 ? "pricey" : "typical", beat, n, lo:days[0], hi:days[n-1] };
}

// Best single timer window covering the same battery energy as `sess` (several windows), for cars or wallboxes
// that take only one. Fills the span's home hours from the start or from the end, whichever is cheaper.
// Returns { start, end, extra } (extra kr vs. the planned windows) or null if the car is away in between.
function oneWindow(P, sess, s, now){
  const eff=s.effPct/100, kw=s.chargerKw*eff, nowMs=now.getTime();
  const a=sess[0].start, b=sess[sess.length-1].end;
  const span=P.slots.filter(sl=>sl.t+H>a && sl.t<b);
  if (!span.length || span.some(sl=>!sl.home)) return null;
  const E=sess.reduce((x,w)=>x+w.kwh*eff,0), planned=sess.reduce((x,w)=>x+w.cost,0);
  const fill=list=>{
    let left=E, cost=0; const used=[];
    for (const sl of list){ const v=Math.min(sl.capK,left); if (v>0){ used.push([sl,v]); cost+=v/eff*sl.price; left-=v; } }
    return left>0.01 ? null : { used, cost };
  };
  const opts=[];
  const f=fill(span);
  if (f){ const [sl,v]=f.used[f.used.length-1]; opts.push({ start:Math.max(span[0].t,nowMs), end:Math.max(sl.t,nowMs)+v/kw*H, cost:f.cost }); }
  const r=fill([...span].reverse());
  if (r){ const [sl,v]=r.used[r.used.length-1]; opts.push({ start:sl.t+H-v/kw*H, end:span[span.length-1].t+H, cost:r.cost }); }
  if (!opts.length) return null;
  const best=opts.reduce((x,y)=>y.cost<x.cost?y:x);
  return { start:best.start, end:best.end, extra:Math.max(0,best.cost-planned) };
}

// The car takes charge limits in 10% steps from 50%; round up so the limit never stops charging early.
const limitFor = (kwh, B) => Math.min(100, Math.max(50, Math.ceil(kwh/B*10-1e-6)*10));

// A window [a, e] (ms) from clock times: an end at or before the start is the next day. The start is the next one
// to come (a start more than 12 h ago is tomorrow), or with `past` the nearest (charging that already started).
function timerWindow(now, start, end, past=false){
  const nowMs=now.getTime();
  let a=atTime(now, start).getTime();
  if (!past && a<nowMs-12*H) a=atTime(addDays(now,1), start).getTime();
  if (past && a>nowMs+12*H) a=atTime(addDays(now,-1), start).getTime();
  let e=atTime(new Date(a), end).getTime(); if (e<=a) e=atTime(addDays(new Date(a),1), end).getTime();
  return [a, e];
}
// The session choice to store, holding until the car next leaves: the proposed windows ("plan"), one timer
// window of the user's ("manual": { start, end, limit } as clock times, see timerWindow(); a start in the past
// means charging from now) or no charging ("none"). Ad hoc charging ("adhoc") comes from addCharge().
// null if a manual window doesn't fall between now and the departure.
function commitFrom(P, kind, now, manual){
  const nowMs=now.getTime(), leave=P.nextDrive ? P.nextDrive.t : null;
  const before=P.blocks.filter(b=>leave==null || b.start<leave);
  let windows=[], limit=null;
  if (kind==="plan"){
    windows=before.map(b=>[Math.round(b.start), Math.round(b.end)]);
    limit=limitFor(Math.max(...before.map(b=>b.lvlEnd)), P.B);
  }
  else if (kind==="manual"){
    let [a,e]=timerWindow(now, manual.start, manual.end);
    a=Math.max(a, nowMs); if (leave!=null) e=Math.min(e, leave);
    if (e<=a) return null;
    windows=[[a,e]]; limit=manual.limit;
  }
  const until = leave ?? Math.max(nowMs, ...windows.map(w=>w[1]), ...before.map(b=>b.end));
  return { kind, until, windows, limit, at:nowMs };
}

// Charging outside the plan ("Charging" on the Battery card): { start, end, limit } as clock times, a start earlier
// than now meaning it has run since then (timerWindow() with past). The part up to now is a chosen window in
// `planned`, so the estimate counts it (and the history, once it has ended; a level estimated after it is raised by
// it, see missedMs()). The rest becomes a session choice ("adhoc") holding until the window ends, so the planner
// can still add charging after it, or joins the current choice. Returns { commit, planned, history, soc }.
function addCharge(s, now, w){
  const t=now.getTime(), [a,e]=timerWindow(now, w.start, w.end, true), kw=s.chargerKw*s.effPct/100;
  let { commit, planned, history, soc }=s;
  if (a<t){
    const b=Math.min(e,t);
    // Charging can't run twice at once: windows already assumed or chosen give way where they overlap, and the
    // level is raised only by time an estimated level didn't already assume
    const cut=(x,y)=>[...(x<a ? [[x,Math.min(y,a)]] : []), ...(y>b ? [[Math.max(x,b),y]] : [])];
    const before=planned.reduce((m,w)=>m+missedMs(s, Math.max(w[0],a), Math.min(w[1],b)), 0);
    planned=[...planned.flatMap(([x,y,...c])=>cut(x,y).map(w=>[...w,...c])), [a, b, 1]].sort((x,y)=>x[0]-y[0]);
    history=history.flatMap(h=>h.k!=="charge" || h.end<=a || h.at>=b ? [h] : cut(h.at,h.end).map(([x,y])=>({ ...noCost(h), at:x, end:y, kwh:r2((y-x)/H*kw) })));
    if (e<=t) history=histSort([...history, { k:"charge", at:a, end:b, kwh:r2((b-a)/H*kw), chosen:true }], t);
    history=recost(s.history, history);
    soc=Math.min(100, soc+(missedMs(s, a, b)-before)/H*kw/capacity(s)*100);
  }
  if (e>t){
    const win=[Math.max(a,t), e], c=commit && commit.until>t ? commit : null;
    // Overlapping windows are joined, so no hour is counted twice
    const join=ws=>ws.sort((x,y)=>x[0]-y[0]).reduce((o,w)=>{ const l=o[o.length-1]; if (l && w[0]<=l[1]) l[1]=Math.max(l[1],w[1]); else o.push([...w]); return o; }, []);
    commit = c ? { ...c, kind:c.kind==="none" ? "adhoc" : c.kind, windows:join([...c.windows, win]), limit:Math.max(c.limit||0, w.limit), until:Math.max(c.until, e) }
      : { kind:"adhoc", until:e, windows:[win], limit:w.limit, at:t };
  }
  return { commit, planned, history, soc };
}

// Decision card, pure so it can be tested. Two questions decide the level:
// is charging needed before the next drive (else it's just price-driven), and is the price known or forecast.
// "Now" means the time until the car next leaves, which can include midday on WFH days and weekends.
// cls: "bad" | "must" | "" (optional, known price) | "fc" (optional, forecast) | "ok" (nothing before you leave)
function decide(P, now, s, prices){
  const short=P.events.find(e=>e.short>0);
  const first=P.blocks[0];
  const nextDrive=P.nextDrive || P.events.find(e=>e.check);
  const day = t => { const l=dayLabel(t,now); return l==="Today"||l==="Tomorrow" ? l.toLowerCase() : l; };
  // "now", "tonight" (18:00–06:00 ahead), else "today 11:00", "tomorrow 11:00", "Sat 12:00"
  const when = t => {
    if (t<=now.getTime()+H) return "now";
    const h=new Date(t).getHours(), d=dayLabel(t,now);
    if ((d==="Today" && (h>=18 || h<6)) || (d==="Tomorrow" && h<6)) return "tonight";
    return `${day(t)} ${hm5(t)}`;
  };
  if (P.commit) return committed(P, now, s, short, nextDrive, day, when);
  if (short) return { cls:"bad", lvl:"Not enough",
    title:`Not enough time to charge for ${day(short.t)}`,
    big:`${short.need.toFixed(1)} kWh needed · ${short.short.toFixed(1)} kWh short`,
    sub:"Charge as soon as you can, or lower the reserve or trip length." };
  if (!first){
    const last=P.slots.length?P.slots[P.slots.length-1].t:now.getTime();
    return { cls:"ok", lvl:"Not needed", title:"No charging needed",
      big:`Battery ends around ${pct(P.endLvl,P.B)}% on ${DOW[new Date(last).getDay()]}`,
      sub:"Your commute is covered with your reserve intact for the days shown." };
  }
  // Charging you can do before the car next leaves; the card summarises the first session (windows within 18 h).
  const leaveAt=nextDrive ? nextDrive.t : Infinity;
  const before=P.blocks.filter(b=>b.start<leaveAt);
  const home=first.start<leaveAt;
  const sess=home ? before.filter(b=>b.start<first.start+18*H) : [first], lastW=sess[sess.length-1];
  const kwh=sess.reduce((a,b)=>a+b.kwh,0), cost=sess.reduce((a,b)=>a+b.cost,0), fc=sess.some(b=>b.fc);
  const label=`${dayLabel(first.start,now)} ${hm5(first.start)}–${hm5(lastW.end,true)}`;
  const avg=fmtKr(cost/kwh);
  const fcNote=" Hours are based on forecast prices; check again after 13:00.";
  const windows=(sess.length>1 ? ` Split into ${sess.length} windows, see the plan below.` : "")
    + (before.length>sess.length ? ` ${before.length-sess.length} more before you leave ${day(leaveAt)} ${hhmm(leaveAt)}.` : "");
  const must=(P.mustKwh||0)>0.05 && nextDrive;
  // Grid energy before the car leaves that is only a top-up (cheap price), not needed for a drive
  const fillGrid=P.slots.reduce((a,sl)=>a+(sl.fill && sl.t<leaveAt ? sl.fill : 0),0)/(s.effPct/100);
  // Compare this session's average with the same number of cheapest home hours on recent days.
  const k=Math.max(1, sess.reduce((a,b)=>a+(b.hours||Math.round((b.end-b.start)/H)),0));
  const r = home && prices ? priceRating(cost/kwh, recentDays(prices, s, now, k)) : null;
  const rate = r && { level:r.level, tag:{cheap:"Cheap", typical:"Typical", pricey:"Pricey"}[r.level],
    text:`${fc?"Expected ":""}${avg} kr/kWh beats ${r.beat} of the last ${r.n} days (cheapest ${k} home hour${k>1?"s":""} each: ${fmtKr(r.lo)}–${fmtKr(r.hi)} kr/kWh).` };
  const big=`${label} · ${kwh.toFixed(1)} kWh · ≈ ${Math.round(cost)} kr${fc?" (forecast)":""}`;
  // What to set on the car or wallbox: a charge limit (battery % at the end of the session) and timer windows.
  let setup=null;
  if (home && lastW.lvlEnd!=null){
    // The car takes limits in 10% steps from 50%; round up so the limit never stops charging early.
    // The timer then sets the amount and the limit is a safety stop.
    const planned=lastW.lvlEnd/P.B*100, limit=limitFor(lastW.lvlEnd, P.B);
    const timers=sess.map(b=>`${b.start<=now.getTime()+60e3?"now":hm5(b.start)}–${hm5(b.end,true)}`);
    let hint;
    if (sess.length>1){
      const one=oneWindow(P, sess, s, now);
      hint=`Set ${sess.length} timer windows; the limit alone would also charge in between.`
        + (one ? ` If only one window is possible, use ${one.start<=now.getTime()+60e3?"now":hm5(one.start)}–${hm5(one.end,true)} (≈ ${fmtKr(one.extra)} kr more).` : "");
    }
    else {
      const h=Math.ceil(lastW.end/H)*H, exact=limit-planned<1;
      // Prices are per hour: if the limit matches the plan, running on to the end of the hour costs the same
      hint = !exact ? `The timer sets the amount (to about ${Math.round(planned)}%); the ${limit}% limit is just a safety stop.`
        : h-lastW.end>60e3 ? `With the limit set, the timer can run until ${hhmm(h)}; prices are per hour, so it costs the same.`
        : "The limit stops charging at the right level; the timer keeps it in the cheap hours.";
    }
    setup={ limit, timers, hint };
  }
  if (must && home){
    const p=pct(P.noChargeLvl,P.B), needGrid=P.mustKwh/(s.effPct/100), planned=before.reduce((a,b)=>a+b.kwh,0);
    const without = p<=0 ? `Without charging you'd run out before getting home from ${day(nextDrive.t)}'s drive.`
      : `Without charging you'd get home from ${day(nextDrive.t)}'s drive with ${p}%, below your ${s.reserve}% reserve.`;
    // The rest is cheaper now than after leaving (later drives), a top-up while it's cheap, or both
    const topTo=`tops up to ${limitFor(lastW.lvlEnd,P.B)}% while the price is low`, allTop=fillGrid>planned-needGrid-1;
    const extra = planned-needGrid>1 ? ` At least ${needGrid.toFixed(1)} kWh is needed; the rest ${allTop ? topTo : "is cheaper before you leave than after"}.` : "";
    const top = fillGrid>1 && !allTop ? ` ${fillGrid.toFixed(1)} kWh of it ${topTo}.` : "";
    return { cls:"must", lvl:`Needed for ${day(nextDrive.t)}`, title:`Charge ${when(first.start)}`, big, rate, setup, choose:true,
      sub: without + extra + top + windows + (fc ? fcNote : ` Average ${avg} kr/kWh.`) };
  }
  if (home && !fc) return { cls:"", lvl: rate && rate.level==="cheap" ? "Optional · good price" : "Optional · cheapest ahead",
    title:`Charge ${when(first.start)}`, big, rate, setup, choose:true,
    sub: (fillGrid>before.reduce((a,b)=>a+b.kwh,0)/2 ? (nextDrive ? `Not needed for ${day(nextDrive.t)} yet, but the price is low, so it tops up.` : "The price is low, so it tops up.")
      : nextDrive ? `Not needed for ${day(nextDrive.t)} yet, but this is the cheapest time in the plan.` : "Below your always-fill price.")
      + ` Average ${avg} kr/kWh.` + windows };
  if (home) return { cls:"fc", lvl:"Forecast", title:`Probably charge ${when(first.start)}`, big, rate, setup, choose:true,
    sub:`Not needed yet, but this looks like the cheapest time. Expected ≈ ${avg} kr/kWh.` + windows + fcNote };
  return { cls:"ok", lvl:"Not needed yet",
    title:"No need to charge before you leave",
    big:`Next: ${label} · ${first.kwh.toFixed(1)} kWh${first.fc?" (forecast)":""}`,
    sub: (nextDrive ? `You get home from ${day(nextDrive.t)}'s drive with ${pct(nextDrive.lvlAfter,P.B)}%. ` : "")
      + (first.fc ? `Expected ≈ ${avg} kr/kWh. Check again after 13:00 when tomorrow's prices are published.` : `Known price ≈ ${avg} kr/kWh.`) };
}

// Card for a session the user chose (accepted plan, own timer or no charging); it holds until the car leaves.
function committed(P, now, s, short, nextDrive, day, when){
  const c=P.commit, lvl={ plan:"Accepted", manual:"Your timer", adhoc:"Charging", none:"Not charging" }[c.kind];
  const base={ committed:true, lvl, rate:null, setup:null };
  if (short) return { ...base, cls:"bad", title:`Your choice leaves ${day(short.t)} short`,
    big:`${short.short.toFixed(1)} kWh short of your ${s.reserve}% reserve`,
    sub:"Change the plan, or charge more before you leave." };
  const home = nextDrive ? `You get home from ${day(nextDrive.t)}'s drive with ${pct(nextDrive.lvlAfter,P.B)}%.` : "";
  const leave = nextDrive ? ` before you leave ${day(nextDrive.t)} ${hhmm(nextDrive.t)}` : "";
  if (c.kind==="none") return { ...base, cls:"ok", title:`No charging${leave}`,
    big: nextDrive ? `Leave with ${pct(nextDrive.lvlBefore,P.B)}%` : `Battery stays at ${pct(P.soc0,P.B)}%`, sub:home };
  const chosen=P.blocks.filter(b=>b.start<c.until);
  const timers=c.windows.filter(w=>w[1]>now.getTime()).map(([a,b])=>`${a<=now.getTime()+60e3?"now":hm5(a)}–${hm5(b,true)}`);
  const setup={ limit:c.limit, timers, hint:"" };
  if (!chosen.length) return { ...base, cls:"ok", setup, title:`No charging${leave}`,
    big: timers.length ? `The battery is already at the ${c.limit}% limit` : "The timer window has passed", sub:home };
  const first=chosen[0], last=chosen[chosen.length-1];
  const kwh=chosen.reduce((a,b)=>a+b.kwh,0), cost=chosen.reduce((a,b)=>a+b.cost,0), fc=chosen.some(b=>b.fc);
  return { ...base, cls:"", setup, title:`Charge ${when(first.start)}`,
    big:`${dayLabel(first.start,now)} ${hm5(first.start)}–${hm5(last.end,true)} · ${kwh.toFixed(1)} kWh · ≈ ${Math.round(cost)} kr${fc?" (forecast)":""} · to ${pct(last.lvlEnd,P.B)}%`,
    sub: home + (fc ? " Part of the price is a forecast." : "") };
}

/* ---------- backup ---------- */
// Undo import ({at, raw}) is offered for a day after the import, and only while nothing new has been recorded
// since (history after `at`, other than a level moved forward by rollLevel()), so it can't throw away data the user has added on the restored state
function undoValid(u, s, now){
  if (!u || !Number.isFinite(u.at) || now.getTime()-u.at>DAY) return false;
  return !(s.history || []).some(e=>e.at>u.at && !(e.k==="level" && e.how==="roll"));
}
// A backup is the whole stored state in a small wrapper. Reading one checks it like stored data on load
// (settingsFrom()), so a restore can't store anything the app wouldn't accept.
const BACKUP_VERSION = 1;
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
// { name, text }: the file for a backup made at `now`, with backupAt set to it in the data
function backupFile(s, now){
  const t=now.getTime();
  return { name:`ladeplan-backup-${dateKey(now)}.json`, text:JSON.stringify({ app:"ladeplan", version:BACKUP_VERSION, exported:t, data:{ ...s, backupAt:t } }) };
}
// { ok, s, exported, counts:{history, readings, charges} } or { ok:false, why }
function readBackup(text){
  const bad={ ok:false, why:"Not a Ladeplan backup." };
  let b; try { b=JSON.parse(String(text).trim()); } catch(e){ return bad; }
  if (!b || typeof b!=="object" || b.app!=="ladeplan" || !b.data || typeof b.data!=="object" || Array.isArray(b.data) || !Number.isFinite(b.version)) return bad;
  if (!(b.version<=BACKUP_VERSION)) return { ok:false, why:"Made by a newer version of Ladeplan." };
  const s=settingsFrom(JSON.stringify(b.data));
  return { ok:true, s, exported:b.exported,
    counts:{ history:s.history.length, readings:s.history.filter(e=>e.k==="reading").length, charges:s.charges.length } };
}
// The last-backup line in Settings, nudging from 30 days
function backupNote(s, now){
  if (s.backupAt==null) return "No backup yet.";
  const d=new Date(s.backupAt), days=Math.round((startOfDay(now)-startOfDay(d))/864e5);
  if (days>=30) return `Last backup ${days} days ago. Save one now?`;
  return `Last backup ${days<=0 ? "today" : days===1 ? "yesterday" : `${d.getDate()} ${MON[d.getMonth()]}`}.`;
}

export {
  H, DEF, STORE, LIMITS, clone, getPath, setPath, clampSetting, migrateTariffs, settingsFrom,
  pad, dateKey, DOW, shortDay, monIdx, atTime, startOfDay, addDays, hhmm, round5, hm5, dayLabel,
  SEASON, consFor, isTariffWinter, tariff, priceParts, totalPrice, wpow, features, fitModel, parsePrices, demoData, setErrand, oneWindow, recentDays, cheapLimit, priceRating, kmOn, patternKm, commuteOn, kwhFor,
  buildHours, drivesFor, plan, capEstimate, capacity, logCharge, chargeDraft, chargePrompt, readStart, fmtKr, pct, decide, LOG_MAX, drivesDone, notePlanned, levelEst, socEstimate, readingEst, rollLevel, recordHistory, addReading, addLevel, correctDrive, historyCsv, HIST_DAYS, logReading, relogKm, deviates, usableReading, readingQuestion, explainReading, addErrand, limitFor, commitFrom, timerWindow, addCharge, missedMs, driveTemp, consEstimate, stretchPts, tellErrand, errandsOn, errandTime, outShare, BACKUP_VERSION, backupFile, readBackup, backupNote, undoValid, costHistory, costDays, monthStats, effStats, tempHours, fillTemps
};

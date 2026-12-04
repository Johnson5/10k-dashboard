import test from "node:test";
import assert from "node:assert/strict";
import { biggestDays, buildDistanceSeries, buildWeeklyPlan, calculateProgress, goalPaceAtDayEnd, validateProgress } from "../src/model.js";
import { createDemoData } from "../src/demo.js";

test("progress uses fractional days in a leap year", () => {
  const result = calculateProgress(2500, new Date("2024-07-02T00:00:00Z"));
  assert.equal(result.yearFraction, 0.5);
  assert.equal(result.remainingKm, 7500);
  assert.equal(result.daysRemaining, 183);
  assert.equal(result.weeklyKmNeeded, 7500 / 183 * 7);
  assert.equal(result.dailyKmNeeded, 7500 / 183);
  assert.equal(result.paceDifferenceKm, -2500);
});

test("exceeding the goal preserves the distance percentage but needs no further riding", () => {
  const result = calculateProgress(12_000, new Date("2026-12-31T23:59:59Z"));
  assert.equal(result.remainingKm, 0);
  assert.equal(result.weeklyKmNeeded, 0);
  assert.equal(result.dailyKmNeeded, 0);
  assert.equal(result.percentage, 120);
});

test("weekly plan distributes remaining kilometers over partial and full weeks", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  const weeks = buildWeeklyPlan(8450, now);
  assert.deepEqual(weeks, [
    { week: 51, isoYear: 2026, startDate: "2026-12-14", endDate: "2026-12-20", additionalKm: 450, cumulativeKm: 8900 },
    { week: 52, isoYear: 2026, startDate: "2026-12-21", endDate: "2026-12-27", additionalKm: 700, cumulativeKm: 9600 },
    { week: 53, isoYear: 2026, startDate: "2026-12-28", endDate: "2026-12-31", additionalKm: 400, cumulativeKm: 10000 },
  ]);
  assert.equal(weeks.reduce((sum, week) => sum + week.additionalKm, 0), 1550);
  assert.equal(buildWeeklyPlan(9225, now)[0].additionalKm, 225);
  assert.equal(buildWeeklyPlan(8450, new Date("2026-12-17T12:00:00Z"))[0].endDate, "2026-12-20");
});

test("weekly plan labels ISO week-years and handles leap days and completed goals", () => {
  const lastDay = buildWeeklyPlan(9900, new Date("2018-12-31T12:00:00Z"));
  assert.deepEqual(lastDay, [
    { week: 1, isoYear: 2019, startDate: "2018-12-31", endDate: "2018-12-31", additionalKm: 100, cumulativeKm: 10000 },
  ]);
  const leap = buildWeeklyPlan(0, new Date("2024-02-29T00:00:00Z"));
  assert.equal(leap[0].startDate, "2024-02-26");
  assert.equal(leap[0].endDate, "2024-03-03");
  assert.equal(leap.at(-1).cumulativeKm, 10000);
  assert.ok(Math.abs(leap.reduce((sum, week) => sum + week.additionalKm, 0) - 10000) < 1e-8);
  assert.deepEqual(buildWeeklyPlan(10000, new Date("2026-01-01T00:00:00Z")), []);
  assert.deepEqual(buildWeeklyPlan(12000, new Date("2026-01-01T00:00:00Z")), []);
  assert.throws(() => buildWeeklyPlan(-1), TypeError);
});

test("year boundary resets the pace calendar and last-day calculations stay finite", () => {
  const start = calculateProgress(0, new Date("2027-01-01T00:00:00Z"));
  assert.equal(start.year, 2027);
  assert.equal(start.yearFraction, 0);
  assert.equal(start.daysRemaining, 365);
  const end = calculateProgress(9999, new Date("2026-12-31T23:59:59.999Z"));
  assert.ok(Number.isFinite(end.weeklyKmNeeded));
  assert.ok(end.weeklyKmNeeded > 0);
  assert.throws(() => calculateProgress(-1), TypeError);
  assert.throws(() => calculateProgress(NaN), TypeError);
});

test("steady goal pace spans each full year including leap days and reaches 10,000 at year end", () => {
  assert.equal(goalPaceAtDayEnd("2026-01-01"), 10_000 / 365);
  assert.equal(goalPaceAtDayEnd("2024-01-01"), 10_000 / 366);
  assert.equal(goalPaceAtDayEnd("2024-02-29"), 10_000 * 60 / 366);
  assert.equal(goalPaceAtDayEnd("2024-07-01"), 5000);
  assert.equal(goalPaceAtDayEnd("2024-12-31"), 10_000);
  assert.equal(goalPaceAtDayEnd("2026-12-31"), 10_000);
  assert.throws(() => goalPaceAtDayEnd("2026-02-29"), TypeError);
});

test("client rejects malformed, wrong-goal, and previous-year snapshots instead of showing false totals", () => {
  const data = createDemoData(new Date("2026-12-03T20:00:00Z"));
  assert.equal(validateProgress(data, 2026), data);
  for (const change of [{ year: 2025 }, { goalKm: 5000 }, { distanceKm: -1 }, { distanceKm: "123" }, { daysLogged: 2.5 }, { revision: null }, { updatedAt: "not a date" }]) {
    assert.throws(() => validateProgress({ ...data, ...change }, 2026));
  }
});

test("daily and weekly series fill rest days, include leap day, and never reset the cumulative total", () => {
  const { days, weeks } = buildDistanceSeries([
    { date: "2024-02-28", distanceKm: 40 },
    { date: "2024-02-29", distanceKm: 20 },
    { date: "2024-03-04", distanceKm: 80 },
  ], 2024, new Date("2024-03-05T12:00:00Z"));
  assert.equal(days.length, 65);
  assert.equal(days.find((day) => day.date === "2024-02-29").cumulativeKm, 60);
  assert.deepEqual(days.find((day) => day.date === "2024-03-02"), { date: "2024-03-02", distanceKm: 0, cumulativeKm: 60 });
  assert.equal(days.at(-1).cumulativeKm, 140);
  assert.equal(weeks.find((week) => week.date === "2024-02-26").distanceKm, 60);
  assert.deepEqual(weeks.at(-1), { date: "2024-03-04", endDate: "2024-03-05", distanceKm: 80, daysRidden: 1 });
  assert.equal(weeks.reduce((sum, week) => sum + week.distanceKm, 0), 140);
});

test("Monday-based weeks clip the first week to January 1 and include a partial current week", () => {
  const { days, weeks } = buildDistanceSeries([
    { date: "2026-01-01", distanceKm: 10 },
    { date: "2026-01-04", distanceKm: 20 },
    { date: "2026-01-05", distanceKm: 30 },
  ], 2026, new Date("2026-01-06T00:00:00Z"));
  assert.equal(days.length, 6);
  assert.deepEqual(weeks, [
    { date: "2026-01-01", endDate: "2026-01-04", distanceKm: 30, daysRidden: 2 },
    { date: "2026-01-05", endDate: "2026-01-06", distanceKm: 30, daysRidden: 1 },
  ]);
  const januaryFirst = buildDistanceSeries([], 2026, new Date("2026-01-01T00:00:00Z"));
  assert.equal(januaryFirst.days.length, 1);
  assert.equal(januaryFirst.weeks[0].distanceKm, 0);
  assert.equal(januaryFirst.days[0].cumulativeKm, 0);
});

test("biggest days rank combined daily distances without mutating chronological history", () => {
  const days = Array.from({ length: 7 }, (_, index) => ({ date: `2026-01-0${index + 1}`, distanceKm: index * 10 }));
  const ranked = biggestDays(days);
  assert.equal(ranked.length, 5);
  assert.equal(ranked[0].date, "2026-01-07");
  assert.equal(days[0].date, "2026-01-01");
  assert.deepEqual(biggestDays([{ date: "2026-01-01", distanceKm: 0 }]), []);
  assert.equal(biggestDays([{ date: "2026-01-01", distanceKm: 10 }, { date: "2026-01-02", distanceKm: 10 }])[0].date, "2026-01-02");
});

test("history validation rejects mismatched totals, duplicate/invalid days and unsupported precision", () => {
  const data = createDemoData(new Date("2026-12-03T20:00:00Z"));
  for (const change of [
    { schemaVersion: 1 },
    { dailyDistances: [] },
    { dailyDistances: [...data.dailyDistances, data.dailyDistances[0]] },
    { dailyDistances: [{ date: "2026-02-30", distanceKm: data.distanceKm }] },
    { daysLogged: 0 },
    { updatedAt: null },
    { dailyDistances: [{ date: "2026-01-01", distanceKm: 1.0001 }], distanceKm: 1.0001, daysLogged: 1 },
  ]) assert.throws(() => validateProgress({ ...data, ...change }, 2026));
});

test("demo chart history is explicitly consistent with its headline total, including January 1", () => {
  for (const date of ["2026-01-01T00:00:00Z", "2026-12-03T20:00:00Z"]) {
    const now = new Date(date);
    const data = validateProgress(createDemoData(now), 2026);
    const series = buildDistanceSeries(data.dailyDistances, data.year, now);
    assert.ok(Math.abs(series.days.at(-1).cumulativeKm - data.distanceKm) < 0.000001);
    assert.equal(data.dailyDistances.filter((day) => day.distanceKm > 0).length, data.daysLogged);
  }
});

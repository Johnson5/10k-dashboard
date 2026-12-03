import test from "node:test";
import assert from "node:assert/strict";
import { prepareImport, readCsv } from "../src/csv.js";

const now = new Date("2026-12-03T20:00:00Z");
function prepare(text, options = {}) {
  const csv = readCsv(text);
  return prepareImport(csv, { ...csv, unit: "km", ...options }, now);
}

const activities = '\uFEFFActivity ID,Activity Date,Activity Name,Activity Type,Distance,Distance\r\n' +
  '1,"Dec 1, 2026, 8:00:00 AM","Morning, ""coffee""\nloop",Ride,12.5,12500\r\n' +
  '2,"Dec 1, 2026, 9:00:00 AM",Trainer,Virtual Ride,7.25,7250\r\n' +
  '1,"Dec 1, 2026, 8:00:00 AM",Repeated,Ride,12.5,12500\r\n' +
  '3,not-a-date,Run,Run,10,10000\r\n' +
  '4,"Dec 1, 2025, 8:00:00 AM",Old,Ride,10,10000\r\n' +
  '5,"Dec 31, 2026, 8:00:00 AM",Future,Ride,10,10000\r\n' +
  '6,"2 Dec 2026, 08:00:00",Electric,E-Bike Ride,42.125,42125\r\n';

test("quoted fields, escaped quotes, BOM, CRLF and duplicate column headers are parsed without losing columns", () => {
  const csv = readCsv(activities);
  assert.equal(csv.rows.length, 7);
  assert.equal(csv.rows[0][2], 'Morning, "coffee"\nloop');
  assert.equal(csv.headers[4], "Distance");
  assert.equal(csv.headers[5], "Distance");
  assert.equal(csv.dateColumn, 1);
  assert.equal(csv.distanceColumn, 4);
  assert.equal(csv.typeColumn, 3);
});

test("Strava exports aggregate cycling by day, deduplicate IDs and explicitly count excluded rows", () => {
  const result = prepare(activities);
  assert.deepEqual(result.days, [{ date: "2026-12-01", distanceKm: 19.75 }, { date: "2026-12-02", distanceKm: 42.125 }]);
  assert.deepEqual(result.stats, { cyclingRows: 3, skippedSports: 1, skippedYears: 1, skippedFuture: 1, duplicates: 1 });
  assert.equal(result.missingIds, false);
  assert.deepEqual(prepare(activities, { distanceColumn: 5, unit: "m" }), result);
  assert.throws(() => prepare(activities, { typeColumn: -1 }), /activity-type column/);
});

test("distance units are required, not guessed; miles convert to the nearest meter", () => {
  const csv = "date,distanceKm\n2026-01-01,10";
  assert.throws(() => prepare(csv, { unit: "" }), /Choose the distance unit/);
  assert.throws(() => prepare(csv, { unit: "yards" }), /Choose the distance unit/);
  assert.equal(prepare(csv, { unit: "mi" }).days[0].distanceKm, 16.093);
  assert.equal(prepare(csv, { unit: "m" }).days[0].distanceKm, 0.01);
});

test("simple daily CSVs and semicolon decimal commas work; dates stay as written rather than shifting timezone", () => {
  const result = prepare("date;distanceKm\n2026-01-02T00:30:00+02:00;12,5\n2026-01-02;7,75\n2026-01-03;0");
  assert.deepEqual(result.days, [{ date: "2026-01-02", distanceKm: 20.25 }, { date: "2026-01-03", distanceKm: 0 }]);
  assert.equal(result.missingIds, true);
  assert.deepEqual(prepare("date\tdistanceKm\n2026-02-01\t0.1").days, [{ date: "2026-02-01", distanceKm: 0.1 }]);
});

test("ambiguous numeric dates, impossible dates, negative/malformed distances and incorrect units fail before importing", () => {
  for (const date of ["02/03/2026", "2026-02-30", "31 Feb 2026"]) {
    assert.throws(() => prepare(`date,distanceKm\n${date},10`), /CSV row 2/);
  }
  for (const distance of ["-1", "unknown", "Infinity", "10000.01", '"1,234"']) {
    assert.throws(() => prepare(`date,distanceKm\n2026-01-01,${distance}`), /CSV row 2/);
  }
  assert.throws(() => prepare("date,distanceKm\n2026-01-01,6000\n2026-01-01,6000"), /daily total exceeds/);
  assert.throws(() => prepare("date,distanceKm\n2026-01-01,10\n2026-01-02,bad"), /CSV row 3/);
});

test("conflicting duplicate activity IDs are errors rather than silently choosing one distance", () => {
  assert.throws(() => prepare("Activity ID,Activity Date,Activity Type,Distance\n1,2026-01-01,Ride,10\n1,2026-01-01,Ride,20"), /conflicting duplicate activity ID/);
});

test("malformed CSV and invalid column mappings fail with actionable errors", () => {
  for (const text of ['date,distance\n"2026-01-01,10', "date,distance\n2026-01-01,10,extra", 'date,distance\n2026-01-01,"10"x', "date,distance\n", "\0date,distance\nx,y"]) {
    assert.throws(() => readCsv(text));
  }
  assert.throws(() => prepare("date,distanceKm\n2026-01-01,10", { distanceColumn: 0 }), /separate date/);
  assert.throws(() => prepare("date,distanceKm\n2026-01-01,10", { dateColumn: 99 }), /separate date/);
});

test("a file with only other sports, previous-year rows or future dates doesn't pretend to import zero", () => {
  assert.throws(() => prepare("Activity Date,Activity Type,Distance\n2026-01-01,Run,10\n2025-01-01,Ride,20\n2026-12-31,Ride,20"), /No current-year cycling distances/);
});

test("Dutch Strava export detects columns, parses Dutch dates and decimal commas, and filters activities", () => {
  const csv = readCsv('Activiteits-ID,Datum van activiteit,Naam activiteit,Activiteitstype,Afstand,Afstand,Type\r\n' +
    '1,"3 mrt 2026, 12:34:56",Example,Fietsrit,"12,50",12500.0,\r\n' +
    '2,"4 mei 2026, 12:34:56",Example,Virtuele fietsrit,"7,25",7250.0,\r\n' +
    '3,"5 okt 2026, 12:34:56",Example,Fietsrit,"10,01",10010.0,\r\n' +
    '4,"6 okt 2026, 12:34:56",Example,Hardloopsessie,"99,00",99000.0,\r\n' +
    '1,"3 mrt 2026, 12:34:56",Duplicate,Fietsrit,"12,50",12500.0,\r\n');
  assert.deepEqual([csv.dateColumn, csv.distanceColumn, csv.typeColumn, csv.idColumn], [1, 4, 3, 0]);
  const result = prepareImport(csv, { ...csv, unit: "km" }, now);
  assert.deepEqual(result.days, [
    { date: "2026-03-03", distanceKm: 12.5 },
    { date: "2026-05-04", distanceKm: 7.25 },
    { date: "2026-10-05", distanceKm: 10.01 },
  ]);
  assert.equal(result.stats.skippedSports, 1);
  assert.equal(result.stats.duplicates, 1);
  assert.deepEqual(prepareImport(csv, { ...csv, distanceColumn: 5, unit: "m" }, now).days, result.days);
  assert.throws(() => prepareImport(csv, { ...csv, typeColumn: -1, unit: "km" }, now), /activity-type column/);
  assert.deepEqual(prepare('Datum van activiteit,Activiteitstype,Afstand\n"7 maart 2026, 12:00:00",Fietsrit,"1,50"').days,
    [{ date: "2026-03-07", distanceKm: 1.5 }]);
  assert.throws(() => prepare('Datum van activiteit,Activiteitstype,Afstand\n"7 maartfoo 2026, 12:00:00",Fietsrit,"1,50"'), /CSV row 2/);
});

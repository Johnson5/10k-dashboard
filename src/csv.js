import { isCalendarDate, MAX_DAILY_KM, toMeters } from "./model.js";

const cyclingTypes = new Set(["ride", "virtualride", "mountainbikeride", "gravelride", "ebikeride", "emountainbikeride", "handcycle", "velomobile", "cycling", "indoorcycling", "fietsrit", "virtuelefietsrit"]);
const normalize = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const months = [
  ["jan", "january", "januari"], ["feb", "february", "februari"],
  ["mar", "march", "mrt", "maart"], ["apr", "april"], ["may", "mei"],
  ["jun", "june", "juni"], ["jul", "july", "juli"], ["aug", "august", "augustus"],
  ["sep", "sept", "september"], ["oct", "october", "okt", "oktober"],
  ["nov", "november"], ["dec", "december"],
];

export function readCsv(text) {
  if (typeof text !== "string" || text.length > 20 * 1024 * 1024) throw new Error("Choose a CSV smaller than 20 MB.");
  if (text.includes("\0")) throw new Error("This file isn't UTF-8 CSV. Export or save it as UTF-8 first.");
  text = text.replace(/^\uFEFF/, "");
  const counts = new Map([[",", 0], [";", 0], ["\t", 0]]);
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { index++; continue; }
      quoted = !quoted;
    } else if (!quoted) {
      if (char === "\n" || char === "\r") break;
      if (counts.has(char)) counts.set(char, counts.get(char) + 1);
    }
  }
  const delimiter = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  if (!counts.get(delimiter)) throw new Error("The CSV needs a header and separate date/distance columns.");
  const records = [];
  let row = [], cell = "", inQuotes = false, closedQuote = false;
  const field = () => { row.push(cell); cell = ""; closedQuote = false; };
  const record = () => {
    field();
    if (row.some((value) => value.trim() !== "")) records.push(row);
    if (records.length > 50_001) throw new Error("The CSV exceeds the 50,000-row import limit.");
    row = [];
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') { cell += '"'; index++; }
        else { inQuotes = false; closedQuote = true; }
      } else cell += char;
    } else if (char === delimiter) field();
    else if (char === "\r" || char === "\n") {
      record();
      if (char === "\r" && text[index + 1] === "\n") index++;
    } else if (closedQuote) {
      if (char !== " " && char !== "\t") throw new Error("Unexpected text after a quoted CSV field.");
    } else if (char === '"') {
      if (cell.length) throw new Error("Unexpected quote in an unquoted CSV field.");
      inQuotes = true;
    } else cell += char;
  }
  if (inQuotes) throw new Error("The CSV contains an unclosed quoted field.");
  if (cell.length || row.length || closedQuote) record();
  if (records.length < 2) throw new Error("The CSV has no data rows.");
  const headers = records.shift().map((header) => header.trim());
  if (records.some((record) => record.length !== headers.length)) throw new Error("A CSV row has a different number of columns than the header.");
  const find = (names) => {
    for (const name of names) {
      const index = headers.findIndex((header) => normalize(header) === name);
      if (index !== -1) return index;
    }
    return -1;
  };
  return {
    headers,
    rows: records,
    delimiter,
    dateColumn: find(["activitydate", "datumvanactiviteit", "date", "startdate", "startdatelocal"]),
    distanceColumn: find(["distance", "afstand", "distancekm", "distancekilometers", "distancemetres", "distancemeters", "distancemiles"]),
    typeColumn: find(["activitytype", "activiteitstype", "sporttype", "type"]),
    idColumn: find(["activityid", "activiteitsid", "id"]),
  };
}

function calendarDate(value, row) {
  const text = value.trim();
  let match = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(text);
  let date;
  if (match) date = `${match[1]}-${match[2]}-${match[3]}`;
  else {
    match = /^([a-z]+)\s+(\d{1,2}),?\s+(\d{4})(?:[,\s].*)?$/i.exec(text);
    const monthNumber = (name) => months.findIndex((month) => month.includes(name.toLowerCase())) + 1;
    let month, day, year;
    if (match) { month = monthNumber(match[1]); day = match[2]; year = match[3]; }
    else {
      match = /^(\d{1,2})\s+([a-z]+)\s+(\d{4})(?:[,\s].*)?$/i.exec(text);
      if (match) { day = match[1]; month = monthNumber(match[2]); year = match[3]; }
    }
    if (match && month) date = `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
  }
  if (!isCalendarDate(date)) throw new Error(`CSV row ${row}: use ISO dates (YYYY-MM-DD) or English/Dutch month names; ambiguous numeric dates aren't guessed.`);
  return date;
}

export function prepareImport(csv, options, now = new Date()) {
  const { dateColumn, distanceColumn, typeColumn, unit } = options;
  const column = (index) => Number.isInteger(index) && index >= 0 && index < csv.headers.length;
  if (!column(dateColumn) || !column(distanceColumn) || dateColumn === distanceColumn ||
      !(typeColumn === -1 || column(typeColumn)) || typeColumn === dateColumn || typeColumn === distanceColumn) {
    throw new Error("Select separate date, distance and activity-type columns.");
  }
  if (!["km", "m", "mi"].includes(unit)) throw new Error("Choose the distance unit explicitly; it won't be guessed.");
  if (csv.idColumn !== -1 && typeColumn === -1) throw new Error("An activity export needs its activity-type column so runs and other sports aren't imported.");
  const year = now.getUTCFullYear();
  const today = now.toISOString().slice(0, 10);
  const days = new Map(), ids = new Map();
  const stats = { cyclingRows: 0, skippedSports: 0, skippedYears: 0, skippedFuture: 0, duplicates: 0 };
  csv.rows.forEach((row, index) => {
    if (typeColumn !== -1 && !cyclingTypes.has(normalize(row[typeColumn]))) { stats.skippedSports++; return; }
    const date = calendarDate(row[dateColumn], index + 2);
    if (!date.startsWith(`${year}-`)) { stats.skippedYears++; return; }
    if (date > today) { stats.skippedFuture++; return; }
    let raw = row[distanceColumn].trim();
    const dutchDistance = normalize(csv.headers[dateColumn]) === "datumvanactiviteit" &&
      normalize(csv.headers[distanceColumn]) === "afstand";
    if ((csv.delimiter === ";" || dutchDistance) && /^\d+,\d+$/.test(raw)) raw = raw.replace(",", ".");
    if (!/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw)) throw new Error(`CSV row ${index + 2}: distance must be a non-negative number without thousands separators.`);
    const value = Number(raw);
    const meters = Math.round(value * (unit === "km" ? 1000 : unit === "mi" ? 1609.344 : 1));
    if (!Number.isSafeInteger(meters) || meters > toMeters(MAX_DAILY_KM)) throw new Error(`CSV row ${index + 2}: distance is too large. Check the selected column and units.`);
    const id = csv.idColumn === -1 ? "" : row[csv.idColumn].trim();
    if (id && ids.has(id)) {
      if (ids.get(id) !== `${date}:${meters}`) throw new Error(`CSV row ${index + 2}: conflicting duplicate activity ID. Check the export before importing.`);
      stats.duplicates++;
      return;
    }
    if (id) ids.set(id, `${date}:${meters}`);
    const combined = (days.get(date) || 0) + meters;
    if (combined > toMeters(MAX_DAILY_KM)) throw new Error(`CSV row ${index + 2}: daily total exceeds ${MAX_DAILY_KM} km. Check the units.`);
    days.set(date, combined);
    stats.cyclingRows++;
  });
  if (!days.size) throw new Error(`No current-year cycling distances were found for ${year}. Check your columns and activity types.`);
  return {
    days: [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, meters]) => ({ date, distanceKm: meters / 1000 })),
    stats,
    missingIds: csv.idColumn === -1,
  };
}

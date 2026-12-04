export const GOAL_KM = 10_000;
export const MAX_DAILY_KM = 10_000;
export const toMeters = (kilometers) => Math.round(kilometers * 1000);

export function isCalendarDate(date) {
  return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(`${date}T00:00:00Z`)) &&
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}

export function calculateProgress(distanceKm, now = new Date()) {
  if (!Number.isFinite(distanceKm) || distanceKm < 0 || !Number.isFinite(now.getTime())) {
    throw new TypeError("Progress needs a non-negative distance and a valid date.");
  }
  const year = now.getUTCFullYear();
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  const yearFraction = Math.max(0, Math.min(1, (now.getTime() - start) / (end - start)));
  const daysRemaining = Math.max(0, (end - now.getTime()) / 86_400_000);
  const remainingKm = Math.max(0, GOAL_KM - distanceKm);
  return {
    year,
    remainingKm,
    percentage: distanceKm / GOAL_KM * 100,
    yearFraction,
    daysRemaining,
    dailyKmNeeded: remainingKm === 0 ? 0 : remainingKm / daysRemaining,
    weeklyKmNeeded: remainingKm === 0 ? 0 : remainingKm / daysRemaining * 7,
    paceDifferenceKm: distanceKm - GOAL_KM * yearFraction,
  };
}

export function buildWeeklyPlan(distanceKm, now = new Date()) {
  const progress = calculateProgress(distanceKm, now);
  if (progress.remainingKm === 0) return [];

  const dayMs = 86_400_000;
  const yearStart = Date.UTC(progress.year, 0, 1);
  const yearEnd = Date.UTC(progress.year + 1, 0, 1);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  let monday = today - (now.getUTCDay() + 6) % 7 * dayMs;
  const weeks = [];

  while (monday < yearEnd) {
    const end = Math.min(monday + 7 * dayMs, yearEnd);
    const from = Math.max(now.getTime(), monday, yearStart);
    const thursday = new Date(monday + 3 * dayMs);
    const isoYear = thursday.getUTCFullYear();
    const firstThursday = Date.UTC(isoYear, 0, 4);
    const firstMonday = firstThursday - (new Date(firstThursday).getUTCDay() + 6) % 7 * dayMs;
    weeks.push({
      week: Math.floor((monday - firstMonday) / (7 * dayMs)) + 1,
      isoYear,
      startDate: new Date(Math.max(monday, yearStart)).toISOString().slice(0, 10),
      endDate: new Date(end - dayMs).toISOString().slice(0, 10),
      additionalKm: progress.remainingKm * (end - from) / (yearEnd - now.getTime()),
      cumulativeKm: distanceKm + progress.remainingKm * (end - now.getTime()) / (yearEnd - now.getTime()),
    });
    monday += 7 * dayMs;
  }
  return weeks;
}

export function goalPaceAtDayEnd(date) {
  if (!isCalendarDate(date)) throw new TypeError("Goal pace needs a valid calendar date.");
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  const year = new Date(timestamp).getUTCFullYear();
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  return GOAL_KM * (timestamp + 86_400_000 - start) / (end - start);
}

export function validateProgress(data, year = new Date().getUTCFullYear()) {
  if (!data || data.year !== year || data.goalKm !== GOAL_KM || !Number.isFinite(data.distanceKm) || data.distanceKm < 0 ||
      !Number.isSafeInteger(data.revision) || data.revision < 0 || !Number.isInteger(data.daysLogged) || data.daysLogged < 0 ||
      !(data.updatedAt === null || typeof data.updatedAt === "string" && Number.isFinite(Date.parse(data.updatedAt)))) {
    throw new Error("The server returned invalid or out-of-date cycling data.");
  }
  if (data.schemaVersion !== 3 || !Array.isArray(data.dailyDistances)) {
    throw new Error("Update the Worker to enable manual mileage tracking.");
  }
  const days = data.dailyDistances;
  if (days.length > 366 || !days.every((day, index) => day && isCalendarDate(day.date) && day.date.startsWith(`${year}-`) &&
      Number.isFinite(day.distanceKm) && day.distanceKm >= 0 && day.distanceKm <= MAX_DAILY_KM &&
      Math.abs(day.distanceKm * 1000 - toMeters(day.distanceKm)) <= 0.000001 &&
      (index === 0 || day.date > days[index - 1].date))) {
    throw new Error("The server returned invalid daily distance history.");
  }
  if ((days.length > 0 && data.updatedAt === null) ||
      Math.abs(data.distanceKm * 1000 - toMeters(data.distanceKm)) > 0.000001 ||
      days.reduce((sum, day) => sum + toMeters(day.distanceKm), 0) !== toMeters(data.distanceKm) ||
      days.filter((day) => day.distanceKm > 0).length !== data.daysLogged) {
    throw new Error("Distance history doesn't match the annual totals.");
  }
  return data;
}

export function buildDistanceSeries(dailyDistances, year, now = new Date()) {
  const dayMs = 86_400_000;
  const start = Date.UTC(year, 0, 1);
  const lastDay = Math.min(Date.UTC(year + 1, 0, 1) - dayMs,
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const recorded = new Map(dailyDistances.map((day) => [day.date, day]));
  const days = [];
  const weeks = [];
  let cumulativeKm = 0;
  for (let timestamp = start; timestamp <= lastDay; timestamp += dayMs) {
    const date = new Date(timestamp).toISOString().slice(0, 10);
    const day = recorded.get(date);
    const distanceKm = day?.distanceKm ?? 0;
    cumulativeKm += distanceKm;
    days.push({ date, distanceKm, cumulativeKm });
    const monday = timestamp - (new Date(timestamp).getUTCDay() + 6) % 7 * dayMs;
    const weekStart = new Date(Math.max(start, monday)).toISOString().slice(0, 10);
    if (weeks.at(-1)?.date !== weekStart) weeks.push({ date: weekStart, endDate: date, distanceKm: 0, daysRidden: 0 });
    const week = weeks.at(-1);
    week.endDate = date;
    week.distanceKm += distanceKm;
    if (distanceKm > 0) week.daysRidden++;
  }
  return { days, weeks };
}

export function biggestDays(dailyDistances) {
  return dailyDistances.filter((day) => day.distanceKm > 0).sort((a, b) => b.distanceKm - a.distanceKm || b.date.localeCompare(a.date)).slice(0, 5);
}

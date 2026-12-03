export const GOAL_KM = 10_000;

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

export function validateProgress(data, year = new Date().getUTCFullYear()) {
  if (!data || data.year !== year || data.goalKm !== GOAL_KM ||
      !["distanceKm", "rideCount", "movingTimeSeconds", "elevationGainMeters"].every(
        (key) => Number.isFinite(data[key]) && data[key] >= 0,
      ) || !Number.isInteger(data.rideCount) ||
      typeof data.updatedAt !== "string" || !Number.isFinite(Date.parse(data.updatedAt))) {
    throw new Error("The server returned invalid or out-of-date cycling data.");
  }
  if (data.schemaVersion !== 2 || !Array.isArray(data.dailyDistances) || !Array.isArray(data.largestRides)) {
    throw new Error("Update the Worker to enable distance history and ride rankings.");
  }
  const validDate = (date) => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    date.startsWith(`${year}-`) && Number.isFinite(Date.parse(`${date}T00:00:00Z`)) &&
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
  const validDistance = (distance) => Number.isFinite(distance) && distance >= 0;
  const days = data.dailyDistances;
  if (days.length > 366 || !days.every((day, index) => day && validDate(day.date) &&
      validDistance(day.distanceKm) && Number.isInteger(day.rideCount) && day.rideCount > 0 &&
      (index === 0 || day.date > days[index - 1].date))) {
    throw new Error("The server returned invalid daily distance history.");
  }
  const tolerance = Math.max(0.000001, data.distanceKm * 1e-9);
  if (Math.abs(days.reduce((sum, day) => sum + day.distanceKm, 0) - data.distanceKm) > tolerance ||
      days.reduce((sum, day) => sum + day.rideCount, 0) !== data.rideCount) {
    throw new Error("Distance history doesn't match the annual totals.");
  }
  const dayTotals = new Map(days.map((day) => [day.date, day.distanceKm]));
  if (data.largestRides.length !== Math.min(5, data.rideCount) ||
      !data.largestRides.every((ride, index) => ride && validDate(ride.date) && validDistance(ride.distanceKm) &&
        dayTotals.has(ride.date) && ride.distanceKm <= dayTotals.get(ride.date) + tolerance &&
        (index === 0 || ride.distanceKm <= data.largestRides[index - 1].distanceKm))) {
    throw new Error("The server returned invalid ride rankings.");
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
    const rideCount = day?.rideCount ?? 0;
    cumulativeKm += distanceKm;
    days.push({ date, distanceKm, rideCount, cumulativeKm });
    const monday = timestamp - (new Date(timestamp).getUTCDay() + 6) % 7 * dayMs;
    const weekStart = new Date(Math.max(start, monday)).toISOString().slice(0, 10);
    if (weeks.at(-1)?.date !== weekStart) weeks.push({ date: weekStart, endDate: date, distanceKm: 0, rideCount: 0 });
    const week = weeks.at(-1);
    week.endDate = date;
    week.distanceKm += distanceKm;
    week.rideCount += rideCount;
  }
  return { days, weeks };
}

export function biggestDays(dailyDistances) {
  return [...dailyDistances].sort((a, b) => b.distanceKm - a.distanceKm || b.date.localeCompare(a.date)).slice(0, 5);
}

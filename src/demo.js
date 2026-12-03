import { GOAL_KM } from "./model.js";

export function createDemoData(now = new Date()) {
  const year = now.getUTCFullYear();
  const start = Date.UTC(year, 0, 1);
  const daysElapsed = Math.floor((Date.UTC(year, now.getUTCMonth(), now.getUTCDate()) - start) / 86_400_000);
  const weights = Array.from({ length: 126 }, (_, index) => 20 + index * 37 % 85 + (index % 23 === 0 ? 100 : 0));
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  const days = new Map();
  const rides = [];
  let metersRemaining = 6_842_700;
  weights.forEach((weight, index) => {
    const meters = index === weights.length - 1 ? metersRemaining : Math.round(weight / totalWeight * 6_842_700);
    metersRemaining -= meters;
    const dayOffset = Math.round(Math.floor(index * 0.8) / Math.floor((weights.length - 1) * 0.8) * daysElapsed);
    const date = new Date(start + dayOffset * 86_400_000).toISOString().slice(0, 10);
    const day = days.get(date) || { date, distanceKm: 0, rideCount: 0 };
    day.distanceKm += meters / 1000;
    day.rideCount++;
    days.set(date, day);
    rides.push({ date, distanceKm: meters / 1000 });
  });
  return {
    schemaVersion: 2,
    year,
    goalKm: GOAL_KM,
    distanceKm: 6842.7,
    rideCount: rides.length,
    movingTimeSeconds: 985680,
    elevationGainMeters: 48250,
    updatedAt: now.toISOString(),
    dailyDistances: [...days.values()],
    largestRides: rides.sort((a, b) => b.distanceKm - a.distanceKm || b.date.localeCompare(a.date)).slice(0, 5),
  };
}

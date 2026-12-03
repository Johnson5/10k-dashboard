import { GOAL_KM } from "./model.js";

export function createDemoData(now = new Date()) {
  const year = now.getUTCFullYear();
  const start = Date.UTC(year, 0, 1);
  const daysElapsed = Math.floor((Date.UTC(year, now.getUTCMonth(), now.getUTCDate()) - start) / 86_400_000);
  const weights = Array.from({ length: 126 }, (_, index) => 20 + index * 37 % 85 + (index % 23 === 0 ? 100 : 0));
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  const days = new Map();
  let metersRemaining = 6_842_700;
  weights.forEach((weight, index) => {
    const meters = index === weights.length - 1 ? metersRemaining : Math.round(weight / totalWeight * 6_842_700);
    metersRemaining -= meters;
    const dayOffset = Math.round(Math.floor(index * 0.8) / Math.floor((weights.length - 1) * 0.8) * daysElapsed);
    const date = new Date(start + dayOffset * 86_400_000).toISOString().slice(0, 10);
    const day = days.get(date) || { date, distanceKm: 0 };
    day.distanceKm += meters / 1000;
    days.set(date, day);
  });
  return {
    schemaVersion: 3,
    year,
    goalKm: GOAL_KM,
    distanceKm: 6842.7,
    daysLogged: days.size,
    revision: 0,
    updatedAt: now.toISOString(),
    dailyDistances: [...days.values()].map(({ date, distanceKm }) => ({ date, distanceKm: Math.round(distanceKm * 1000) / 1000 })),
  };
}

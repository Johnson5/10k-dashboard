import { GOAL_KM, isCalendarDate, MAX_DAILY_KM, toMeters } from "../src/model.js";

class ServiceError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      ...headers,
    },
  });
}

function failure(error) {
  const code = error instanceof ServiceError ? error.code : "INTERNAL_ERROR";
  console.error("Mileage Worker error", code, error instanceof ServiceError ? "" : error);
  return json({ error: code }, error instanceof ServiceError ? error.status : 500);
}

async function secretEquals(actual, expected) {
  const digest = async (value) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(actual), digest(expected)]);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

async function readJson(request) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") {
    throw new ServiceError("JSON_REQUIRED", 415);
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ServiceError("INVALID_JSON");
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 65_536) {
      await reader.cancel();
      throw new ServiceError("REQUEST_TOO_LARGE", 413);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new ServiceError("INVALID_JSON");
    return data;
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) throw new ServiceError("INVALID_JSON");
    throw error;
  }
}

function validateDay(day, today, currentYearOnly = true) {
  if (!day || !isCalendarDate(day.date) || day.date > today ||
      (currentYearOnly && !day.date.startsWith(today.slice(0, 4)))) throw new ServiceError("INVALID_DATE");
  if (typeof day.distanceKm !== "number" || !Number.isFinite(day.distanceKm) ||
      day.distanceKm < 0 || day.distanceKm > MAX_DAILY_KM ||
      Math.abs(day.distanceKm * 1000 - toMeters(day.distanceKm)) > 0.000001) {
    throw new ServiceError("INVALID_DISTANCE");
  }
  return { date: day.date, meters: toMeters(day.distanceKm) };
}

function connection(env) {
  return env.STRAVA_CONNECTION.get(env.STRAVA_CONNECTION.idFromName("owner"));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      const dayRoute = /^\/admin\/days\/\d{4}-\d{2}-\d{2}$/.test(url.pathname);
      const admin = url.pathname === "/admin/session" || url.pathname === "/admin/import" || dayRoute;
      if (url.pathname !== "/api/progress" && !admin) {
        if (/^\/(?:api|admin|auth)(?:\/|$)/.test(url.pathname)) return json({ error: "NOT_FOUND" }, 404);
        return await env.ASSETS.fetch(request);
      }
      const origin = request.headers.get("Origin");
      if (origin && origin !== url.origin) return json({ error: "ORIGIN_NOT_ALLOWED" }, 403);
      const allowed = !admin ? ["GET", "OPTIONS"] : dayRoute ? ["PUT", "DELETE"]
        : url.pathname === "/admin/import" ? ["POST"] : ["GET"];
      if (!allowed.includes(request.method)) return json({ error: "METHOD_NOT_ALLOWED" }, 405, { Allow: allowed.join(", ") });
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { Allow: "GET, OPTIONS" } });
      if (admin) {
        if (typeof env.ADMIN_TOKEN !== "string" || env.ADMIN_TOKEN.length < 32) {
          throw new ServiceError("ADMIN_SETUP_REQUIRED", 503);
        }
        if (!await secretEquals(request.headers.get("Authorization") || "", `Bearer ${env.ADMIN_TOKEN}`)) {
          return json({ error: "UNAUTHORIZED" }, 401);
        }
        if (url.pathname === "/admin/session") return json({ ok: true });
      }
      return await connection(env).fetch(request);
    } catch (error) {
      return failure(error);
    }
  },
};

// Keep the deployed class/binding names to preserve the existing Durable Object.
export class StravaConnection {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async initialize() {
    if (await this.ctx.storage.get("manualInitialized")) return;
    await this.ctx.storage.transaction(async (storage) => {
      const legacy = await storage.get("progress");
      if (legacy && (legacy.schemaVersion !== 2 || !Array.isArray(legacy.dailyDistances))) {
        throw new ServiceError("LEGACY_DATA_INVALID", 503);
      }
      if (legacy?.schemaVersion === 2 && Array.isArray(legacy.dailyDistances)) {
        const key = `ledger:${legacy.year}`;
        if (!await storage.get(key)) {
          const today = new Date().toISOString().slice(0, 10);
          let days;
          try {
            days = legacy.dailyDistances.map((day) => validateDay({
              date: day.date, distanceKm: typeof day.distanceKm === "number" ? toMeters(day.distanceKm) / 1000 : NaN,
            }, today, false));
          } catch (error) {
            if (error instanceof ServiceError) throw new ServiceError("LEGACY_DATA_INVALID", 503);
            throw error;
          }
          if (!Number.isInteger(legacy.year) || days.length > 366 || new Set(days.map((day) => day.date)).size !== days.length ||
              typeof legacy.updatedAt !== "string" || !Number.isFinite(Date.parse(legacy.updatedAt)) ||
              days.some((day) => !day.date.startsWith(`${legacy.year}-`))) {
            throw new ServiceError("LEGACY_DATA_INVALID", 503);
          }
          await storage.put(key, { revision: 1, days: days.sort((a, b) => a.date.localeCompare(b.date)), updatedAt: legacy.updatedAt });
        }
      }
      await storage.delete(["tokens", "oauthState", "progress", "syncFailure"]);
      await storage.put("manualInitialized", true);
    });
    await this.ctx.storage.deleteAlarm();
  }

  async alarm() {
    await this.ctx.storage.delete(["tokens", "oauthState"]);
  }

  async fetch(request) {
    return this.ctx.blockConcurrencyWhile(async () => {
      try {
        await this.initialize();
        const url = new URL(request.url);
        const year = new Date().getUTCFullYear();
        const key = `ledger:${year}`;
        const state = await this.ctx.storage.get(key) || { revision: 0, days: [], updatedAt: null };
        if (url.pathname === "/api/progress") return json(this.progress(state, year));
        const data = await readJson(request);
        if (!Number.isSafeInteger(data.expectedRevision) || data.expectedRevision < 0) throw new ServiceError("REVISION_REQUIRED");
        if (data.expectedRevision !== state.revision) throw new ServiceError("CONFLICT", 409);
        const today = new Date().toISOString().slice(0, 10);
        const days = new Map(state.days.map((day) => [day.date, day]));
        let changed = false;
        let importResult;
        if (url.pathname === "/admin/import") {
          if (!["keep", "replace"].includes(data.mode) || !Array.isArray(data.days) || !data.days.length || data.days.length > 366) {
            throw new ServiceError("INVALID_IMPORT");
          }
          const validated = data.days.map((day) => validateDay(day, today));
          if (new Set(validated.map((day) => day.date)).size !== validated.length) throw new ServiceError("DUPLICATE_DATES");
          importResult = { inserted: 0, updated: 0, skipped: 0 };
          for (const day of validated) {
            const existing = days.get(day.date);
            if (existing && (data.mode === "keep" || existing.meters === day.meters)) { importResult.skipped++; continue; }
            importResult[existing ? "updated" : "inserted"]++;
            days.set(day.date, day);
            changed = true;
          }
        } else {
          const date = url.pathname.slice("/admin/days/".length);
          const day = validateDay({ date, distanceKm: request.method === "DELETE" ? 0 : data.distanceKm }, today);
          if (request.method === "DELETE") changed = days.delete(date);
          else if (days.get(date)?.meters !== day.meters) { days.set(date, day); changed = true; }
        }
        if (new Date().getUTCFullYear() !== year) throw new ServiceError("YEAR_CHANGED_RETRY", 409);
        const updated = changed ? {
          revision: state.revision + 1,
          days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
          updatedAt: new Date().toISOString(),
        } : state;
        if (changed) await this.ctx.storage.put(key, updated);
        return json({ ...this.progress(updated, year), ...(importResult ? { importResult } : {}) });
      } catch (error) {
        return failure(error);
      }
    });
  }

  progress(state, year) {
    return {
      schemaVersion: 3,
      year,
      goalKm: GOAL_KM,
      distanceKm: state.days.reduce((sum, day) => sum + day.meters, 0) / 1000,
      daysLogged: state.days.filter((day) => day.meters > 0).length,
      dailyDistances: state.days.map((day) => ({ date: day.date, distanceKm: day.meters / 1000 })),
      revision: state.revision,
      updatedAt: state.updatedAt,
    };
  }
}

const CACHE_MS = 15 * 60 * 1000;
const STATE_MS = 10 * 60 * 1000;
const GOAL_KM = 10_000;
const SCHEMA_VERSION = 2;
const CYCLING_TYPES = new Set(["Ride", "VirtualRide", "EBikeRide", "MountainBikeRide", "GravelRide", "EMountainBikeRide", "Handcycle", "Velomobile"]);

class ServiceError extends Error {
  constructor(code, status = 502) {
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
  const timeout = error?.name === "TimeoutError";
  const code = error instanceof ServiceError ? error.code : timeout ? "STRAVA_TIMEOUT" : "INTERNAL_ERROR";
  console.error("Strava Worker error", code);
  return json({ error: code }, error instanceof ServiceError ? error.status : timeout ? 503 : 500);
}

function configured(env, names) {
  if (names.some((name) => typeof env[name] !== "string" || !env[name].trim())) {
    throw new ServiceError("CONFIGURATION_REQUIRED", 503);
  }
}

async function secretEquals(actual, expected) {
  const digest = async (value) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(actual), digest(expected)]);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

function connection(env) {
  return env.STRAVA_CONNECTION.get(env.STRAVA_CONNECTION.idFromName("owner"));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/auth/callback") {
        if (request.method !== "GET") return json({ error: "METHOD_NOT_ALLOWED" }, 405, { Allow: "GET" });
        return await connection(env).fetch(request);
      }
      if (url.pathname === "/admin/connect") {
        if (request.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405, { Allow: "POST" });
        configured(env, ["ADMIN_TOKEN"]);
        if (env.ADMIN_TOKEN.length < 32) throw new ServiceError("ADMIN_TOKEN_TOO_SHORT", 503);
        const supplied = request.headers.get("Authorization") || "";
        if (!await secretEquals(supplied, `Bearer ${env.ADMIN_TOKEN}`)) return json({ error: "UNAUTHORIZED" }, 401);
        return await connection(env).fetch(request);
      }
      if (url.pathname !== "/api/progress") {
        if (/^\/(?:api|admin|auth)(?:\/|$)/.test(url.pathname)) return json({ error: "NOT_FOUND" }, 404);
        return await env.ASSETS.fetch(request);
      }
      const origin = request.headers.get("Origin");
      if (origin && origin !== url.origin) return json({ error: "ORIGIN_NOT_ALLOWED" }, 403);
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: { Allow: "GET, OPTIONS", "Cache-Control": "no-store" } });
      }
      if (request.method !== "GET") return json({ error: "METHOD_NOT_ALLOWED" }, 405, { Allow: "GET, OPTIONS" });
      return await connection(env).fetch(request);
    } catch (error) {
      return failure(error);
    }
  },
};

export class StravaConnection {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    // Keep token rotation and cache misses single-flight across all visitors.
    return this.ctx.blockConcurrencyWhile(async () => {
      this.requestSignal = AbortSignal.timeout(20_000);
      try {
        const url = new URL(request.url);
        if (url.pathname === "/admin/connect") return await this.beginAuthorization();
        if (url.pathname === "/auth/callback") return await this.finishAuthorization(url);
        if (url.pathname === "/api/progress") {
          const previousFailure = await this.ctx.storage.get("syncFailure");
          if (previousFailure && previousFailure.until > Date.now()) {
            return json({ error: previousFailure.code }, previousFailure.status);
          }
          try {
            return json(await this.progress());
          } catch (error) {
            if (error?.name === "TimeoutError") error = new ServiceError("STRAVA_TIMEOUT", 503);
            if (error instanceof ServiceError && [502, 503].includes(error.status) && error.code !== "NOT_CONNECTED") {
              await this.ctx.storage.put("syncFailure", {
                code: error.code,
                status: error.status,
                until: Date.now() + (error.code === "STRAVA_RATE_LIMITED" ? CACHE_MS : 60_000),
              });
            }
            throw error;
          }
        }
        return json({ error: "NOT_FOUND" }, 404);
      } catch (error) {
        return failure(error);
      }
    });
  }

  async beginAuthorization() {
    configured(this.env, ["STRAVA_CLIENT_ID", "STRAVA_CLIENT_SECRET", "STRAVA_ATHLETE_ID", "STRAVA_REDIRECT_URI"]);
    const redirect = new URL(this.env.STRAVA_REDIRECT_URI);
    if ((redirect.protocol !== "https:" && !(redirect.protocol === "http:" && ["localhost", "127.0.0.1"].includes(redirect.hostname))) ||
        redirect.pathname !== "/auth/callback" || redirect.search || redirect.hash || redirect.username || redirect.password) {
      throw new ServiceError("INVALID_REDIRECT_URI", 503);
    }
    const state = crypto.randomUUID() + crypto.randomUUID();
    await this.ctx.storage.put("oauthState", { value: state, expiresAt: Date.now() + STATE_MS });
    await this.ctx.storage.setAlarm(Date.now() + STATE_MS);
    const authorization = new URL("https://www.strava.com/oauth/authorize");
    authorization.search = new URLSearchParams({
      client_id: this.env.STRAVA_CLIENT_ID,
      redirect_uri: redirect.href,
      response_type: "code",
      approval_prompt: "force",
      scope: "read,activity:read_all",
      state,
    });
    return json({ authorizationUrl: authorization.href, expiresInSeconds: STATE_MS / 1000 });
  }

  async alarm() {
    await this.ctx.storage.delete("oauthState");
  }

  async finishAuthorization(url) {
    configured(this.env, ["STRAVA_CLIENT_ID", "STRAVA_CLIENT_SECRET", "STRAVA_ATHLETE_ID", "STRAVA_REDIRECT_URI"]);
    const expected = new URL(this.env.STRAVA_REDIRECT_URI);
    if (url.origin !== expected.origin || url.pathname !== expected.pathname) throw new ServiceError("INVALID_CALLBACK", 400);
    const stored = await this.ctx.storage.get("oauthState");
    const suppliedState = url.searchParams.get("state") || "";
    if (!stored || stored.expiresAt <= Date.now() || !await secretEquals(suppliedState, stored.value)) {
      throw new ServiceError("INVALID_OR_EXPIRED_STATE", 400);
    }
    await this.ctx.storage.delete("oauthState");
    if (url.searchParams.has("error")) throw new ServiceError("AUTHORIZATION_DENIED", 400);
    const scopes = (url.searchParams.get("scope") || "").split(",");
    if (!scopes.includes("activity:read_all")) throw new ServiceError("ACTIVITY_SCOPE_REQUIRED", 400);
    const code = url.searchParams.get("code");
    if (!code) throw new ServiceError("MISSING_AUTHORIZATION_CODE", 400);
    const tokens = await this.tokenRequest({ grant_type: "authorization_code", code });
    if (String(tokens?.athlete?.id) !== this.env.STRAVA_ATHLETE_ID) throw new ServiceError("WRONG_ATHLETE", 403);
    await this.ctx.storage.put("tokens", this.tokenRecord(tokens));
    await this.ctx.storage.delete("progress");
    await this.ctx.storage.delete("syncFailure");
    return new Response("Strava connected. You can close this tab and refresh your cycling dashboard. This callback URL contains a used authorization code; do not share it.", {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" },
    });
  }

  tokenRecord(data) {
    if (!data || typeof data.access_token !== "string" || !data.access_token ||
        typeof data.refresh_token !== "string" || !data.refresh_token ||
        !Number.isFinite(data.expires_at) || data.expires_at * 1000 <= Date.now() + 60_000) {
      throw new ServiceError("INVALID_TOKEN_RESPONSE");
    }
    return { accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt: data.expires_at, athleteId: this.env.STRAVA_ATHLETE_ID };
  }

  async tokenRequest(fields) {
    configured(this.env, ["STRAVA_CLIENT_ID", "STRAVA_CLIENT_SECRET"]);
    const response = await fetch("https://www.strava.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.env.STRAVA_CLIENT_ID, client_secret: this.env.STRAVA_CLIENT_SECRET, ...fields }),
      signal: this.requestSignal,
    });
    if (!response.ok) {
      console.error("Strava token endpoint status", response.status);
      throw new ServiceError(response.status === 400 || response.status === 401 ? "REAUTHORIZATION_REQUIRED"
        : response.status === 429 ? "STRAVA_RATE_LIMITED" : "STRAVA_TOKEN_ERROR", response.status === 429 ? 503 : 502);
    }
    return response.json();
  }

  async progress() {
    configured(this.env, ["STRAVA_ATHLETE_ID"]);
    const now = new Date();
    let tokens = await this.ctx.storage.get("tokens");
    if (!tokens) throw new ServiceError("NOT_CONNECTED", 503);
    if (tokens.athleteId !== this.env.STRAVA_ATHLETE_ID) throw new ServiceError("REAUTHORIZATION_REQUIRED", 503);
    const cached = await this.ctx.storage.get("progress");
    if (cached && cached.schemaVersion === SCHEMA_VERSION && cached.year === now.getUTCFullYear() && Date.now() - Date.parse(cached.updatedAt) < CACHE_MS) return cached;
    if (tokens.expiresAt * 1000 <= Date.now() + 60_000) {
      tokens = await this.refresh(tokens);
    }
    const start = Date.UTC(now.getUTCFullYear(), 0, 1);
    const end = Date.UTC(now.getUTCFullYear() + 1, 0, 1);
    const totals = { distance: 0, count: 0, movingTime: 0, elevation: 0 };
    const daily = new Map();
    const largestRides = [];
    const seen = new Set();
    let finished = false;
    for (let page = 1; page <= 50; page++) {
      const params = new URLSearchParams({ after: String(start / 1000 - 1), before: String(end / 1000), page: String(page), per_page: "200" });
      let response = await this.fetchActivities(tokens.accessToken, params);
      if (response.status === 401) {
        tokens = await this.refresh(tokens);
        response = await this.fetchActivities(tokens.accessToken, params);
      }
      if (!response.ok) {
        console.error("Strava activities endpoint status", response.status);
        throw new ServiceError(response.status === 401 || response.status === 403 ? "REAUTHORIZATION_REQUIRED"
          : response.status === 429 ? "STRAVA_RATE_LIMITED" : "STRAVA_ACTIVITIES_ERROR", response.status === 429 ? 503 : 502);
      }
      const activities = await response.json();
      if (!Array.isArray(activities)) throw new ServiceError("INVALID_ACTIVITIES_RESPONSE");
      for (const activity of activities) {
        if (!activity || !Number.isSafeInteger(activity.id) || typeof activity.type !== "string" ||
            typeof activity.start_date !== "string" || !Number.isFinite(Date.parse(activity.start_date))) {
          throw new ServiceError("INVALID_ACTIVITIES_RESPONSE");
        }
        if (seen.has(activity.id)) continue;
        seen.add(activity.id);
        const timestamp = Date.parse(activity.start_date);
        if (timestamp < start || timestamp >= end || timestamp > now.getTime() || !CYCLING_TYPES.has(activity.sport_type || activity.type)) continue;
        if (!["distance", "moving_time", "total_elevation_gain"].every((key) => Number.isFinite(activity[key]) && activity[key] >= 0)) {
          throw new ServiceError("INVALID_ACTIVITIES_RESPONSE");
        }
        totals.distance += activity.distance;
        totals.count++;
        totals.movingTime += activity.moving_time;
        totals.elevation += activity.total_elevation_gain;
        const date = new Date(timestamp).toISOString().slice(0, 10);
        const day = daily.get(date) || { date, distanceKm: 0, rideCount: 0 };
        day.distanceKm += activity.distance / 1000;
        day.rideCount++;
        daily.set(date, day);
        largestRides.push({ date, distanceKm: activity.distance / 1000 });
        largestRides.sort((a, b) => b.distanceKm - a.distanceKm || b.date.localeCompare(a.date));
        if (largestRides.length > 5) largestRides.pop();
      }
      if (activities.length < 200) { finished = true; break; }
    }
    if (!finished) throw new ServiceError("ACTIVITY_LIMIT_EXCEEDED");
    if (new Date().getUTCFullYear() !== now.getUTCFullYear()) throw new ServiceError("YEAR_CHANGED_RETRY", 503);
    const data = {
      schemaVersion: SCHEMA_VERSION,
      year: now.getUTCFullYear(),
      goalKm: GOAL_KM,
      distanceKm: totals.distance / 1000,
      rideCount: totals.count,
      movingTimeSeconds: totals.movingTime,
      elevationGainMeters: totals.elevation,
      dailyDistances: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
      largestRides,
      updatedAt: new Date().toISOString(),
    };
    await this.ctx.storage.put("progress", data);
    return data;
  }

  async refresh(tokens) {
    const data = await this.tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refreshToken });
    const updated = this.tokenRecord(data);
    // Persist the rotated refresh token before doing any further upstream work.
    await this.ctx.storage.put("tokens", updated);
    return updated;
  }

  fetchActivities(accessToken, params) {
    return fetch(`https://www.strava.com/api/v3/athlete/activities?${params}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: this.requestSignal,
    });
  }
}

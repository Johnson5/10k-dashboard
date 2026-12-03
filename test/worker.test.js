import test from "node:test";
import assert from "node:assert/strict";
import worker, { StravaConnection } from "../worker/index.js";
import { validateProgress } from "../src/model.js";

const year = new Date().getUTCFullYear();
const defaultEnv = {
  ADMIN_TOKEN: "a-long-random-admin-token-for-testing-only",
  STRAVA_CLIENT_ID: "123",
  STRAVA_CLIENT_SECRET: "test-client-secret",
  STRAVA_ATHLETE_ID: "456",
  STRAVA_REDIRECT_URI: "https://cycling.example/auth/callback",
};
const tokenData = (extras = {}) => ({ access_token: "new-access", refresh_token: "new-refresh", expires_at: Math.floor(Date.now() / 1000) + 21600, athlete: { id: 456 }, ...extras });
const storedTokens = (extras = {}) => ({ accessToken: "old-access", refreshToken: "old-refresh", expiresAt: Math.floor(Date.now() / 1000) + 3600, athleteId: "456", ...extras });
const activity = (extras = {}) => ({ id: 1, type: "Ride", sport_type: "Ride", start_date: `${year}-01-01T00:00:00Z`, distance: 42000, moving_time: 7200, total_elevation_gain: 500, ...extras });
const request = (path = "/api/progress", options) => new Request(`https://cycling.example${path}`, options);
const reply = (data, status = 200) => Response.json(data, { status });

function harness(initial = {}, extraEnv = {}) {
  const values = new Map(Object.entries(initial));
  let queue = Promise.resolve();
  const ctx = {
    storage: {
      get: async (key) => values.get(key),
      put: async (key, value) => { values.set(key, value); },
      delete: async (key) => values.delete(key),
      setAlarm: async () => {},
    },
    blockConcurrencyWhile(fn) {
      const current = queue.then(fn);
      queue = current.catch(() => {});
      return current;
    },
  };
  const env = { ...defaultEnv, ...extraEnv };
  env.ASSETS = { fetch: async () => new Response("Not found", { status: 404 }) };
  const object = new StravaConnection(ctx, env);
  env.STRAVA_CONNECTION = { idFromName: (name) => name, get: () => object };
  return { object, env, values, fetch: (req = request()) => worker.fetch(req, env) };
}

test("public API accepts its own origin without CORS configuration and rejects other browser origins", async () => {
  const app = harness();
  const response = await app.fetch(request("/api/progress", { headers: { Origin: "https://cycling.example" } }));
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
  assert.deepEqual(await response.json(), { error: "NOT_CONNECTED" });
  assert.equal((await app.fetch(request("/api/progress", { headers: { Origin: "https://other.example" } }))).status, 403);
  const preflight = await app.fetch(request("/api/progress", { method: "OPTIONS", headers: { Origin: "https://cycling.example" } }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Allow"), "GET, OPTIONS");
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal((await app.fetch(request("/api/progress", { method: "POST" }))).status, 405);
  assert.equal((await app.fetch(request("/missing"))).status, 404);
});

test("static requests reach the asset binding but reserved API/auth/admin paths never fall back to HTML", async () => {
  const app = harness();
  const paths = [];
  app.env.ASSETS.fetch = async (req) => {
    paths.push(new URL(req.url).pathname);
    return new Response("<!doctype html><title>Cycling dashboard</title>", { headers: { "Content-Type": "text/html" } });
  };
  const home = await app.fetch(request("/?demo=1"));
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Cycling dashboard/);
  assert.deepEqual(paths, ["/"]);
  for (const path of ["/api", "/api/missing", "/auth", "/auth/missing", "/admin", "/admin/missing"]) {
    const response = await app.fetch(request(path));
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "NOT_FOUND" });
  }
  assert.deepEqual(paths, ["/"]);
});

test("OAuth initiation requires a strong admin bearer token and requests private-activity scope", async () => {
  const app = harness();
  assert.equal((await app.fetch(request("/admin/connect", { method: "POST" }))).status, 401);
  assert.equal((await app.fetch(request("/admin/connect"))).status, 405);
  const response = await app.fetch(request("/admin/connect", { method: "POST", headers: { Authorization: `Bearer ${defaultEnv.ADMIN_TOKEN}` } }));
  assert.equal(response.status, 200);
  const data = await response.json();
  const url = new URL(data.authorizationUrl);
  assert.equal(url.origin, "https://www.strava.com");
  assert.equal(url.searchParams.get("scope"), "read,activity:read_all");
  assert.equal(url.searchParams.get("redirect_uri"), defaultEnv.STRAVA_REDIRECT_URI);
  assert.equal(url.searchParams.get("state"), app.values.get("oauthState").value);
  assert.equal(JSON.stringify(data).includes(defaultEnv.STRAVA_CLIENT_SECRET), false);
  const weak = harness({}, { ADMIN_TOKEN: "short" });
  assert.equal((await weak.fetch(request("/admin/connect", { method: "POST" }))).status, 503);
});

test("OAuth rejects missing/expired states and denied or reduced consent", async () => {
  const app = harness({ oauthState: { value: "correct", expiresAt: Date.now() + 60000 } });
  const wrong = await app.fetch(request("/auth/callback?state=wrong&code=x&scope=activity:read_all"));
  assert.equal(wrong.status, 400);
  assert.ok(app.values.has("oauthState"));
  const reduced = await app.fetch(request("/auth/callback?state=correct&code=x&scope=read"));
  assert.deepEqual(await reduced.json(), { error: "ACTIVITY_SCOPE_REQUIRED" });
  assert.equal(app.values.has("oauthState"), false);
  const expired = harness({ oauthState: { value: "expired", expiresAt: Date.now() - 1 } });
  assert.equal((await expired.fetch(request("/auth/callback?state=expired&code=x"))).status, 400);
  const denied = harness({ oauthState: { value: "denied", expiresAt: Date.now() + 60000 } });
  assert.deepEqual(await (await denied.fetch(request("/auth/callback?state=denied&error=access_denied"))).json(), { error: "AUTHORIZATION_DENIED" });
});

test("OAuth accepts only the configured athlete and consumes state once", async (t) => {
  const app = harness({ oauthState: { value: "valid", expiresAt: Date.now() + 60000 } });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://www.strava.com/oauth/token");
    assert.equal(options.body.get("grant_type"), "authorization_code");
    assert.equal(options.body.get("client_secret"), defaultEnv.STRAVA_CLIENT_SECRET);
    return reply(tokenData());
  });
  const callback = request("/auth/callback?state=valid&code=one-time-code&scope=read,activity:read_all");
  const response = await app.fetch(callback);
  assert.equal(response.status, 200);
  assert.equal(app.values.get("tokens").refreshToken, "new-refresh");
  assert.equal(app.values.get("tokens").athleteId, "456");
  assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal((await response.text()).includes("new-refresh"), false);
  assert.equal((await app.fetch(callback)).status, 400);
  const wrong = harness({ oauthState: { value: "valid", expiresAt: Date.now() + 60000 } }, { STRAVA_ATHLETE_ID: "999" });
  assert.equal((await wrong.fetch(callback)).status, 403);
  assert.equal(wrong.values.has("tokens"), false);
});

test("paginates all current-year cycling, includes private/indoor/e-bike rides, excludes other sports and duplicate IDs", async (t) => {
  const app = harness({ tokens: storedTokens() });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const parsed = new URL(url);
    calls.push(parsed);
    assert.equal(options.headers.Authorization, "Bearer old-access");
    if (parsed.searchParams.get("page") === "1") {
      return reply(Array.from({ length: 200 }, (_, id) => activity({ id, private: true, sport_type: "GravelRide" })));
    }
    return reply([
      activity({ id: 0 }),
      activity({ id: 201, type: "VirtualRide", sport_type: "VirtualRide", distance: 15000 }),
      activity({ id: 202, type: "EBikeRide", sport_type: "EMountainBikeRide", distance: 12000 }),
      activity({ id: 203, type: "Run", sport_type: "Run" }),
      activity({ id: 204, start_date: `${year - 1}-12-31T23:59:59Z` }),
      activity({ id: 205, start_date: `${year + 1}-01-01T00:00:00Z` }),
    ]);
  });
  const response = await app.fetch();
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.distanceKm, 8427);
  assert.equal(data.rideCount, 202);
  assert.equal(data.movingTimeSeconds, 202 * 7200);
  assert.equal(data.elevationGainMeters, 202 * 500);
  assert.equal(data.year, year);
  assert.equal(data.goalKm, 10000);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].searchParams.get("after"), String(Date.UTC(year, 0, 1) / 1000 - 1));
  assert.equal(calls[0].searchParams.get("before"), String(Date.UTC(year + 1, 0, 1) / 1000));
  assert.deepEqual(Object.keys(data).sort(), ["schemaVersion", "dailyDistances", "largestRides", "distanceKm", "elevationGainMeters", "goalKm", "movingTimeSeconds", "rideCount", "updatedAt", "year"].sort());
  assert.deepEqual(data.dailyDistances, [{ date: `${year}-01-01`, distanceKm: 8427, rideCount: 202 }]);
  assert.equal(validateProgress(data, year), data);
  const cached = await (await app.fetch()).json();
  assert.deepEqual(cached, data);
  assert.equal(calls.length, 2);
});

test("a genuinely empty cycling year is zero, not an error", async (t) => {
  t.mock.method(globalThis, "fetch", async () => reply([]));
  const data = await (await harness({ tokens: storedTokens() }).fetch()).json();
  assert.equal(data.distanceKm, 0);
  assert.equal(data.rideCount, 0);
  assert.deepEqual(data.dailyDistances, []);
  assert.deepEqual(data.largestRides, []);
});

test("history combines UTC days and ranks only cycling rides without publishing private details", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${year}-06-01T12:00:00Z`) });
  const app = harness({ tokens: storedTokens(), progress: { year, updatedAt: new Date().toISOString(), distanceKm: 9999 } });
  t.mock.method(globalThis, "fetch", async () => reply([
    activity({ id: 1, start_date: `${year}-01-02T00:30:00Z`, distance: 50000, name: "Private route name", map: { summary_polyline: "private" }, private: true }),
    activity({ id: 2, start_date: `${year}-01-01T23:59:59Z`, distance: 120000 }),
    activity({ id: 3, start_date: `${year}-01-02T23:00:00Z`, distance: 90000 }),
    activity({ id: 4, start_date: `${year}-01-02T23:00:00Z`, type: "Run", sport_type: "Run", distance: 250000 }),
    activity({ id: 5, start_date: `${year}-01-03T00:00:00Z`, distance: 0 }),
    activity({ id: 6, start_date: `${year}-12-31T12:00:00Z`, distance: 999000 }),
  ]));
  const response = await app.fetch();
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.schemaVersion, 2);
  assert.equal(data.distanceKm, 260);
  assert.deepEqual(data.dailyDistances, [
    { date: `${year}-01-01`, distanceKm: 120, rideCount: 1 },
    { date: `${year}-01-02`, distanceKm: 140, rideCount: 2 },
    { date: `${year}-01-03`, distanceKm: 0, rideCount: 1 },
  ]);
  assert.deepEqual(data.largestRides, [
    { date: `${year}-01-01`, distanceKm: 120 },
    { date: `${year}-01-02`, distanceKm: 90 },
    { date: `${year}-01-02`, distanceKm: 50 },
    { date: `${year}-01-03`, distanceKm: 0 },
  ]);
  assert.equal(validateProgress(data, year), data);
  const serialized = JSON.stringify(data);
  for (const secret of ["Private route name", "summary_polyline", "private", "old-access", "old-refresh"]) assert.equal(serialized.includes(secret), false);
});

test("refreshes expiring tokens exactly once across concurrent requests, persisting rotation before activity reads", async (t) => {
  const app = harness({ tokens: storedTokens({ expiresAt: 1 }) });
  let refreshes = 0;
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/oauth/token")) {
      refreshes++;
      assert.equal(options.body.get("refresh_token"), "old-refresh");
      return reply(tokenData());
    }
    reads++;
    assert.equal(options.headers.Authorization, "Bearer new-access");
    assert.equal(app.values.get("tokens").refreshToken, "new-refresh");
    return reply([activity()]);
  });
  const responses = await Promise.all([app.fetch(), app.fetch(), app.fetch()]);
  assert.ok(responses.every((response) => response.status === 200));
  assert.equal(refreshes, 1);
  assert.equal(reads, 1);
});

test("a rejected access token gets one refresh and one retry, not a refresh loop", async (t) => {
  const app = harness({ tokens: storedTokens() });
  let reads = 0;
  let refreshes = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/oauth/token")) { refreshes++; return reply(tokenData()); }
    reads++;
    return reply({}, 401);
  });
  const response = await app.fetch();
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "REAUTHORIZATION_REQUIRED" });
  assert.equal(refreshes, 1);
  assert.equal(reads, 2);
  assert.equal(app.values.has("progress"), false);
});

test("token rotation is kept even if the following upstream read fails", async (t) => {
  const app = harness({ tokens: storedTokens({ expiresAt: 1 }) });
  t.mock.method(globalThis, "fetch", async (url) => url.endsWith("/oauth/token") ? reply(tokenData()) : reply({}, 500));
  assert.equal((await app.fetch()).status, 502);
  assert.equal(app.values.get("tokens").refreshToken, "new-refresh");
  assert.equal(app.values.has("progress"), false);
});

test("rate limits back off; malformed upstream data never becomes partial progress", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; return reply({}, 429); });
  const app = harness({ tokens: storedTokens() });
  assert.equal((await app.fetch()).status, 503);
  assert.equal((await app.fetch()).status, 503);
  assert.equal(calls, 1);
  assert.equal(app.values.has("progress"), false);
});

test("upstream timeouts return an explicit error and back off without replacing a snapshot", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; throw new DOMException("Test timeout", "TimeoutError"); });
  const old = { year, updatedAt: new Date(Date.now() - 3_600_000).toISOString(), distanceKm: 4000 };
  const app = harness({ tokens: storedTokens(), progress: old });
  const response = await app.fetch();
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "STRAVA_TIMEOUT" });
  assert.equal((await app.fetch()).status, 503);
  assert.equal(calls, 1);
  assert.deepEqual(app.values.get("progress"), old);
});

test("invalid activity and token payloads are explicit errors, never zero-shaped successes", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => reply([activity({ distance: -1 })]));
  const app = harness({ tokens: storedTokens() });
  const invalid = await app.fetch();
  assert.deepEqual(await invalid.json(), { error: "INVALID_ACTIVITIES_RESPONSE" });
  assert.equal(app.values.has("progress"), false);
  mock.mock.mockImplementation(async () => reply(tokenData({ refresh_token: null })));
  const refresh = harness({ tokens: storedTokens({ expiresAt: 1 }) });
  assert.deepEqual(await (await refresh.fetch()).json(), { error: "INVALID_TOKEN_RESPONSE" });
  assert.equal(refresh.values.get("tokens").refreshToken, "old-refresh");
});

test("previous-year cache and a changed owner cannot leak through the cache", async (t) => {
  let reads = 0;
  t.mock.method(globalThis, "fetch", async () => { reads++; return reply([]); });
  const app = harness({ tokens: storedTokens(), progress: { year: year - 1, distanceKm: 9999, updatedAt: new Date().toISOString() } });
  assert.equal((await (await app.fetch()).json()).distanceKm, 0);
  assert.equal(reads, 1);
  const changed = harness({ tokens: storedTokens(), progress: { year, updatedAt: new Date().toISOString() } }, { STRAVA_ATHLETE_ID: "789" });
  assert.deepEqual(await (await changed.fetch()).json(), { error: "REAUTHORIZATION_REQUIRED" });
  assert.equal(reads, 1);
});

test("an oversized year fails explicitly rather than publishing a truncated total", async (t) => {
  let pages = 0;
  t.mock.method(globalThis, "fetch", async () => {
    pages++;
    return reply(Array.from({ length: 200 }, (_, index) => activity({ id: pages * 200 + index })));
  });
  const app = harness({ tokens: storedTokens() });
  assert.deepEqual(await (await app.fetch()).json(), { error: "ACTIVITY_LIMIT_EXCEEDED" });
  assert.equal(pages, 50);
  assert.equal(app.values.has("progress"), false);
});

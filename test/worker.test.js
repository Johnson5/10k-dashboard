import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker, { StravaConnection } from "../worker/index.js";
import { validateProgress } from "../src/model.js";

const year = 2026;
const adminToken = "a-long-random-admin-token-for-testing-only";
const request = (path = "/api/progress", options) => new Request(`https://cycling.example${path}`, options);
const write = (path, data, method = "PUT", headers = {}) => request(path, {
  method, body: JSON.stringify(data),
  headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json", ...headers },
});
const day = (date, distanceKm) => ({ date: `${year}-${date}`, distanceKm });

beforeEach((t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-06-01T12:00:00Z") });
  t.mock.method(console, "error", () => {});
});

function harness(initial = {}, extraEnv = {}) {
  const values = new Map(Object.entries(initial));
  const methods = (map) => ({
    get: async (key) => map.get(key),
    put: async (key, value) => { map.set(key, value); },
    delete: async (keys) => { for (const key of Array.isArray(keys) ? keys : [keys]) map.delete(key); },
  });
  let queue = Promise.resolve();
  const ctx = {
    storage: {
      ...methods(values),
      deleteAlarm: async () => {},
      async transaction(callback) {
        const draft = new Map(values);
        const result = await callback(methods(draft));
        values.clear();
        for (const [key, value] of draft) values.set(key, value);
        return result;
      },
    },
    blockConcurrencyWhile(fn) {
      const current = queue.then(fn);
      queue = current.catch(() => {});
      return current;
    },
  };
  const object = new StravaConnection(ctx);
  const env = {
    ADMIN_TOKEN: adminToken,
    ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
    STRAVA_CONNECTION: { idFromName: (name) => name, get: () => object },
    ...extraEnv,
  };
  return { ctx, values, env, fetch: (req = request()) => worker.fetch(req, env) };
}

test("public empty-year API needs no credentials; foreign browser origins and wrong methods are rejected", async () => {
  const app = harness({}, { ADMIN_TOKEN: undefined });
  const response = await app.fetch(request("/api/progress", { headers: { Origin: "https://cycling.example" } }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
  const data = await response.json();
  assert.equal(validateProgress(data, year), data);
  assert.equal(data.distanceKm, 0);
  assert.equal(data.daysLogged, 0);
  assert.equal(data.updatedAt, null);
  assert.deepEqual(data.dailyDistances, []);
  assert.equal((await app.fetch(request("/api/progress", { headers: { Origin: "https://other.example" } }))).status, 403);
  assert.equal((await app.fetch(request("/api/progress", { method: "POST" }))).status, 405);
  assert.equal((await app.fetch(request("/api/progress", { method: "OPTIONS" }))).status, 204);
});

test("static assets are served, but API/admin and retired OAuth routes never become HTML", async () => {
  const app = harness();
  app.env.ASSETS.fetch = async () => new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } });
  assert.match(await (await app.fetch(request("/"))).text(), /doctype/);
  for (const path of ["/api", "/api/missing", "/auth", "/auth/callback", "/admin", "/admin/missing", "/admin/connect"]) {
    const response = await app.fetch(request(path));
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "NOT_FOUND" });
  }
});

test("owner authentication and every write require a strong bearer token and same-origin browser access", async () => {
  const app = harness();
  for (const [path, method, data] of [
    ["/admin/session", "GET"],
    ["/admin/days/2026-01-01", "PUT", { distanceKm: 42, expectedRevision: 0 }],
    ["/admin/days/2026-01-01", "DELETE", { expectedRevision: 0 }],
    ["/admin/import", "POST", { days: [day("01-01", 42)], mode: "keep", expectedRevision: 0 }],
  ]) {
    const options = { method, ...(data ? { body: JSON.stringify(data) } : {}) };
    assert.equal((await app.fetch(request(path, options))).status, 401);
    assert.equal((await app.fetch(request(path, { ...options, headers: { Authorization: "Bearer wrong" } }))).status, 401);
    assert.equal((await app.fetch(request(path, { ...options, headers: { Authorization: `Bearer ${adminToken}`, Origin: "https://foreign.example" } }))).status, 403);
  }
  const response = await app.fetch(request("/admin/session", { headers: { Authorization: `Bearer ${adminToken}` } }));
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal((await harness({}, { ADMIN_TOKEN: "short" }).fetch(request("/admin/session"))).status, 503);
  assert.equal(app.values.has("ledger:2026"), false);
});

test("daily save sets rather than increments totals; exact re-saves are idempotent and only public day data is returned", async () => {
  const app = harness();
  let response = await app.fetch(write("/admin/days/2026-01-01", { distanceKm: 25.001, expectedRevision: 0 }));
  assert.equal(response.status, 200);
  let data = await response.json();
  assert.equal(data.revision, 1);
  assert.equal(data.distanceKm, 25.001);
  data = await (await app.fetch(write("/admin/days/2026-01-01", { distanceKm: 25.001, expectedRevision: 1 }))).json();
  assert.equal(data.revision, 1);
  data = await (await app.fetch(write("/admin/days/2026-01-01", { distanceKm: 7.123, expectedRevision: 1 }))).json();
  assert.equal(data.distanceKm, 7.123);
  data = await (await app.fetch(write("/admin/days/2026-01-02", { distanceKm: 3.111, expectedRevision: 2 }))).json();
  assert.equal(data.distanceKm, 10.234);
  assert.equal(data.daysLogged, 2);
  assert.deepEqual(data.dailyDistances, [day("01-01", 7.123), day("01-02", 3.111)]);
  assert.equal(validateProgress(data, year), data);
  assert.deepEqual(Object.keys(data).sort(), ["schemaVersion", "year", "goalKm", "distanceKm", "daysLogged", "dailyDistances", "revision", "updatedAt"].sort());
  assert.deepEqual(await (await app.fetch()).json(), data);
  assert.equal(JSON.stringify(data).includes(adminToken), false);
});

test("zero-distance dates don't inflate days ridden; deletion persists and deleting twice is harmless", async () => {
  const app = harness();
  let data = await (await app.fetch(write("/admin/days/2026-01-01", { distanceKm: 0, expectedRevision: 0 }))).json();
  assert.equal(data.daysLogged, 0);
  assert.equal(data.dailyDistances.length, 1);
  data = await (await app.fetch(write("/admin/days/2026-01-01", { expectedRevision: 1 }, "DELETE"))).json();
  assert.deepEqual(data.dailyDistances, []);
  assert.equal(data.revision, 2);
  const repeated = await (await app.fetch(write("/admin/days/2026-01-01", { expectedRevision: 2 }, "DELETE"))).json();
  assert.deepEqual(repeated, data);
});

test("invalid dates, future/other-year dates and invalid distances never write a partial record", async () => {
  const app = harness();
  for (const date of ["2026-02-30", "2026-13-01", "2026-06-02", "2025-01-01", "2027-01-01"]) {
    const response = await app.fetch(write(`/admin/days/${date}`, { distanceKm: 10, expectedRevision: 0 }));
    assert.equal(response.status, 400, date);
  }
  for (const distanceKm of [-1, null, "12", 1.1234, 10000.001]) {
    const response = await app.fetch(write("/admin/days/2026-01-01", { distanceKm, expectedRevision: 0 }));
    assert.equal(response.status, 400, String(distanceKm));
  }
  assert.equal((await app.fetch(write("/admin/days/2026-01-01", { distanceKm: 10 }))).status, 400);
  assert.equal(app.values.has("ledger:2026"), false);
});

test("imports default to explicit keep semantics; replacements never delete omitted days and repeat imports don't double totals", async () => {
  const app = harness();
  await app.fetch(write("/admin/days/2026-01-01", { distanceKm: 10, expectedRevision: 0 }));
  await app.fetch(write("/admin/days/2026-01-04", { distanceKm: 5, expectedRevision: 1 }));
  const days = [day("01-01", 99), day("01-02", 20.25), day("01-03", 0)];
  const importDays = async (mode, revision) => {
    const response = await app.fetch(write("/admin/import", { days, mode, expectedRevision: revision }, "POST"));
    assert.equal(response.status, 200);
    return response.json();
  };
  let data = await importDays("keep", 2);
  assert.equal(data.distanceKm, 35.25);
  assert.deepEqual(data.importResult, { inserted: 2, updated: 0, skipped: 1 });
  data = await importDays("keep", 3);
  assert.equal(data.distanceKm, 35.25);
  assert.equal(data.revision, 3);
  assert.deepEqual(data.importResult, { inserted: 0, updated: 0, skipped: 3 });
  data = await importDays("replace", 3);
  assert.equal(data.distanceKm, 124.25);
  assert.equal(data.daysLogged, 3);
  assert.equal(data.dailyDistances.at(-1).date, "2026-01-04");
  assert.deepEqual(data.importResult, { inserted: 0, updated: 1, skipped: 2 });
  const repeated = await importDays("replace", 4);
  assert.equal(repeated.revision, 4);
  assert.equal(repeated.distanceKm, data.distanceKm);
});

test("imports validate the entire batch before atomic persistence", async () => {
  const app = harness();
  for (const days of [
    [day("01-01", 42), day("01-02", -1)],
    [day("01-01", 42), day("01-01", 42)],
    [day("01-01", 42), { date: "2025-01-01", distanceKm: 5 }],
    [], Array.from({ length: 367 }, () => day("01-01", 1)),
  ]) {
    assert.equal((await app.fetch(write("/admin/import", { days, mode: "keep", expectedRevision: 0 }, "POST"))).status, 400);
    assert.equal(app.values.has("ledger:2026"), false);
  }
  assert.equal((await app.fetch(write("/admin/import", { days: [day("01-01", 42)], mode: "add", expectedRevision: 0 }, "POST"))).status, 400);
});

test("revision conflicts protect edits, deletions and import previews across devices", async () => {
  const app = harness();
  await app.fetch(write("/admin/days/2026-01-01", { distanceKm: 42, expectedRevision: 0 }));
  for (const req of [
    write("/admin/days/2026-01-01", { distanceKm: 99, expectedRevision: 0 }),
    write("/admin/days/2026-01-01", { expectedRevision: 0 }, "DELETE"),
    write("/admin/import", { days: [day("01-01", 99)], mode: "replace", expectedRevision: 0 }, "POST"),
  ]) {
    const response = await app.fetch(req);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "CONFLICT" });
  }
  const data = await (await app.fetch()).json();
  assert.equal(data.distanceKm, 42);
  assert.equal(data.revision, 1);
});

test("concurrent saves cannot silently overwrite a different revision", async () => {
  const app = harness();
  const responses = await Promise.all([10, 20].map((distanceKm) => app.fetch(write("/admin/days/2026-01-01", { distanceKm, expectedRevision: 0 }))));
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
  assert.equal((await (await app.fetch()).json()).distanceKm, 10);
});

test("JSON content type, size limits and malformed payloads fail explicitly", async () => {
  const app = harness();
  const headers = { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" };
  for (const [body, status] of [["{", 400], ["null", 400], ["[]", 400], [" ".repeat(65_537), 413], [new Uint8Array([0xff]), 400]]) {
    assert.equal((await app.fetch(request("/admin/import", { method: "POST", headers, body }))).status, status);
  }
  assert.equal((await app.fetch(write("/admin/import", {}, "POST", { "Content-Type": "text/plain" }))).status, 415);
  assert.equal(app.values.has("ledger:2026"), false);
});

test("a new year starts empty without deleting the previous year's stored totals", async (t) => {
  const app = harness();
  await app.fetch(write("/admin/days/2026-01-01", { distanceKm: 42, expectedRevision: 0 }));
  t.mock.timers.setTime(new Date("2027-01-01T00:00:00Z").getTime());
  const data = await (await app.fetch()).json();
  assert.equal(validateProgress(data, 2027), data);
  assert.equal(data.distanceKm, 0);
  assert.deepEqual(data.dailyDistances, []);
  assert.equal(app.values.get("ledger:2026").days[0].meters, 42000);
});

test("existing cached daily totals migrate once; obsolete OAuth credentials are removed and never returned", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Strava must not be called"); });
  const app = harness({
    tokens: { accessToken: "private-access", refreshToken: "private-refresh" },
    oauthState: { value: "private-state" },
    syncFailure: { code: "OLD_ERROR" },
    progress: {
      schemaVersion: 2, year, updatedAt: "2026-05-01T12:00:00Z",
      dailyDistances: [{ ...day("01-01", 42.123000000001), rideCount: 2 }],
      largestRides: [{ ...day("01-01", 30) }],
    },
  });
  const alarm = t.mock.method(app.ctx.storage, "deleteAlarm", async () => {});
  const data = await (await app.fetch()).json();
  assert.equal(data.distanceKm, 42.123);
  assert.equal(data.daysLogged, 1);
  assert.equal(validateProgress(data, year), data);
  for (const key of ["tokens", "oauthState", "progress", "syncFailure"]) assert.equal(app.values.has(key), false);
  assert.equal(alarm.mock.callCount(), 1);
  assert.deepEqual(await (await app.fetch()).json(), data);
  assert.equal(alarm.mock.callCount(), 1);
});

test("invalid legacy history fails without erasing the original storage", async () => {
  const progress = { schemaVersion: 2, year, updatedAt: "2026-05-01T12:00:00Z", dailyDistances: [day("02-30", 42)] };
  const app = harness({ progress, tokens: { refreshToken: "keep-until-migration-succeeds" } });
  const response = await app.fetch();
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "LEGACY_DATA_INVALID" });
  assert.deepEqual(app.values.get("progress"), progress);
  assert.equal(app.values.has("manualInitialized"), false);
});

test("failed persistence reports failure rather than a success-shaped response", async (t) => {
  const app = harness();
  await app.fetch();
  t.mock.method(app.ctx.storage, "put", async () => { throw new Error("Storage unavailable"); });
  const response = await app.fetch(write("/admin/days/2026-01-01", { distanceKm: 42, expectedRevision: 0 }));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "INTERNAL_ERROR" });
  assert.equal((await (await app.fetch()).json()).distanceKm, 0);
});

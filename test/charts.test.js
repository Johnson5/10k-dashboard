import test from "node:test";
import assert from "node:assert/strict";
import { renderCharts } from "../src/charts.js";

class Node {
  constructor(name) {
    this.name = name;
    this.attributes = {};
    this.children = [];
    this.clientWidth = 500;
    this.dataset = {};
    this.disabled = true;
    this.classList = { toggle() {} };
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  getBoundingClientRect() { return { left: 0, width: this.clientWidth }; }
}

test("cumulative graph shows a full-year goal line, stops actual data today, and inspects daily end-of-day pace", (t) => {
  const nodes = new Map();
  for (const type of ["cumulative", "weekly"]) {
    for (const suffix of ["chart", "scrubber", "readout"]) nodes.set(`${type}-${suffix}`, new Node(suffix));
  }
  const document = {
    createElementNS: (_, name) => new Node(name),
    getElementById: (id) => nodes.get(id),
  };
  const previous = globalThis.document;
  globalThis.document = document;
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  renderCharts({ year: 2024, dailyDistances: [{ date: "2024-01-01", distanceKm: 30 }] }, new Date("2024-01-02T12:00:00Z"));
  const svg = nodes.get("cumulative-chart").children[0];
  const target = svg.children.find((child) => child.attributes.class === "chart-target");
  const actual = svg.children.find((child) => child.attributes.class === "chart-line");
  assert.deepEqual(target.attributes, { x1: "44", y1: "218", x2: "488", y2: "22", class: "chart-target" });
  const actualPoints = [...actual.attributes.d.matchAll(/L([\d.]+),([\d.]+)/g)];
  assert.equal(actualPoints.length, 2);
  assert.ok(Number(actualPoints.at(-1)[1]) < 488, "actual line must stop at today, not extend into future");
  assert.equal(nodes.get("cumulative-scrubber").max, "1");
  assert.match(nodes.get("cumulative-readout").textContent, /54\.6 km goal pace by day's end/);
  assert.ok(svg.children.some((child) => child.textContent === "31 Dec"), "axis should include the end of the year");
  svg.onpointermove({ clientX: 488 });
  assert.equal(nodes.get("cumulative-scrubber").value, "1", "future pointer positions clamp to the latest actual day");
  assert.equal(nodes.get("weekly-scrubber").max, "0");

  renderCharts({ year: 2024, dailyDistances: [
    { date: "2024-01-01", distanceKm: 10000 },
    { date: "2024-01-02", distanceKm: 2000 },
  ] }, new Date("2024-01-02T12:00:00Z"));
  const overshot = nodes.get("cumulative-chart").children[0];
  const targetAfterGoal = overshot.children.find((child) => child.attributes.class === "chart-target");
  assert.equal(targetAfterGoal.attributes.y2, "120", "goal line stays at 10,000 when actual distance exceeds it");
  assert.ok(overshot.children.some((child) => child.textContent === "20,000"), "axis should scale to actual distance above goal");
});

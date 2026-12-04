import { buildDistanceSeries, goalPaceAtDayEnd, GOAL_KM } from "./model.js";

const svgNS = "http://www.w3.org/2000/svg";
const format = (value, digits = 1) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: digits }).format(value);
const dateLabel = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

function element(name, attributes = {}, text) {
  const node = document.createElementNS(svgNS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function niceMaximum(value) {
  if (value === 0) return 100;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 2.5, 5, 10].find((step) => step * magnitude >= value) * magnitude;
}

function drawChart(type, points, year) {
  const container = document.getElementById(`${type}-chart`);
  const range = document.getElementById(`${type}-scrubber`);
  const readout = document.getElementById(`${type}-readout`);
  const cumulative = type === "cumulative";
  const values = points.map((point) => cumulative ? point.cumulativeKm : point.distanceKm);
  const width = Math.max(260, Math.round(container.clientWidth));
  const height = 255;
  const left = 44, right = width - 12, top = 22, bottom = height - 37;
  const plotWidth = right - left;
  const daysInYear = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86_400_000;
  const maximum = niceMaximum(Math.max(cumulative ? GOAL_KM : 0, ...values));
  const y = (value) => bottom - value / maximum * (bottom - top);
  const x = (index) => cumulative
    ? left + (index + 1) / daysInYear * plotWidth
    : left + (index + 0.5) / points.length * plotWidth;
  const svg = element("svg", {
    viewBox: `0 0 ${width} ${height}`,
    role: "img",
    "aria-label": `${cumulative ? "Cumulative cycling distance" : "Cycling kilometers per week"} in ${year}`,
  });
  svg.append(element("desc", {}, cumulative
    ? "Orange is actual cumulative distance through today. The dashed line shows a constant pace from zero on January 1 to 10,000 kilometers by the end of December 31. Use the slider to inspect recorded days. All dates are UTC."
    : "Actual recorded distances. Use the slider below to inspect each week. All dates are UTC."));
  for (let tick = 0; tick <= 4; tick++) {
    const value = maximum * tick / 4;
    svg.append(
      element("line", { x1: left, x2: right, y1: y(value), y2: y(value), class: "chart-grid" }),
      element("text", { x: left - 8, y: y(value) + 3, "text-anchor": "end", class: "chart-axis" }, format(value, 2)),
    );
  }
  svg.append(element("text", { x: left - 8, y: 10, "text-anchor": "end", class: "chart-axis" }, "km"));
  const ticks = cumulative ? (width < 450 ? 4 : 6) : Math.min(points.length, width < 450 ? 4 : 6);
  const indices = new Set(Array.from({ length: ticks }, (_, index) => Math.round(index * ((cumulative ? daysInYear : points.length) - 1) / Math.max(1, ticks - 1))));
  for (const index of indices) {
    const date = cumulative ? new Date(Date.UTC(year, 0, 1 + index)).toISOString().slice(0, 10) : points[index].date;
    svg.append(element("text", {
      x: cumulative ? left + index / (daysInYear - 1) * plotWidth : x(index), y: height - 12,
      "text-anchor": index === 0 ? "start" : index === (cumulative ? daysInYear : points.length) - 1 ? "end" : "middle",
      class: "chart-axis",
    }, dateLabel(date)));
  }
  const guide = element("line", { y1: top, y2: bottom, class: "chart-guide" });
  let marker;
  const bars = [];
  if (cumulative) {
    const path = `M${left},${bottom} ${points.map((point, index) => `L${x(index)},${y(point.cumulativeKm)}`).join(" ")}`;
    svg.append(
      element("path", { d: `${path} L${x(points.length - 1)},${bottom} Z`, class: "chart-area" }),
      element("line", { x1: left, y1: bottom, x2: right, y2: y(GOAL_KM), class: "chart-target" }),
      element("path", { d: path, class: "chart-line" }),
    );
    marker = element("circle", { r: 5, class: "chart-marker" });
  } else {
    const barWidth = Math.max(1, Math.min(34, plotWidth / points.length * 0.72));
    points.forEach((point, index) => {
      const bar = element("rect", {
        x: x(index) - barWidth / 2, y: y(point.distanceKm),
        width: barWidth, height: bottom - y(point.distanceKm),
        rx: Math.min(2, barWidth / 2), class: "chart-bar",
      });
      bar.append(element("title", {}, `${dateLabel(point.date)}–${dateLabel(point.endDate)}: ${format(point.distanceKm)} km`));
      bars.push(bar);
      svg.append(bar);
    });
  }
  svg.append(guide);
  if (marker) svg.append(marker);
  container.replaceChildren(svg);
  const previous = !range.disabled && range.dataset.year === String(year) ? Number(range.value) : points.length - 1;
  range.max = String(points.length - 1);
  range.value = String(Math.min(previous, points.length - 1));
  range.dataset.year = String(year);
  range.disabled = false;
  function inspect(index) {
    const point = points[index];
    range.value = String(index);
    guide.setAttribute("x1", x(index));
    guide.setAttribute("x2", x(index));
    if (marker) {
      marker.setAttribute("cx", x(index));
      marker.setAttribute("cy", y(point.cumulativeKm));
    }
    bars.forEach((bar, barIndex) => bar.classList.toggle("selected", index === barIndex));
    const text = cumulative
      ? `${dateLabel(point.date)} · ${format(point.cumulativeKm)} km total · ${format(point.distanceKm)} km that day · ${format(goalPaceAtDayEnd(point.date))} km goal pace by day's end`
      : `${dateLabel(point.date)}–${dateLabel(point.endDate)} · ${format(point.distanceKm)} km · ${point.daysRidden} ${point.daysRidden === 1 ? "day ridden" : "days ridden"}`;
    readout.textContent = text;
    range.setAttribute("aria-valuetext", text);
  }
  range.oninput = () => inspect(Number(range.value));
  const inspectPointer = (event) => {
    const bounds = svg.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, ((event.clientX - bounds.left) / bounds.width * width - left) / plotWidth));
    const index = cumulative ? Math.max(0, Math.min(points.length - 1, Math.round(fraction * daysInYear - 1))) : Math.min(points.length - 1, Math.floor(fraction * points.length));
    inspect(index);
  };
  svg.onpointermove = inspectPointer;
  svg.onpointerdown = inspectPointer;
  inspect(Number(range.value));
}

export function renderCharts(data, now = new Date()) {
  const { days, weeks } = buildDistanceSeries(data.dailyDistances, data.year, now);
  drawChart("cumulative", days, data.year);
  drawChart("weekly", weeks, data.year);
}

export function clearCharts() {
  for (const type of ["cumulative", "weekly"]) {
    const message = document.createElement("p");
    message.className = "empty-chart";
    message.textContent = "Waiting for this year's cycling history.";
    document.getElementById(`${type}-chart`).replaceChildren(message);
    document.getElementById(`${type}-readout`).textContent = `${type === "cumulative" ? "Daily" : "Weekly"} totals · UTC`;
    const range = document.getElementById(`${type}-scrubber`);
    range.disabled = true;
    range.removeAttribute("aria-valuetext");
  }
}

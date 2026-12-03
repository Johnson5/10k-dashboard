import { biggestDays, calculateProgress, GOAL_KM, validateProgress } from "./model.js";
import { clearCharts, renderCharts } from "./charts.js";
import { createDemoData } from "./demo.js";

const $ = (id) => document.getElementById(id);
const format = (value, digits = 0) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: digits }).format(value);
const demo = new URLSearchParams(location.search).get("demo") === "1";
let loading = false;
let displayedYear;
let displayedData;

function status(message, state = "info") {
  $("status").textContent = message;
  $("status").dataset.state = state;
}

function renderMilestones(distanceKm) {
  const milestones = [
    [2500, "Finding your rhythm"],
    [5000, "Halfway to something big"],
    [7500, "The home stretch"],
    [10000, "What a year. What a ride."],
  ];
  const next = distanceKm === null ? -1 : milestones.findIndex(([km]) => km > distanceKm);
  $("milestones-grid").replaceChildren(...milestones.map(([km, label], index) => {
    const reached = distanceKm !== null && distanceKm >= km;
    const card = document.createElement("article");
    card.className = `milestone ${reached ? "reached" : index === next ? "next" : ""}`;
    const icon = document.createElement("span");
    icon.className = "milestone-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = reached ? "✓" : index === 3 ? "⚑" : "↗";
    const badge = document.createElement("span");
    badge.className = "milestone-status";
    badge.textContent = reached ? "COMPLETED" : index === next ? "UP NEXT" : "MILESTONE";
    const title = document.createElement("h3");
    title.textContent = `${format(km)} km`;
    const description = document.createElement("p");
    description.textContent = label;
    card.append(icon, badge, title, description);
    return card;
  }));
  $("milestone-count").textContent = distanceKm === null ? "Four milestones. One incredible year."
    : `${milestones.filter(([km]) => distanceKm >= km).length} of 4 milestones reached`;
}

function renderRanking(id, entries, daily = false) {
  const list = $(id);
  if (!entries.length) {
    const empty = document.createElement("li");
    empty.className = "empty-ranking";
    empty.textContent = "No cycling rides recorded yet this year.";
    list.replaceChildren(empty);
    return;
  }
  list.replaceChildren(...entries.map((entry, index) => {
    const row = document.createElement("li");
    const rank = document.createElement("span");
    rank.className = "rank-number";
    rank.textContent = String(index + 1).padStart(2, "0");
    const info = document.createElement("span");
    info.className = "rank-info";
    const date = new Date(`${entry.date}T00:00:00Z`);
    const title = document.createElement("strong");
    title.textContent = date.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
    const subtitle = document.createElement("small");
    subtitle.textContent = `${date.toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" })} · ${daily ? `${entry.rideCount} ${entry.rideCount === 1 ? "ride" : "rides"}` : "Single ride"}`;
    info.append(title, subtitle);
    const distance = document.createElement("span");
    distance.className = "rank-distance";
    distance.append(document.createTextNode(`${format(entry.distanceKm, 1)} `));
    const unit = document.createElement("small");
    unit.textContent = "km";
    distance.append(unit);
    row.append(rank, info, distance);
    return row;
  }));
}

function render(data) {
  const progress = calculateProgress(data.distanceKm);
  displayedYear = data.year;
  displayedData = data;
  document.querySelectorAll("[data-year]").forEach((el) => { el.textContent = data.year; });
  $("distance").textContent = format(data.distanceKm, 1);
  $("remaining").textContent = format(progress.remainingKm, 1);
  $("weekly").textContent = format(progress.weeklyKmNeeded);
  $("daily").textContent = format(progress.dailyKmNeeded, 1);
  $("daily-note").textContent = progress.remainingKm === 0 ? "Goal complete. Every extra kilometer is a bonus." : "Average across all remaining days";
  $("percent-badge").textContent = `${format(progress.percentage, 1)}%`;
  $("distance-note").textContent = `${format(progress.percentage, 1)}% of your annual goal`;
  $("remaining-note").textContent = progress.remainingKm === 0 ? "You did it. Enjoy every extra kilometer." : "Every kilometer brings you closer";
  $("weekly-note").textContent = progress.remainingKm === 0 ? "Goal complete. Keep riding for the joy of it." : `${Math.ceil(progress.daysRemaining)} days left to make it happen`;
  $("progress-fill").style.width = `${Math.min(100, progress.percentage)}%`;
  $("goal-progress").setAttribute("aria-valuenow", Math.min(GOAL_KM, data.distanceKm));
  $("goal-progress").setAttribute("aria-valuetext", `${format(data.distanceKm, 1)} of 10,000 kilometers, ${format(progress.percentage, 1)} percent`);
  $("year-marker").style.left = `${Math.min(99, progress.yearFraction * 100)}%`;
  $("year-marker").hidden = false;
  $("rides").textContent = format(data.rideCount);
  $("hours").textContent = `${format(data.movingTimeSeconds / 3600, 1)} h`;
  $("elevation").textContent = `${format(data.elevationGainMeters)} m`;
  $("pace-insight").textContent = progress.remainingKm === 0
    ? "10,000 kilometers. You made the big goal happen. Here's to the roads still waiting."
    : `${format(Math.abs(progress.paceDifferenceKm))} km ${progress.paceDifferenceKm >= 0 ? "ahead of" : "behind"} an even yearly pace. ${format(progress.weeklyKmNeeded)} km a week from today gets you to 10k.`;
  const updated = new Date(data.updatedAt);
  $("updated-at").textContent = `${demo ? "Demo snapshot" : "Last synced"} ${updated.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
  renderMilestones(data.distanceKm);
  renderCharts(data);
  renderRanking("biggest-rides-list", data.largestRides);
  renderRanking("biggest-days-list", biggestDays(data.dailyDistances), true);
}

async function load() {
  if (loading) return;
  const currentYear = new Date().getUTCFullYear();
  if (displayedYear && displayedYear !== currentYear) {
    displayedYear = undefined;
    displayedData = undefined;
    document.querySelectorAll("[data-year]").forEach((el) => { el.textContent = currentYear; });
    for (const id of ["distance", "remaining", "weekly", "daily", "percent-badge", "rides", "hours", "elevation"]) $(id).textContent = "—";
    $("distance-note").textContent = "Your year, one ride at a time";
    $("remaining-note").textContent = "Every kilometer brings you closer";
    $("weekly-note").textContent = "To reach your goal by December 31";
    $("daily-note").textContent = "Average needed across all remaining days";
    $("progress-fill").style.width = "0%";
    $("goal-progress").removeAttribute("aria-valuenow");
    $("goal-progress").removeAttribute("aria-valuetext");
    $("year-marker").hidden = true;
    $("pace-insight").textContent = "A new year, a new journey. Waiting for this year's Strava totals.";
    $("updated-at").textContent = `Not synced for ${currentYear}`;
    renderMilestones(null);
    clearCharts();
    for (const id of ["biggest-rides-list", "biggest-days-list"]) {
      const empty = document.createElement("li");
      empty.className = "empty-ranking";
      empty.textContent = "Waiting for this year's cycling history.";
      $(id).replaceChildren(empty);
    }
  }
  loading = true;
  $("refresh-button").disabled = true;
  status("Syncing your year from Strava…");
  try {
    const response = await fetch("/api/progress", {
      signal: AbortSignal.timeout(20_000),
      credentials: "omit",
      cache: "no-store",
    });
    if (!response.headers.get("Content-Type")?.includes("application/json")) {
      throw new Error("The Strava API isn't available on this site. Run npm run dev locally or deploy the complete Cloudflare Worker.");
    }
    const data = await response.json();
    if (!response.ok) {
      if (data.error === "CONFIGURATION_REQUIRED") throw new Error("Configure your Strava app in Cloudflare, then authorize your account. See the setup guide.");
      if (data.error === "NOT_CONNECTED") throw new Error("Strava isn't connected yet. Complete the authorization steps in the setup guide.");
      if (data.error === "REAUTHORIZATION_REQUIRED") throw new Error("Strava authorization needs renewing. Follow the setup guide to reconnect your account.");
      if (data.error === "STRAVA_RATE_LIMITED") throw new Error("Strava's request limit was reached. Give it 15 minutes before trying again.");
      throw new Error("Strava couldn't be synced. Try again shortly; the Worker logs may have more detail.");
    }
    render(validateProgress(data));
    $("connection-panel").hidden = true;
    status("Connected to Strava · Current calendar year (UTC), including private rides · Syncs at most every 15 minutes", "connected");
  } catch (error) {
    const detail = error.name === "TimeoutError" ? "The connection timed out. Try refreshing in a moment."
      : error instanceof TypeError ? "Can't reach the Strava backend. Check your network connection and Worker deployment."
      : error.message;
    status(`${detail}${displayedYear ? " The last successful snapshot remains visible; it is not a fresh sync." : ""}`, "error");
    $("connection-panel").hidden = false;
  } finally {
    loading = false;
    $("refresh-button").disabled = false;
  }
}

document.querySelectorAll("[data-year]").forEach((el) => { el.textContent = new Date().getUTCFullYear(); });
renderMilestones(null);
$("demo-button").addEventListener("click", () => {
  const url = new URL(location.href);
  url.searchParams.set("demo", "1");
  location.assign(url);
});
$("refresh-button").addEventListener("click", load);
const chartObserver = new ResizeObserver(() => { if (displayedData) renderCharts(displayedData); });
for (const id of ["cumulative-chart", "weekly-chart"]) chartObserver.observe($(id));

if (demo) {
  const now = new Date();
  render(validateProgress(createDemoData(now)));
  const exit = document.createElement("a");
  exit.className = "button secondary";
  const exitUrl = new URL(location.href);
  exitUrl.searchParams.delete("demo");
  exit.href = exitUrl.href;
  exit.textContent = "Leave demo";
  status("DEMO PREVIEW · These are sample numbers, not your Strava activity. Leave demo to connect your real account.", "demo");
  $("status").append(exit);
} else {
  load();
  setInterval(() => { if (!document.hidden) load(); }, 15 * 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
}

import { prepareImport, readCsv } from "./csv.js";
import { toMeters, validateProgress } from "./model.js";

const $ = (id) => document.getElementById(id);
const format = (value) => new Intl.NumberFormat("en-GB", { maximumFractionDigits: 3 }).format(value);
const errors = {
  ADMIN_SETUP_REQUIRED: "Add an ADMIN_TOKEN secret of at least 32 characters in your Cloudflare Worker settings, then try again.",
  UNAUTHORIZED: "That owner token wasn't accepted. Editing is locked.",
  INVALID_DATE: "Choose a real date in the current UTC year, no later than today.",
  INVALID_DISTANCE: "Enter a daily total from 0 to 10,000 km, with at most three decimal places.",
  REVISION_REQUIRED: "Refresh the dashboard before saving.",
  INVALID_IMPORT: "The import must contain 1–366 daily totals and a valid overlap option.",
  DUPLICATE_DATES: "The import contains duplicate dates. Preview the CSV again.",
  REQUEST_TOO_LARGE: "The request is too large. Import daily totals rather than raw activities.",
  YEAR_CHANGED_RETRY: "The calendar year changed. Refresh and preview the current year's data again.",
};

export function initializeEntries({ demo, getData, onChange, refresh }) {
  let token = "", csv, prepared;
  let dayRevision, previewRevision;
  let working = false;
  const notice = (text, error = false) => {
    $("manager-status").textContent = text;
    $("manager-status").dataset.state = error ? "error" : "info";
  };
  const clearPreview = () => { prepared = undefined; previewRevision = undefined; $("import-preview").hidden = true; };
  const busy = (value) => {
    working = value;
    document.querySelectorAll("#manage-mileage input, #manage-mileage select, #manage-mileage button, #recent-days-body button")
      .forEach((element) => { element.disabled = value || demo; });
  };
  const currentData = () => {
    const data = getData();
    if (!data || data.year !== new Date().getUTCFullYear()) throw new Error("Refresh the dashboard before saving or importing.");
    return data;
  };
  const open = () => {
    $("manage-mileage").open = true;
    $("manage-mileage").scrollIntoView({ block: "start" });
  };
  const lock = () => {
    token = "";
    csv = undefined;
    clearPreview();
    $("csv-file").value = "";
    $("csv-options").hidden = true;
    $("owner-token").value = "";
    $("day-distance").value = "";
    dayRevision = undefined;
    $("unlock-form").hidden = false;
    $("owner-tools").hidden = true;
    renderRows();
  };
  async function request(path, method = "GET", data, candidate = token) {
    const response = await fetch(path, {
      method,
      headers: { Authorization: `Bearer ${candidate}`, ...(data ? { "Content-Type": "application/json" } : {}) },
      ...(data ? { body: JSON.stringify(data) } : {}),
      credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(20_000),
    });
    if (!response.headers.get("Content-Type")?.includes("application/json")) throw new Error("The mileage API isn't available. Check the Cloudflare Worker deployment.");
    const result = await response.json();
    if (!response.ok) {
      if (response.status === 401) lock();
      if (result.error === "CONFLICT") {
        await refresh();
        dayRevision = getData()?.revision;
        clearPreview();
        throw new Error("Data changed in another tab or device. Nothing was overwritten. Review the refreshed totals and retry.");
      }
      throw new Error(errors[result.error] || "Couldn't save your mileage. Try again; the Worker logs may have more detail.");
    }
    return result;
  }
  async function perform(action) {
    if (demo) { notice("Demo is read-only. Leave demo to add your real kilometers."); return; }
    if (working) return;
    busy(true);
    try { await action(); }
    catch (error) {
      notice(error.name === "TimeoutError" ? "The request timed out. Refresh to check whether it saved before retrying."
        : error instanceof TypeError ? "Can't reach the mileage backend. Check your connection, then refresh before retrying."
        : error.message, true);
    } finally { busy(false); }
  }
  function existingNote() {
    const data = getData();
    const existing = data?.dailyDistances.find((day) => day.date === $("day-date").value);
    $("day-existing").textContent = existing
      ? `Saved total: ${format(existing.distanceKm)} km. Saving will replace it.`
      : "New date. Enter all kilometers you rode that day.";
    if (dayRevision !== undefined && data?.revision !== dayRevision) {
      $("day-existing").textContent += " Mileage changed since you started editing; review it before retrying a save.";
    }
  }
  function renderRows() {
    const data = getData();
    const days = [...(data?.dailyDistances || [])].reverse().slice(0, 14);
    const body = $("recent-days-body");
    body.replaceChildren();
    if (!days.length) {
      const row = body.insertRow();
      const cell = row.insertCell();
      cell.colSpan = 3;
      cell.textContent = "No daily totals saved yet.";
      return;
    }
    for (const day of days) {
      const row = body.insertRow();
      row.insertCell().textContent = day.date;
      row.insertCell().textContent = format(day.distanceKm);
      const actions = row.insertCell();
      actions.className = "day-actions";
      if (!token || demo) continue;
      const edit = document.createElement("button");
      edit.className = "button secondary compact";
      edit.type = "button";
      edit.disabled = working;
      edit.textContent = "Edit";
      edit.setAttribute("aria-label", `Edit ${day.date}`);
      edit.addEventListener("click", () => {
        $("day-date").value = day.date;
        $("day-distance").value = day.distanceKm;
        dayRevision = data.revision;
        existingNote();
        open();
        $("day-distance").focus({ preventScroll: true });
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.disabled = working;
      remove.className = "button secondary compact";
      remove.textContent = "Delete";
      remove.setAttribute("aria-label", `Delete ${day.date}`);
      remove.addEventListener("click", () => {
        if (remove.dataset.confirm !== "true") {
          remove.dataset.confirm = "true";
          remove.textContent = "Confirm";
          remove.setAttribute("aria-label", `Confirm deletion of ${day.date}`);
          return;
        }
        perform(async () => {
          currentData();
          const result = await request(`/admin/days/${day.date}`, "DELETE", { expectedRevision: data.revision });
          onChange(validateProgress(result));
          notice(`Deleted the daily total for ${day.date}.`);
        });
      });
      actions.append(edit, remove);
    }
  }
  function renderPreview() {
    if (!prepared) return;
    const data = currentData();
    if (data.revision !== previewRevision) {
      clearPreview();
      notice("Mileage changed since this preview. Preview the CSV again before importing.", true);
      return;
    }
    const existing = new Map(data.dailyDistances.map((day) => [day.date, toMeters(day.distanceKm)]));
    const projected = new Map(existing);
    const replace = $("csv-mode").value === "replace";
    let inserted = 0, updated = 0, unchanged = 0;
    $("import-preview-body").replaceChildren();
    for (const day of prepared.days) {
      const old = existing.get(day.date);
      const meters = toMeters(day.distanceKm);
      const row = $("import-preview-body").insertRow();
      row.insertCell().textContent = day.date;
      row.insertCell().textContent = `${format(day.distanceKm)} km`;
      let action;
      if (old === undefined) { inserted++; action = "Add day"; projected.set(day.date, meters); }
      else if (replace && old !== meters) { updated++; action = `Replace ${format(old / 1000)} km`; projected.set(day.date, meters); }
      else { unchanged++; action = `Keep ${format(old / 1000)} km`; }
      row.insertCell().textContent = action;
    }
    const stats = prepared.stats;
    const total = [...projected.values()].reduce((sum, meters) => sum + meters, 0) / 1000;
    $("import-summary").textContent = `${stats.cyclingRows} included rows → ${prepared.days.length} daily totals. After import: ${format(total)} km this year (${inserted} new dates, ${updated} replaced, ${unchanged} unchanged). Skipped: ${stats.skippedSports} other sports, ${stats.skippedYears} other years, ${stats.skippedFuture} future dates, ${stats.duplicates} duplicate activity IDs.${prepared.missingIds ? " No Activity ID column: repeated rows within this file cannot be deduplicated; check the totals." : ""} Dates are read as written, without timezone shifts.`;
    $("import-preview").hidden = false;
  }
  function populateSelect(id, csv, selected, optional = false) {
    const select = $(id);
    select.replaceChildren(new Option(optional ? "Daily totals (no activity type)" : "Choose column…", "-1"));
    csv.headers.forEach((header, index) => {
      const sample = csv.rows.find((row) => row[index].trim())?.[index].trim().slice(0, 35) || "empty";
      select.add(new Option(`${header || "Unnamed"} (#${index + 1}; e.g. ${sample})`, String(index)));
    });
    select.value = String(selected);
  }
  $("manage-button").addEventListener("click", open);
  document.querySelector('a[href="#manage-mileage"]').addEventListener("click", () => { $("manage-mileage").open = true; });
  $("unlock-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const candidate = $("owner-token").value.trim();
    $("owner-token").value = "";
    perform(async () => {
      await request("/admin/session", "GET", undefined, candidate);
      token = candidate;
      $("unlock-form").hidden = true;
      $("owner-tools").hidden = false;
      renderRows();
      notice("Editing unlocked. The token stays in this tab's memory only.");
    });
  });
  $("lock-button").addEventListener("click", () => { lock(); notice("Editing locked. Reloading the page also clears the token."); });
  $("day-date").addEventListener("change", () => {
    $("day-distance").value = getData()?.dailyDistances.find((day) => day.date === $("day-date").value)?.distanceKm ?? "";
    dayRevision = getData()?.revision;
    existingNote();
  });
  $("day-distance").addEventListener("input", () => { dayRevision ??= getData()?.revision; });
  $("day-form").addEventListener("submit", (event) => {
    event.preventDefault();
    perform(async () => {
      const date = $("day-date").value;
      const data = currentData();
      const result = await request(`/admin/days/${date}`, "PUT", {
        distanceKm: $("day-distance").valueAsNumber, expectedRevision: dayRevision ?? data.revision,
      });
      dayRevision = result.revision;
      onChange(validateProgress(result));
      notice(`Saved ${format(result.dailyDistances.find((day) => day.date === date).distanceKm)} km for ${date}.`);
    });
  });
  $("csv-file").addEventListener("change", () => {
    clearPreview();
    csv = undefined;
    $("csv-options").hidden = true;
    const file = $("csv-file").files[0];
    if (!file) return;
    perform(async () => {
      if (file.size > 20 * 1024 * 1024) throw new Error("Choose activities.csv smaller than 20 MB, not the complete archive ZIP.");
      csv = readCsv(await file.text());
      populateSelect("csv-date", csv, csv.dateColumn);
      populateSelect("csv-distance", csv, csv.distanceColumn);
      populateSelect("csv-type", csv, csv.typeColumn, true);
      $("csv-unit").value = "";
      $("csv-options").hidden = false;
      notice(`Read ${format(csv.rows.length)} rows locally. Check the columns and choose units, then preview. Nothing has been uploaded.`);
    });
  });
  for (const id of ["csv-date", "csv-distance", "csv-type", "csv-unit"]) {
    $(id).addEventListener("change", () => { clearPreview(); notice("Settings changed. Preview the import before saving."); });
  }
  $("csv-mode").addEventListener("change", () => {
    perform(async () => { if (prepared) renderPreview(); });
  });
  $("preview-import").addEventListener("click", () => {
    perform(async () => {
      clearPreview();
      currentData();
      prepared = prepareImport(csv, {
        dateColumn: Number($("csv-date").value), distanceColumn: Number($("csv-distance").value),
        typeColumn: Number($("csv-type").value), unit: $("csv-unit").value,
      });
      previewRevision = currentData().revision;
      renderPreview();
      notice("Review the daily totals below. Nothing is saved until you confirm.");
    });
  });
  $("confirm-import").addEventListener("click", () => {
    perform(async () => {
      if (!prepared) throw new Error("Preview the CSV before importing.");
      currentData();
      const result = await request("/admin/import", "POST", {
        days: prepared.days, mode: $("csv-mode").value, expectedRevision: previewRevision,
      });
      clearPreview();
      onChange(validateProgress(result));
      const { inserted, updated, skipped } = result.importResult;
      notice(`Import complete: ${inserted} dates added, ${updated} replaced, ${skipped} unchanged. Importing the same file again won't add its kilometers twice.`);
    });
  });
  $("day-date").value = new Date().toISOString().slice(0, 10);
  if (demo) notice("Demo is read-only. Leave demo to enter your own kilometers.");
  busy(false);
  return {
    update() {
      const today = new Date().toISOString().slice(0, 10);
      $("day-date").min = `${today.slice(0, 4)}-01-01`;
      $("day-date").max = today;
      if (prepared && !prepared.days[0].date.startsWith(`${new Date().getUTCFullYear()}-`)) clearPreview();
      renderRows();
      existingNote();
      if (prepared && getData()) renderPreview();
    },
  };
}

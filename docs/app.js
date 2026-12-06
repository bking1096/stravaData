/* Strava Running Analytics Dashboard */

const state = {
  allRuns: [],
  filteredRuns: [],
  allCardio: [],
  filteredCardio: [],
  rangeDays: 180,
  unit: "km", // "km" | "mi"
  granularity: "week", // "week" | "month"
  cardioGranularity: "week",
  cardioSportFilter: "ALL",
  streamCache: new Map(),
  charts: {},
  map: null,
  routeLayer: null,
};

const KM_TO_MI = 0.621371;

function fmtDateDMY(iso) {
  if (!iso) return "-";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

function fmtDuration(sec) {
  if (!sec && sec !== 0) return "-";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

function fmtPaceFromSpeed(mps, unit = state.unit) {
  if (!mps || mps <= 0) return "-";
  const metersPerUnit = unit === "mi" ? 1609.344 : 1000.0;
  return fmtPaceFromSecPerUnit((metersPerUnit / 1000.0) * (1000.0 / mps), unit);
}

function fmtPaceFromSecPerUnit(secPerUnit, unit = state.unit) {
  if (!secPerUnit || secPerUnit <= 0) return "-";
  let sec = secPerUnit;
  if (unit === "mi") sec = secPerUnit * 1.609344;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  if (rem === 60) return `${mins + 1}:00/${unit}`;
  return `${mins}:${String(rem).padStart(2, "0")}/${unit}`;
}

function fmtPaceShort(secPerKm, unit = state.unit) {
  if (!secPerKm || secPerKm <= 0) return "-";
  const sec = unit === "mi" ? secPerKm * 1.609344 : secPerKm;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  if (rem === 60) return `${mins + 1}:00`;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

function fmtDist(km, unit = state.unit) {
  const val = unit === "mi" ? km * KM_TO_MI : km;
  return `${val.toFixed(2)} ${unit}`;
}

function destroyChart(key) {
  if (state.charts[key]) {
    state.charts[key].destroy();
    delete state.charts[key];
  }
}

function applyRangeFilter() {
  const refList = state.allCardio.length ? state.allCardio : state.allRuns;
  if (!refList.length) {
    state.filteredRuns = [];
    state.filteredCardio = [];
    return;
  }
  const latest = new Date(refList[0].date + "T00:00:00Z");
  const cutoff = new Date(latest.getTime() - state.rangeDays * 86400 * 1000);
  state.filteredRuns = state.allRuns.filter((r) => new Date(r.date + "T00:00:00Z") >= cutoff);
  state.filteredCardio = state.allCardio.filter((r) => new Date(r.date + "T00:00:00Z") >= cutoff);
}

async function fetchStream(id) {
  if (state.streamCache.has(id)) return state.streamCache.get(id);
  const res = await fetch(`data/streams/${id}.json`);
  if (!res.ok) return null;
  const data = await res.json();
  state.streamCache.set(id, data);
  return data;
}

/* ---------- TAB 1: FITNESS & ILLNESS ---------- */
function renderFitnessTab() {
  const runs = state.filteredRuns;
  const kpiEl = document.getElementById("fitness-kpis");

  const totalKm = runs.reduce((a, r) => a + r.distance_km, 0);
  const totalSec = runs.reduce((a, r) => a + r.moving_time_s, 0);
  const totalElev = runs.reduce((a, r) => a + r.elevation_m, 0);
  const efRuns = runs.filter((r) => (r.gap_ef ?? r.ef) !== null);
  const avgEf = efRuns.length ? efRuns.reduce((a, r) => a + (r.gap_ef ?? r.ef), 0) / efRuns.length : null;
  const avgSpeed = totalSec > 0 ? (totalKm * 1000) / totalSec : 0;

  kpiEl.innerHTML = `
    <div class="kpi"><div class="label">Runs</div><div class="value">${runs.length}</div><div class="sub">Last ${state.rangeDays} days</div></div>
    <div class="kpi"><div class="label">Distance</div><div class="value">${(state.unit === "mi" ? totalKm * KM_TO_MI : totalKm).toFixed(1)} ${state.unit}</div><div class="sub">${fmtDuration(totalSec)} moving</div></div>
    <div class="kpi"><div class="label">Avg Pace</div><div class="value">${fmtPaceFromSpeed(avgSpeed)}</div><div class="sub">Weighted across runs</div></div>
    <div class="kpi"><div class="label">Elevation Gain</div><div class="value">${Math.round(totalElev).toLocaleString()} m</div><div class="sub">Total climbed</div></div>
    <div class="kpi"><div class="label">Mean GAP EF</div><div class="value">${avgEf ? avgEf.toFixed(3) : "-"}</div><div class="sub">Terrain-adjusted m/beat</div></div>
  `;

  // Chronological order for charts
  const chrono = [...runs].reverse();

  // EF & GAP EF Chart + 7-run rolling average
  const efPts = chrono.filter((r) => r.ef !== null);
  const efLabels = efPts.map((r) => fmtDateDMY(r.date));
  const efVals = efPts.map((r) => r.ef);
  const gapEfVals = efPts.map((r) => r.gap_ef ?? r.ef);
  const gapRoll = gapEfVals.map((_, i) => {
    const slice = gapEfVals.slice(Math.max(0, i - 6), i + 1);
    return Number((slice.reduce((a, b) => a + b, 0) / slice.length).toFixed(3));
  });

  destroyChart("ef");
  state.charts.ef = new Chart(document.getElementById("chart-ef"), {
    type: "line",
    data: {
      labels: efLabels,
      datasets: [
        {
          label: "Raw EF",
          data: efVals,
          borderColor: "rgba(56, 189, 248, 0.35)",
          pointRadius: 2,
          borderWidth: 1,
          tension: 0.2,
        },
        {
          label: "GAP EF (Terrain-Adjusted)",
          data: gapEfVals,
          borderColor: "rgba(52, 211, 153, 0.7)",
          backgroundColor: "rgba(52, 211, 153, 0.7)",
          pointRadius: 3,
          borderWidth: 1.5,
          tension: 0.2,
        },
        {
          label: "7-Run Rolling GAP EF",
          data: gapRoll,
          borderColor: "#fc5200",
          borderWidth: 2.5,
          pointRadius: 0,
          tension: 0.3,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: "#eef2f7" } } },
      scales: {
        x: { ticks: { color: "#9aa4b2", maxTicksLimit: 10 }, grid: { color: "#2a303c" } },
        y: { ticks: { color: "#9aa4b2" }, grid: { color: "#2a303c" } },
      },
    },
  });

  // Flat Pace @ 145-160 bpm Chart
  const flatPts = chrono.filter((r) => r.flat_pace_at_hr_sec !== null);
  const flatVals = flatPts.map((r) =>
    state.unit === "mi" ? Number((r.flat_pace_at_hr_sec * 1.609344).toFixed(1)) : r.flat_pace_at_hr_sec
  );

  destroyChart("paceHr");
  state.charts.paceHr = new Chart(document.getElementById("chart-pace-hr"), {
    type: "line",
    data: {
      labels: flatPts.map((r) => fmtDateDMY(r.date)),
      datasets: [
        {
          label: `Flat Pace @ 145–160 bpm (/${state.unit})`,
          data: flatVals,
          borderColor: "#34d399",
          backgroundColor: "rgba(52, 211, 153, 0.2)",
          pointRadius: 3.5,
          borderWidth: 2,
          tension: 0.25,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: "#eef2f7" } },
        tooltip: {
          callbacks: {
            label: (ctx) => ` ${fmtPaceShort(flatPts[ctx.dataIndex].flat_pace_at_hr_sec)}/${state.unit}`,
          },
        },
      },
      scales: {
        x: { ticks: { color: "#9aa4b2", maxTicksLimit: 10 }, grid: { color: "#2a303c" } },
        y: {
          reverse: true,
          ticks: {
            color: "#9aa4b2",
            callback: (val) => {
              const m = Math.floor(val / 60);
              const s = Math.round(val % 60);
              return `${m}:${String(s).padStart(2, "0")}`;
            },
          },
          grid: { color: "#2a303c" },
        },
      },
    },
  });

  // Runs Table
  const tbody = document.querySelector("#runs-table tbody");
  tbody.innerHTML = runs
    .map((r) => {
      const dec = r.decoupling_pct !== null ? `${r.decoupling_pct > 0 ? "+" : ""}${r.decoupling_pct.toFixed(1)}%` : "-";
      const gapStr = r.gap_speed ? fmtPaceFromSpeed(r.gap_speed) : "-";
      const gapEfVal = r.gap_ef ?? r.ef;
      return `
        <tr data-id="${r.id}">
          <td>${fmtDateDMY(r.date)}</td>
          <td>${r.name}</td>
          <td>${fmtDist(r.distance_km)}</td>
          <td>${fmtDuration(r.moving_time_s)}</td>
          <td>${Math.round(r.elevation_m)} m</td>
          <td>${fmtPaceFromSpeed(r.avg_speed)}</td>
          <td>${gapStr}</td>
          <td>${r.avg_hr ? Math.round(r.avg_hr) : "-"}</td>
          <td>${r.max_hr || "-"}</td>
          <td>${gapEfVal !== null ? gapEfVal.toFixed(3) : "-"}</td>
          <td>${dec}</td>
        </tr>`;
    })
    .join("");

  tbody.querySelectorAll("tr").forEach((tr) => {
    tr.addEventListener("click", () => {
      const id = Number(tr.dataset.id);
      document.getElementById("explorer-select").value = String(id);
      switchTab("explorer");
      loadExplorerRun(id);
    });
  });
}

/* ---------- TAB 2: STREAM EXPLORER ---------- */
async function loadExplorerRun(runId) {
  const run = state.allRuns.find((r) => r.id === runId) || state.allCardio.find((r) => r.id === runId);
  if (!run) return;

  const metaEl = document.getElementById("explorer-meta");
  metaEl.innerHTML = `
    <span class="pill">${fmtDateDMY(run.date)}</span>
    <span class="pill">${run.sport_type}</span>
    <span class="pill">${fmtDist(run.distance_km)}</span>
    <span class="pill">${fmtDuration(run.moving_time_s)}</span>
    <span class="pill">${fmtPaceFromSpeed(run.avg_speed)}</span>
    <span class="pill">HR: ${run.avg_hr ? Math.round(run.avg_hr) : "-"} / ${run.max_hr || "-"} bpm</span>
    <span class="pill">Elev: ${Math.round(run.elevation_m)} m</span>
    <span class="pill">EF: ${run.ef != null ? run.ef.toFixed(3) : "-"}</span>
  `;

  const streams = await fetchStream(runId);
  if (!streams) return;

  const labels = (streams.distance_km || streams.time || []).map((v, i) =>
    streams.distance_km ? `${(state.unit === "mi" ? v * KM_TO_MI : v).toFixed(2)} ${state.unit}` : fmtDuration(v)
  );

  // Pace & HR chart
  destroyChart("streamPaceHr");
  const paceVals = (streams.pace_sec || []).map((p) =>
    p === null ? null : state.unit === "mi" ? Number((p * 1.609344).toFixed(1)) : p
  );

  state.charts.streamPaceHr = new Chart(document.getElementById("chart-stream-pace-hr"), {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: `Pace (/${state.unit})`,
          data: paceVals,
          yAxisID: "yPace",
          borderColor: "#38bdf8",
          borderWidth: 1.8,
          pointRadius: 0,
          spanGaps: true,
          tension: 0.2,
        },
        {
          label: "Heart Rate (bpm)",
          data: streams.hr || [],
          yAxisID: "yHr",
          borderColor: "#f87171",
          borderWidth: 1.8,
          pointRadius: 0,
          tension: 0.2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { labels: { color: "#eef2f7" } },
        tooltip: {
          callbacks: {
            label: (ctx) => {
              if (ctx.datasetIndex === 0 && ctx.raw !== null) {
                const m = Math.floor(ctx.raw / 60);
                const s = Math.round(ctx.raw % 60);
                return ` Pace: ${m}:${String(s).padStart(2, "0")}/${state.unit}`;
              }
              return ` HR: ${ctx.raw} bpm`;
            },
          },
        },
      },
      scales: {
        x: { ticks: { color: "#9aa4b2", maxTicksLimit: 8 }, grid: { color: "#2a303c" } },
        yPace: {
          type: "linear",
          position: "left",
          reverse: true,
          ticks: {
            color: "#38bdf8",
            callback: (val) => `${Math.floor(val / 60)}:${String(Math.round(val % 60)).padStart(2, "0")}`,
          },
          grid: { color: "#2a303c" },
        },
        yHr: {
          type: "linear",
          position: "right",
          ticks: { color: "#f87171" },
          grid: { drawOnChartArea: false },
        },
      },
    },
  });

  // Elevation & Cadence chart
  destroyChart("streamElevCad");
  state.charts.streamElevCad = new Chart(document.getElementById("chart-stream-elev-cad"), {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Elevation (m)",
          data: streams.altitude || [],
          yAxisID: "yAlt",
          borderColor: "#34d399",
          backgroundColor: "rgba(52, 211, 153, 0.14)",
          fill: true,
          borderWidth: 1.8,
          pointRadius: 0,
          tension: 0.2,
        },
        {
          label: "Cadence (spm)",
          data: streams.cadence || [],
          yAxisID: "yCad",
          borderColor: "#a78bfa",
          borderWidth: 1.5,
          pointRadius: 0,
          tension: 0.2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { labels: { color: "#eef2f7" } } },
      scales: {
        x: { ticks: { color: "#9aa4b2", maxTicksLimit: 8 }, grid: { color: "#2a303c" } },
        yAlt: { type: "linear", position: "left", ticks: { color: "#34d399" }, grid: { color: "#2a303c" } },
        yCad: { type: "linear", position: "right", ticks: { color: "#a78bfa" }, grid: { drawOnChartArea: false } },
      },
    },
  });

  // Leaflet GPS Route Map
  const gpsStatus = document.getElementById("gps-status");
  if (!state.map) {
    state.map = L.map("route-map");
    L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
      attribution: "&copy; OpenStreetMap &copy; CARTO",
      maxZoom: 19,
    }).addTo(state.map);
  }
  if (state.routeLayer) {
    state.map.removeLayer(state.routeLayer);
    state.routeLayer = null;
  }

  if (streams.latlng && streams.latlng.length > 1) {
    gpsStatus.textContent = `${streams.latlng.length} GPS points`;
    state.routeLayer = L.polyline(streams.latlng, { color: "#fc5200", weight: 3.5 }).addTo(state.map);
    setTimeout(() => {
      state.map.invalidateSize();
      state.map.fitBounds(state.routeLayer.getBounds(), { padding: [20, 20] });
    }, 50);
  } else {
    gpsStatus.textContent = "No GPS track for this activity (indoor/treadmill)";
    state.map.setView([51.505, -0.09], 11);
  }
}

/* ---------- TAB 3: VOLUME & ELEVATION ---------- */
function getWeekKey(dateStr) {
  const dt = new Date(dateStr + "T00:00:00Z");
  const day = (dt.getUTCDay() + 6) % 7; // Monday = 0
  dt.setUTCDate(dt.getUTCDate() - day);
  return dt.toISOString().slice(0, 10);
}

function renderVolumeTab() {
  const buckets = new Map();
  const chrono = [...state.filteredRuns].reverse();
  for (const r of chrono) {
    const key = state.granularity === "month" ? r.date.slice(0, 7) : getWeekKey(r.date);
    if (!buckets.has(key)) buckets.set(key, { dist: 0, elev: 0, count: 0 });
    const b = buckets.get(key);
    b.dist += state.unit === "mi" ? r.distance_km * KM_TO_MI : r.distance_km;
    b.elev += r.elevation_m;
    b.count += 1;
  }

  const keys = Array.from(buckets.keys());
  const labels = keys.map((k) => (state.granularity === "month" ? `${k.slice(5, 7)}/${k.slice(0, 4)}` : fmtDateDMY(k)));
  const dists = keys.map((k) => Number(buckets.get(k).dist.toFixed(1)));
  const elevs = keys.map((k) => Math.round(buckets.get(k).elev));

  destroyChart("volDist");
  state.charts.volDist = new Chart(document.getElementById("chart-vol-dist"), {
    type: "bar",
    data: {
      labels,
      datasets: [{ label: `Distance (${state.unit})`, data: dists, backgroundColor: "#fc5200", borderRadius: 4 }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: "#eef2f7" } } },
      scales: {
        x: { ticks: { color: "#9aa4b2", maxTicksLimit: 12 }, grid: { display: false } },
        y: { ticks: { color: "#9aa4b2" }, grid: { color: "#2a303c" } },
      },
    },
  });

  destroyChart("volElev");
  state.charts.volElev = new Chart(document.getElementById("chart-vol-elev"), {
    type: "bar",
    data: {
      labels,
      datasets: [{ label: "Elevation Gain (m)", data: elevs, backgroundColor: "#34d399", borderRadius: 4 }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: "#eef2f7" } } },
      scales: {
        x: { ticks: { color: "#9aa4b2", maxTicksLimit: 12 }, grid: { display: false } },
        y: { ticks: { color: "#9aa4b2" }, grid: { color: "#2a303c" } },
      },
    },
  });
}

/* ---------- TAB 4: COMPARE ---------- */
function summarizePeriod(runs) {
  if (!runs.length) return null;
  const dist = runs.reduce((a, r) => a + r.distance_km, 0);
  const sec = runs.reduce((a, r) => a + r.moving_time_s, 0);
  const elev = runs.reduce((a, r) => a + r.elevation_m, 0);
  const hrRuns = runs.filter((r) => r.avg_hr);
  const efRuns = runs.filter((r) => r.ef !== null);
  const flatRuns = runs.filter((r) => r.flat_pace_at_hr_sec !== null);
  return {
    count: runs.length,
    dist,
    avgSpd: sec > 0 ? (dist * 1000) / sec : 0,
    elev,
    avgHr: hrRuns.length ? hrRuns.reduce((a, r) => a + r.avg_hr, 0) / hrRuns.length : null,
    avgEf: efRuns.length ? efRuns.reduce((a, r) => a + r.ef, 0) / efRuns.length : null,
    flatPace: flatRuns.length ? flatRuns.reduce((a, r) => a + r.flat_pace_at_hr_sec, 0) / flatRuns.length : null,
  };
}

function renderPeriodCompare() {
  const aStart = document.getElementById("period-a-start").value;
  const aEnd = document.getElementById("period-a-end").value;
  const bStart = document.getElementById("period-b-start").value;
  const bEnd = document.getElementById("period-b-end").value;

  const runsA = state.allRuns.filter((r) => r.date >= aStart && r.date <= aEnd);
  const runsB = state.allRuns.filter((r) => r.date >= bStart && r.date <= bEnd);
  const sA = summarizePeriod(runsA);
  const sB = summarizePeriod(runsB);
  const el = document.getElementById("period-compare-results");

  if (!sA || !sB) {
    el.innerHTML = `<p class="hint">Select date ranges containing at least 1 run each.</p>`;
    return;
  }

  el.innerHTML = `
    <table>
      <thead><tr><th>Metric</th><th>Period A</th><th>Period B</th></tr></thead>
      <tbody>
        <tr><td>Runs</td><td>${sA.count}</td><td>${sB.count}</td></tr>
        <tr><td>Total Distance</td><td>${fmtDist(sA.dist)}</td><td>${fmtDist(sB.dist)}</td></tr>
        <tr><td>Avg Pace</td><td>${fmtPaceFromSpeed(sA.avgSpd)}</td><td>${fmtPaceFromSpeed(sB.avgSpd)}</td></tr>
        <tr><td>Elevation Gain</td><td>${Math.round(sA.elev)} m</td><td>${Math.round(sB.elev)} m</td></tr>
        <tr><td>Mean HR</td><td>${sA.avgHr ? Math.round(sA.avgHr) + " bpm" : "-"}</td><td>${sB.avgHr ? Math.round(sB.avgHr) + " bpm" : "-"}</td></tr>
        <tr><td>Mean EF</td><td>${sA.avgEf ? sA.avgEf.toFixed(3) : "-"}</td><td>${sB.avgEf ? sB.avgEf.toFixed(3) : "-"}</td></tr>
        <tr><td>Flat Pace @ 145–160</td><td>${sA.flatPace ? fmtPaceFromSecPerUnit(sA.flatPace) : "-"}</td><td>${sB.flatPace ? fmtPaceFromSecPerUnit(sB.flatPace) : "-"}</td></tr>
      </tbody>
    </table>`;
}

async function renderRunCompare() {
  const idA = Number(document.getElementById("compare-run-a").value);
  const idB = Number(document.getElementById("compare-run-b").value);
  const rA = state.allRuns.find((r) => r.id === idA);
  const rB = state.allRuns.find((r) => r.id === idB);
  if (!rA || !rB) return;

  document.getElementById("run-compare-stats").innerHTML = `
    <table>
      <thead><tr><th>Metric</th><th>${fmtDateDMY(rA.date)}</th><th>${fmtDateDMY(rB.date)}</th></tr></thead>
      <tbody>
        <tr><td>Distance</td><td>${fmtDist(rA.distance_km)}</td><td>${fmtDist(rB.distance_km)}</td></tr>
        <tr><td>Time</td><td>${fmtDuration(rA.moving_time_s)}</td><td>${fmtDuration(rB.moving_time_s)}</td></tr>
        <tr><td>Pace</td><td>${fmtPaceFromSpeed(rA.avg_speed)}</td><td>${fmtPaceFromSpeed(rB.avg_speed)}</td></tr>
        <tr><td>Avg / Max HR</td><td>${rA.avg_hr ? Math.round(rA.avg_hr) : "-"} / ${rA.max_hr || "-"}</td><td>${rB.avg_hr ? Math.round(rB.avg_hr) : "-"} / ${rB.max_hr || "-"}</td></tr>
        <tr><td>EF</td><td>${rA.ef !== null ? rA.ef.toFixed(3) : "-"}</td><td>${rB.ef !== null ? rB.ef.toFixed(3) : "-"}</td></tr>
        <tr><td>Decoupling</td><td>${rA.decoupling_pct !== null ? rA.decoupling_pct + "%" : "-"}</td><td>${rB.decoupling_pct !== null ? rB.decoupling_pct + "%" : "-"}</td></tr>
      </tbody>
    </table>`;

  const [sA, sB] = await Promise.all([fetchStream(idA), fetchStream(idB)]);
  if (!sA || !sB) return;

  const bins = Array.from({ length: 51 }, (_, i) => i * 2); // 0% to 100%
  const resampleHr = (streams) => {
    const hr = streams.hr || [];
    if (!hr.length) return [];
    return bins.map((pct) => hr[Math.min(hr.length - 1, Math.round((pct / 100) * (hr.length - 1)))]);
  };

  destroyChart("compareStreams");
  state.charts.compareStreams = new Chart(document.getElementById("chart-compare-streams"), {
    type: "line",
    data: {
      labels: bins.map((p) => `${p}%`),
      datasets: [
        {
          label: `${fmtDateDMY(rA.date)} — ${rA.name}`,
          data: resampleHr(sA),
          borderColor: "#38bdf8",
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.2,
        },
        {
          label: `${fmtDateDMY(rB.date)} — ${rB.name}`,
          data: resampleHr(sB),
          borderColor: "#fc5200",
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: "#eef2f7" } } },
      scales: {
        x: { ticks: { color: "#9aa4b2" }, grid: { color: "#2a303c" } },
        y: { ticks: { color: "#9aa4b2" }, grid: { color: "#2a303c" } },
      },
    },
  });
}

/* ---------- TAB 4: CARDIO LOAD ---------- */
function sportGroup(sport) {
  if (sport === "Run" || sport === "TrailRun" || sport === "VirtualRun") return "Running";
  if (sport === "Ride" || sport === "VirtualRide" || sport === "GravelRide" || sport === "MountainBikeRide") return "Cycling";
  if (sport === "EBikeRide" || sport === "EMountainBikeRide") return "E-Bike";
  if (sport === "Hike" || sport === "Walk") return "Hike / Walk";
  return "Other Cardio";
}

function renderCardioTab() {
  const all = state.filteredCardio;
  const filtered = state.cardioSportFilter === "ALL"
    ? all
    : all.filter((w) => w.sport_type === state.cardioSportFilter);

  const totalHrs = filtered.reduce((a, w) => a + w.moving_time_s, 0) / 3600;
  const weeks = Math.max(1, state.rangeDays / 7);
  const runHrs = all.filter((w) => sportGroup(w.sport_type) === "Running").reduce((a, w) => a + w.moving_time_s, 0) / 3600;
  const bikeHrs = all.filter((w) => sportGroup(w.sport_type) === "Cycling").reduce((a, w) => a + w.moving_time_s, 0) / 3600;
  const otherHrs = Math.max(0, all.reduce((a, w) => a + w.moving_time_s, 0) / 3600 - runHrs - bikeHrs);

  document.getElementById("cardio-kpis").innerHTML = `
    <div class="kpi"><div class="label">Workouts</div><div class="value">${filtered.length}</div><div class="sub">Last ${state.rangeDays} days</div></div>
    <div class="kpi"><div class="label">Total Cardio</div><div class="value">${totalHrs.toFixed(1)} h</div><div class="sub">${(totalHrs / weeks).toFixed(1)} h / week</div></div>
    <div class="kpi"><div class="label">Running</div><div class="value">${runHrs.toFixed(1)} h</div><div class="sub">${all.length ? Math.round((runHrs / (runHrs + bikeHrs + otherHrs || 1)) * 100) : 0}% of total</div></div>
    <div class="kpi"><div class="label">Cycling</div><div class="value">${bikeHrs.toFixed(1)} h</div><div class="sub">${all.length ? Math.round((bikeHrs / (runHrs + bikeHrs + otherHrs || 1)) * 100) : 0}% of total</div></div>
    <div class="kpi"><div class="label">E-Bike / Other</div><div class="value">${otherHrs.toFixed(1)} h</div><div class="sub">Hike, Stairs, Swim, etc.</div></div>
  `;

  const groups = [
    { name: "Running", color: "#fc5200" },
    { name: "Cycling", color: "#38bdf8" },
    { name: "E-Bike", color: "#a78bfa" },
    { name: "Hike / Walk", color: "#34d399" },
    { name: "Other Cardio", color: "#fbbf24" },
  ];

  const buckets = new Map();
  const chrono = [...filtered].reverse();
  for (const w of chrono) {
    const key = state.cardioGranularity === "month" ? w.date.slice(0, 7) : getWeekKey(w.date);
    if (!buckets.has(key)) buckets.set(key, {});
    const g = sportGroup(w.sport_type);
    const b = buckets.get(key);
    b[g] = (b[g] || 0) + w.moving_time_s / 3600;
  }

  const keys = Array.from(buckets.keys());
  const labels = keys.map((k) => (state.cardioGranularity === "month" ? `${k.slice(5, 7)}/${k.slice(0, 4)}` : fmtDateDMY(k)));

  destroyChart("cardioHours");
  state.charts.cardioHours = new Chart(document.getElementById("chart-cardio-hours"), {
    type: "bar",
    data: {
      labels,
      datasets: groups.map((g) => ({
        label: g.name,
        data: keys.map((k) => Number((buckets.get(k)[g.name] || 0).toFixed(2))),
        backgroundColor: g.color,
        borderRadius: 2,
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: "#eef2f7" } } },
      scales: {
        x: { stacked: true, ticks: { color: "#9aa4b2", maxTicksLimit: 12 }, grid: { display: false } },
        y: { stacked: true, ticks: { color: "#9aa4b2", callback: (v) => `${v}h` }, grid: { color: "#2a303c" } },
      },
    },
  });

  const tbody = document.querySelector("#cardio-table tbody");
  tbody.innerHTML = filtered
    .map((w) => `
      <tr data-id="${w.id}" data-streams="${w.has_streams}" style="cursor:${w.has_streams ? "pointer" : "default"}">
        <td>${fmtDateDMY(w.date)}</td>
        <td>${w.sport_type}</td>
        <td>${w.name}</td>
        <td>${fmtDuration(w.moving_time_s)}</td>
        <td>${w.distance_km > 0 ? fmtDist(w.distance_km) : "-"}</td>
        <td>${w.elevation_m > 0 ? Math.round(w.elevation_m) + " m" : "-"}</td>
        <td>${w.avg_hr ? Math.round(w.avg_hr) : "-"}</td>
        <td>${w.max_hr || "-"}</td>
        <td>${w.has_streams ? "View" : "-"}</td>
      </tr>`)
    .join("");

  tbody.querySelectorAll("tr[data-streams='true']").forEach((tr) => {
    tr.addEventListener("click", () => {
      const id = Number(tr.dataset.id);
      document.getElementById("explorer-select").value = String(id);
      switchTab("explorer");
      loadExplorerRun(id);
    });
  });
}

/* ---------- NAVIGATION & INIT ---------- */
function switchTab(tabName) {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tabName}`));
  if (tabName === "explorer") {
    const id = Number(document.getElementById("explorer-select").value);
    if (id) loadExplorerRun(id);
  } else if (tabName === "volume") {
    renderVolumeTab();
  } else if (tabName === "cardio") {
    renderCardioTab();
  } else if (tabName === "compare") {
    renderPeriodCompare();
    renderRunCompare();
  }
}

function renderAll() {
  applyRangeFilter();
  renderFitnessTab();
  const activeTab = document.querySelector(".tab.active")?.dataset.tab;
  if (activeTab === "volume") renderVolumeTab();
  if (activeTab === "cardio") renderCardioTab();
  if (activeTab === "explorer") {
    const id = Number(document.getElementById("explorer-select").value);
    if (id) loadExplorerRun(id);
  }
}

async function init() {
  const [runsRes, cardioRes] = await Promise.all([
    fetch("data/runs.json"),
    fetch("data/cardio.json").catch(() => null),
  ]);
  state.allRuns = await runsRes.json();
  state.allCardio = cardioRes && cardioRes.ok ? await cardioRes.json() : state.allRuns;

  if (state.allCardio.length) {
    const newest = fmtDateDMY(state.allCardio[0].date);
    const oldest = fmtDateDMY(state.allCardio[state.allCardio.length - 1].date);
    document.getElementById("dataset-subtitle").textContent =
      `${state.allRuns.length} runs • ${state.allCardio.length} cardio workouts • ${oldest} – ${newest}`;
  }

  // Populate sport filter for Cardio Load tab
  const sports = Array.from(new Set(state.allCardio.map((w) => w.sport_type))).sort();
  const sportSelect = document.getElementById("cardio-sport-filter");
  sportSelect.innerHTML = `<option value="ALL">All Cardio Sports</option>` +
    sports.map((s) => `<option value="${s}">${s}</option>`).join("");

  // Populate Stream Explorer with all workouts that have streams
  const streamWorkouts = state.allCardio.filter((w) => w.has_streams);
  const explorerSource = streamWorkouts.length ? streamWorkouts : state.allRuns;
  document.getElementById("explorer-select").innerHTML = explorerSource
    .map((r) => `<option value="${r.id}">${fmtDateDMY(r.date)} [${r.sport_type}] — ${r.name} (${r.distance_km > 0 ? fmtDist(r.distance_km) : fmtDuration(r.moving_time_s)})</option>`)
    .join("");

  // Populate run comparison selectors
  const runOptionsHtml = state.allRuns
    .map((r) => `<option value="${r.id}">${fmtDateDMY(r.date)} — ${r.name} (${fmtDist(r.distance_km)})</option>`)
    .join("");
  document.getElementById("compare-run-a").innerHTML = runOptionsHtml;
  document.getElementById("compare-run-b").innerHTML = runOptionsHtml;

  // Pre-select Early Nov vs Early Dec runs if available
  const nov3 = state.allRuns.find((r) => r.date === "2026-11-03");
  const dec3 = state.allRuns.find((r) => r.date === "2026-12-03");
  if (nov3) document.getElementById("compare-run-a").value = String(nov3.id);
  if (dec3) document.getElementById("compare-run-b").value = String(dec3.id);
  else if (state.allRuns.length > 1) document.getElementById("compare-run-b").value = String(state.allRuns[1].id);

  // Pre-fill Period A & B (Early Nov vs Late Nov/Early Dec)
  document.getElementById("period-a-start").value = "2026-11-01";
  document.getElementById("period-a-end").value = "2026-11-10";
  document.getElementById("period-b-start").value = "2026-11-17";
  document.getElementById("period-b-end").value = "2026-12-06";

  // Event listeners
  document.querySelectorAll(".tab").forEach((btn) =>
    btn.addEventListener("click", () => switchTab(btn.dataset.tab))
  );
  document.querySelectorAll("#range-selector button").forEach((btn) =>
    btn.addEventListener("click", () => {
      document.querySelectorAll("#range-selector button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.rangeDays = Number(btn.dataset.range);
      renderAll();
    })
  );
  document.querySelectorAll("#unit-selector button").forEach((btn) =>
    btn.addEventListener("click", () => {
      document.querySelectorAll("#unit-selector button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.unit = btn.dataset.unit;
      renderAll();
      if (document.querySelector(".tab.active")?.dataset.tab === "compare") {
        renderPeriodCompare();
        renderRunCompare();
      }
    })
  );
  document.querySelectorAll("#volume-granularity button").forEach((btn) =>
    btn.addEventListener("click", () => {
      document.querySelectorAll("#volume-granularity button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.granularity = btn.dataset.gran;
      renderVolumeTab();
    })
  );
  document.querySelectorAll("#cardio-granularity button").forEach((btn) =>
    btn.addEventListener("click", () => {
      document.querySelectorAll("#cardio-granularity button").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.cardioGranularity = btn.dataset.gran;
      renderCardioTab();
    })
  );
  sportSelect.addEventListener("change", (e) => {
    state.cardioSportFilter = e.target.value;
    renderCardioTab();
  });

  document.getElementById("explorer-select").addEventListener("change", (e) => loadExplorerRun(Number(e.target.value)));
  ["period-a-start", "period-a-end", "period-b-start", "period-b-end"].forEach((id) =>
    document.getElementById(id).addEventListener("change", renderPeriodCompare)
  );
  ["compare-run-a", "compare-run-b"].forEach((id) =>
    document.getElementById(id).addEventListener("change", renderRunCompare)
  );

  renderAll();
}

init();

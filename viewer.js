"use strict";

const API_URL =
  "https://lsrexbftifjpjcxsvupx.supabase.co/functions/v1/view-report-evidence";
const TOKEN_KEY = "progress-agency-report-evidence-token";

let reportData = null;
let map = null;
let canvasRenderer = null;
let selectedRun = null;
let selectedSegmentId = null;
let playbackMarker = null;
let playbackTimer = null;
let playbackIndex = 0;
let mapLayers = [];
const pointsByRun = new Map();
const routeByRun = new Map();
const riskRoutesByRun = new Map();

const byId = (id) => document.getElementById(id);
const safeText = (value) => String(value == null ? "" : value);
const escapeHtml = (value) =>
  safeText(value).replace(/[&<>"']/g, (character) =>
    ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[character]);
const numberText = (value, digits = 1) =>
  Number.isFinite(Number(value))
    ? Number(value).toFixed(digits).replace(".", ",")
    : "-";
const kmh = (value) => `${numberText(value)} km/h`;
const seconds = (value) => `${numberText(value)} s`;
const localTime = (value) =>
  value
    ? new Date(value).toLocaleString("sk-SK", { timeZone: "Europe/Bratislava" })
    : "-";

function parseHash() {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""));
  return { run: params.get("run"), segment: params.get("segment") };
}

function setHash(runId, segmentId) {
  const params = new URLSearchParams();
  if (runId) params.set("run", runId);
  if (segmentId) params.set("segment", segmentId);
  history.replaceState(null, "", `${location.pathname}#${params.toString()}`);
}

function evidenceToken() {
  const url = new URL(location.href);
  const fromUrl = url.searchParams.get("token");
  if (fromUrl) {
    sessionStorage.setItem(TOKEN_KEY, fromUrl);
    url.searchParams.delete("token");
    history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    return fromUrl;
  }
  return sessionStorage.getItem(TOKEN_KEY) || "";
}

function showError(message) {
  byId("loadingPanel").hidden = true;
  byId("viewerControls").hidden = true;
  byId("player").hidden = true;
  byId("errorPanel").textContent = message;
  byId("errorPanel").hidden = false;
}

function clearLayers() {
  for (const layer of mapLayers) map.removeLayer(layer);
  mapLayers = [];
  playbackMarker = null;
}

function addLayer(layer) {
  mapLayers.push(layer);
  layer.addTo(map);
  return layer;
}

function runPoints(runId) {
  return pointsByRun.get(runId) || [];
}

function boundsFor(points) {
  const bounds = L.latLngBounds([]);
  for (const point of points) bounds.extend([point.latitude, point.longitude]);
  return bounds;
}

function selectedWorkersRuns() {
  if (!reportData) return [];
  const worker = byId("workerSelect").value;
  const riskOnly = byId("riskOnly").checked;
  return reportData.runs.filter((run) =>
    (!worker || run.workerName === worker) && (!riskOnly || run.isRisk)
  );
}

function populateWorkerSelect() {
  const workers = [...new Set(reportData.runs.map((run) => run.workerName))]
    .sort((a, b) => a.localeCompare(b, "sk"));
  byId("workerSelect").innerHTML = [
    '<option value="">Všetci pracovníci</option>',
  ]
    .concat(
      workers.map((worker) =>
        `<option value="${escapeHtml(worker)}">${escapeHtml(worker)}</option>`
      ),
    )
    .join("");
}

function populateRunSelect(preferredRunId) {
  const runs = selectedWorkersRuns();
  byId("runSelect").innerHTML = runs.map((run) =>
    `<option value="${escapeHtml(run.patrolRunId)}">${
      escapeHtml(run.workerName)
    } · ${escapeHtml(run.stationCode)} · ${
      escapeHtml(localTime(run.startedAt))
    }</option>`
  ).join("");
  const available = runs.some((run) => run.patrolRunId === preferredRunId);
  if (available) byId("runSelect").value = preferredRunId;
  return runs;
}

function renderRunCards() {
  const runs = selectedWorkersRuns();
  byId("runCards").innerHTML = runs.map((run) => `
    <article class="run-card ${run.isRisk ? "risk" : ""} ${
    selectedRun?.patrolRunId === run.patrolRunId ? "active" : ""
  }">
      <h2>${escapeHtml(run.workerName)}</h2>
      <p>${escapeHtml(run.stationCode)} · ${escapeHtml(run.patrolType)}</p>
      <div class="run-metrics">
        <span><b>GPS body</b>${escapeHtml(run.rawPointCount)}</span>
        <span><b>Typická rýchlosť</b>${
    escapeHtml(kmh(run.movement.typicalSpeedKmh))
  }</span>
        <span><b>Robustné maximum</b>${
    escapeHtml(kmh(run.movement.robustMaxSpeedKmh))
  }</span>
        <span><b>Rýchly úsek</b>${
    escapeHtml(seconds(run.movement.smoothFastSegmentSeconds))
  }</span>
      </div>
      <button type="button" data-run="${
    escapeHtml(run.patrolRunId)
  }">Zobraziť trasu</button>
    </article>
  `).join("");
  document.querySelectorAll("[data-run]").forEach((button) => {
    button.addEventListener(
      "click",
      () => selectRun(button.dataset.run, null, true),
    );
  });
}

function riskDetail(run, risk) {
  return `<b>${escapeHtml(run.workerName)}</b><br>
    Rizikový úsek ${escapeHtml(localTime(risk.startAt))} až ${
    escapeHtml(localTime(risk.endAt))
  }<br>
    Trvanie: ${escapeHtml(seconds(risk.durationSeconds))}<br>
    Vzdialenosť: ${escapeHtml(numberText(risk.distanceMeters))} m<br>
    Priemer: ${escapeHtml(kmh(risk.averageSpeedKmh))}<br>
    Maximum: ${escapeHtml(kmh(risk.maxSpeedKmh))}<br>
    Robustné maximum: ${escapeHtml(kmh(risk.robustSpeedKmh))}<br>
    GPS presnosť: ${escapeHtml(numberText(risk.averageAccuracyMeters))} až ${
    escapeHtml(numberText(risk.worstAccuracyMeters))
  } m<br>
    Verdikt: ${escapeHtml(run.movement.movementVerdict)} / ${
    escapeHtml(run.movement.movementConfidence)
  }<br><br>
    GPS samotné nerozlišuje auto, bicykel a beh.`;
}

function pointDetail(run, point) {
  return `<b>${escapeHtml(run.workerName)}</b><br>
    ${escapeHtml(run.stationCode)}<br>
    Bod #${escapeHtml(point.index)} · ${
    escapeHtml(localTime(point.recordedAt))
  }<br>
    Presnosť: ${escapeHtml(numberText(point.accuracyMeters))} m<br>
    Rýchlosť zariadenia: ${escapeHtml(kmh(point.deviceSpeedKmh))}<br>
    Rýchlosť segmentu: ${escapeHtml(kmh(point.computedSegmentSpeedKmh))}<br>
    Stav: ${point.accepted ? "accepted" : "rejected"} ${
    escapeHtml(point.rejectionReason || "")
  }`;
}

function runDetail(run) {
  const health = run.captureHealth || {};
  byId("detail").innerHTML = `<b>${escapeHtml(run.workerName)}</b><br>
    ${escapeHtml(run.stationCode)}<br>
    Plán: ${escapeHtml(localTime(run.scheduledFor))}<br>
    Začiatok: ${escapeHtml(localTime(run.startedAt))}<br>
    Koniec: ${escapeHtml(localTime(run.completedAt))}<br>
    GPS body: ${escapeHtml(run.rawPointCount)}<br>
    Typická rýchlosť: ${escapeHtml(kmh(run.movement.typicalSpeedKmh))}<br>
    Robustné maximum: ${escapeHtml(kmh(run.movement.robustMaxSpeedKmh))}<br>
    Plynulý rýchly úsek: ${
    escapeHtml(seconds(run.movement.smoothFastSegmentSeconds))
  }<br>
    Verdikt: ${escapeHtml(run.movement.movementVerdict)} / ${
    escapeHtml(run.movement.movementConfidence)
  }<br><br>
    <b>Kvalita zberu</b><br>
    Medián intervalu: ${
    escapeHtml(numberText(health.medianIntervalMs, 0))
  } ms<br>
    P90 interval: ${escapeHtml(numberText(health.p90IntervalMs, 0))} ms<br>
    Dosiahnutá frekvencia: ${
    escapeHtml(numberText(health.achievedSamplesPerSecond, 2))
  } bod/s<br>
    Najdlhšia medzera: ${escapeHtml(numberText(health.longestGapSeconds))} s<br>
    Screen-off body: ${escapeHtml(health.screenOffPoints ?? "-")}<br>
    ${escapeHtml(run.movement.label || "")}`;
}

function renderSelectedRun(fitAfter) {
  if (!selectedRun) return;
  clearLayers();
  playbackIndex = 0;
  const points = runPoints(selectedRun.patrolRunId);
  const acceptedCoordinates = (routeByRun.get(selectedRun.patrolRunId) ||
    points.filter((point) => point.accepted).map((
      point,
    ) => [point.longitude, point.latitude]))
    .map((coordinate) => [coordinate[1], coordinate[0]]);

  if (acceptedCoordinates.length > 1) {
    addLayer(L.polyline(acceptedCoordinates, {
      renderer: canvasRenderer,
      color: "#22c55e",
      weight: 4,
      opacity: 0.9,
    }));
  }

  const storedRiskRoutes = riskRoutesByRun.get(selectedRun.patrolRunId) ||
    new Map();
  for (const risk of selectedRun.riskSegments || []) {
    const coordinates = (storedRiskRoutes.get(risk.id) || points
      .filter((point) =>
        point.index >= risk.startIndex && point.index <= risk.endIndex
      )
      .map((point) => [point.longitude, point.latitude]))
      .map((coordinate) => [coordinate[1], coordinate[0]]);
    if (coordinates.length > 1) {
      addLayer(
        L.polyline(coordinates, {
          renderer: canvasRenderer,
          color: risk.id === selectedSegmentId ? "#ef4444" : "#f97316",
          weight: risk.id === selectedSegmentId ? 8 : 6,
          opacity: 0.95,
        }).bindPopup(riskDetail(selectedRun, risk)).on(
          "click",
          () => selectSegment(risk.id, true),
        ),
      );
    }
  }

  const showPoints = byId("showPoints").checked;
  const showRejected = byId("showRejected").checked;
  const viewport = map.getBounds();
  let visualPoints = 0;
  for (const point of points) {
    const rejected = !point.accepted;
    const markerMode = rejected ? showRejected : showPoints;
    if (!markerMode) continue;
    if (!rejected && points.length > 2000 && map.getZoom() < 16) continue;
    if (
      !rejected && viewport.isValid() &&
      !viewport.contains([point.latitude, point.longitude])
    ) continue;
    visualPoints += 1;
    const color = rejected
      ? "#a1a1aa"
      : point.riskSegmentId
      ? "#f97316"
      : "#38bdf8";
    addLayer(
      L.circleMarker([point.latitude, point.longitude], {
        renderer: canvasRenderer,
        radius: rejected ? 4 : 3,
        color,
        fillColor: color,
        fillOpacity: 0.85,
        weight: 1,
      }).bindPopup(pointDetail(selectedRun, point)),
    );
  }

  if (byId("showCheckpoints").checked) {
    for (const checkpoint of selectedRun.checkpoints || []) {
      if (checkpoint.latitude == null || checkpoint.longitude == null) continue;
      addLayer(
        L.circleMarker([checkpoint.latitude, checkpoint.longitude], {
          renderer: canvasRenderer,
          radius: 7,
          color: "#22d3ee",
          fillColor: "#0e7490",
          fillOpacity: 0.95,
          weight: 2,
        }).bindPopup(
          `<b>NFC checkpoint</b><br>${
            escapeHtml(checkpoint.checkpointName)
          }<br>Poradie: ${escapeHtml(checkpoint.order ?? "-")}<br>Čas: ${
            escapeHtml(localTime(checkpoint.scannedAt))
          }`,
        ),
      );
    }
  }

  if (points.length) {
    const first = points[0];
    const last = points[points.length - 1];
    addLayer(
      L.circleMarker([first.latitude, first.longitude], {
        renderer: canvasRenderer,
        radius: 7,
        color: "#2563eb",
        fillColor: "#2563eb",
        fillOpacity: 1,
      }).bindPopup("Začiatok trasy"),
    );
    addLayer(
      L.circleMarker([last.latitude, last.longitude], {
        renderer: canvasRenderer,
        radius: 7,
        color: "#111827",
        fillColor: "#111827",
        fillOpacity: 1,
      }).bindPopup("Koniec trasy"),
    );
    playbackMarker = addLayer(
      L.circleMarker([first.latitude, first.longitude], {
        renderer: canvasRenderer,
        radius: 8,
        color: "#ffffff",
        fillColor: "#f97316",
        fillOpacity: 1,
      }),
    );
  }

  byId("rawPointCount").textContent = safeText(selectedRun.rawPointCount);
  byId("analyzedPointCount").textContent = safeText(selectedRun.rawPointCount);
  byId("visiblePointCount").textContent = safeText(visualPoints);
  byId("timeline").max = safeText(Math.max(0, points.length - 1));
  byId("timeline").value = "0";
  byId("player").hidden = points.length === 0;

  const risk = (selectedRun.riskSegments || []).find((row) =>
    row.id === selectedSegmentId
  );
  if (risk) byId("detail").innerHTML = riskDetail(selectedRun, risk);
  else runDetail(selectedRun);
  if (fitAfter) fitMap(risk ? "risk" : "route");
  renderRunCards();
}

function fitMap(mode) {
  if (!selectedRun) return;
  let points = runPoints(selectedRun.patrolRunId);
  if (mode === "risk") {
    const risk = (selectedRun.riskSegments || []).find((row) =>
      row.id === selectedSegmentId
    ) || selectedRun.riskSegments?.[0];
    if (risk) {
      points = points.filter((point) =>
        point.index >= risk.startIndex && point.index <= risk.endIndex
      );
    }
  }
  const bounds = boundsFor(points);
  if (bounds.isValid()) map.fitBounds(bounds.pad(0.18));
}

function selectSegment(segmentId, fitAfter) {
  selectedSegmentId = segmentId || null;
  setHash(selectedRun?.patrolRunId, selectedSegmentId);
  renderSelectedRun(fitAfter);
}

function selectRun(runId, segmentId, fitAfter) {
  const run = reportData.runs.find((row) => row.patrolRunId === runId) ||
    reportData.runs[0];
  if (!run) return;
  selectedRun = run;
  selectedSegmentId = segmentId || null;
  byId("workerSelect").value = run.workerName;
  populateRunSelect(run.patrolRunId);
  byId("runSelect").value = run.patrolRunId;
  setHash(run.patrolRunId, selectedSegmentId);
  renderSelectedRun(fitAfter);
}

function stepPlayback(delta) {
  if (!selectedRun || !playbackMarker) return;
  const points = runPoints(selectedRun.patrolRunId);
  if (!points.length) return;
  playbackIndex = Math.max(
    0,
    Math.min(points.length - 1, playbackIndex + delta),
  );
  const point = points[playbackIndex];
  playbackMarker.setLatLng([point.latitude, point.longitude]);
  byId("timeline").value = safeText(playbackIndex);
  byId("currentPoint").textContent = `${localTime(point.recordedAt)} · ${
    kmh(point.computedSegmentSpeedKmh)
  } · presnosť ${numberText(point.accuracyMeters)} m`;
  if (point.riskSegmentId && point.riskSegmentId !== selectedSegmentId) {
    selectedSegmentId = point.riskSegmentId;
    setHash(selectedRun.patrolRunId, selectedSegmentId);
  }
}

function parseGeoJson(geoJson) {
  for (const feature of geoJson.features || []) {
    const properties = feature.properties || {};
    const runId = safeText(properties.patrol_run_id);
    if (!runId) continue;
    if (
      properties.feature_type === "gps_point" &&
      feature.geometry?.type === "Point"
    ) {
      const coordinates = feature.geometry.coordinates || [];
      const points = pointsByRun.get(runId) || [];
      points.push({
        index: Number(properties.point_index) || 0,
        recordedAt: properties.recorded_at,
        latitude: Number(coordinates[1]),
        longitude: Number(coordinates[0]),
        accuracyMeters: properties.accuracy_meters,
        deviceSpeedKmh: properties.device_speed_kmh,
        computedSegmentSpeedKmh: properties.computed_segment_speed_kmh,
        distanceFromPreviousM: properties.distance_from_previous_m,
        secondsFromPrevious: properties.seconds_from_previous,
        accepted: properties.accepted === true,
        rejectionReason: properties.rejection_reason || "",
        fastSegment: properties.fast_segment === true,
        riskSegmentId: properties.risk_segment_id || null,
      });
      pointsByRun.set(runId, points);
    } else if (
      properties.feature_type === "accepted_route" &&
      feature.geometry?.type === "LineString"
    ) {
      routeByRun.set(runId, feature.geometry.coordinates || []);
    } else if (
      properties.feature_type === "risk_segment" &&
      feature.geometry?.type === "LineString"
    ) {
      const routes = riskRoutesByRun.get(runId) || new Map();
      routes.set(
        safeText(properties.risk_segment_id),
        feature.geometry.coordinates || [],
      );
      riskRoutesByRun.set(runId, routes);
    }
  }
  for (const points of pointsByRun.values()) {
    points.sort((a, b) => a.index - b.index);
  }
}

function bindControls() {
  window.addEventListener("hashchange", () => {
    const hash = parseHash();
    if (hash.run) selectRun(hash.run, hash.segment, true);
  });
  byId("workerSelect").addEventListener("change", () => {
    const runs = populateRunSelect(null);
    if (runs[0]) selectRun(runs[0].patrolRunId, null, true);
    else renderRunCards();
  });
  byId("runSelect").addEventListener(
    "change",
    (event) => selectRun(event.target.value, null, true),
  );
  byId("riskOnly").addEventListener("change", () => {
    const runs = populateRunSelect(selectedRun?.patrolRunId);
    if (
      !runs.some((run) => run.patrolRunId === selectedRun?.patrolRunId) &&
      runs[0]
    ) selectRun(runs[0].patrolRunId, null, true);
    else renderRunCards();
  });
  for (const id of ["showRejected", "showCheckpoints", "showPoints"]) {
    byId(id).addEventListener("change", () => renderSelectedRun(false));
  }
  byId("fitRoute").addEventListener("click", () => fitMap("route"));
  byId("fitRisk").addEventListener("click", () => fitMap("risk"));
  byId("back").addEventListener("click", () => stepPlayback(-1));
  byId("forward").addEventListener("click", () => stepPlayback(1));
  byId("pause").addEventListener("click", () => {
    clearInterval(playbackTimer);
    playbackTimer = null;
  });
  byId("play").addEventListener("click", () => {
    clearInterval(playbackTimer);
    playbackTimer = setInterval(
      () => stepPlayback(1),
      600 / Number(byId("playbackSpeed").value || 1),
    );
  });
  byId("timeline").addEventListener("input", (event) => {
    playbackIndex = Number(event.target.value);
    stepPlayback(0);
  });
  map.on("zoomend moveend", () => {
    if (selectedRun && byId("showPoints").checked) renderSelectedRun(false);
  });
}

async function loadViewer(token) {
  const response = await fetch(API_URL, {
    method: "GET",
    credentials: "omit",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok !== true || !payload.evidence) {
    if (response.status === 403) {
      throw new Error("Prístup k GPS dôkazu vypršal alebo nie je platný.");
    }
    throw new Error("GPS dôkaz sa nepodarilo bezpečne načítať.");
  }
  reportData = payload.evidence;
  const geoResponse = await fetch(reportData.geoJsonDataUrl, {
    credentials: "omit",
    cache: "no-store",
  });
  if (!geoResponse.ok) throw new Error("GPS body sa nepodarilo načítať.");
  parseGeoJson(await geoResponse.json());
}

async function start() {
  try {
    const token = evidenceToken();
    if (!token) {
      throw new Error("Odkaz na GPS dôkaz je neplatný alebo neúplný.");
    }
    map = L.map("map", { renderer: L.canvas({ padding: 0.5 }) });
    canvasRenderer = L.canvas({ padding: 0.5 });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxNativeZoom: 19,
      maxZoom: 20,
      attribution: "OpenStreetMap",
    }).addTo(map);
    map.setView([48.7, 19.7], 7);
    await loadViewer(token);
    byId("reportMeta").textContent =
      `${reportData.siteCode} · ${reportData.reportDate}`;
    byId("csvLink").href = reportData.csvUrl;
    byId("geoJsonLink").href = reportData.geoJsonUrl;
    byId("accessExpiry").textContent =
      `Prístup k reportu je časovo obmedzený do ${
        localTime(reportData.accessExpiresAt)
      }.`;
    populateWorkerSelect();
    const hash = parseHash();
    const preferredRun = hash.run || reportData.defaultSelectedRunId ||
      reportData.runs.find((run) => run.isRisk)?.patrolRunId ||
      reportData.runs[0]?.patrolRunId;
    const preferred = reportData.runs.find((run) =>
      run.patrolRunId === preferredRun
    ) || reportData.runs[0];
    if (!preferred) throw new Error("Report neobsahuje žiadnu GPS trasu.");
    byId("workerSelect").value = preferred.workerName;
    populateRunSelect(preferred.patrolRunId);
    bindControls();
    byId("loadingPanel").hidden = true;
    byId("viewerControls").hidden = false;
    selectRun(
      preferred.patrolRunId,
      hash.segment || reportData.defaultSelectedSegmentId,
      true,
    );
  } catch (error) {
    showError(
      error instanceof Error
        ? error.message
        : "GPS viewer sa nepodarilo spustiť.",
    );
  }
}

start();

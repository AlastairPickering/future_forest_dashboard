import maplibregl from "maplibre-gl";
import "./group_profile_radar.ts";

/* ---------------------------- config & endpoints --------------------------- */
const groupsUrl  = "/lookups/groups.json";
const scalerUrl  = "/lookups/trait_scaler_canonical.csv";
const geojsonUrl = (scen: string) => `/data/geojson/${scen}.geojson`;

/* --------------------------------- UI refs -------------------------------- */
const scenarioSelect   = document.getElementById("scenario")   as HTMLSelectElement;
const layerSelect      = document.getElementById("layer")      as HTMLSelectElement;
const groupFilterWrap  = document.getElementById("groupfilter-wrap") as HTMLElement;
const groupFilter      = document.getElementById("groupfilter")      as HTMLSelectElement;
const traitWrap        = document.getElementById("trait-wrap") as HTMLElement;
const climateWrap      = document.getElementById("climate-wrap") as HTMLElement;
const colourWrap       = document.getElementById("colour-wrap") as HTMLElement;
const deltaWrap        = document.getElementById("delta-wrap") as HTMLElement;
const traitSelect      = document.getElementById("trait")      as HTMLSelectElement;
const climateSelect    = document.getElementById("climate")    as HTMLSelectElement;
const colourMode       = document.getElementById("colourmode") as HTMLSelectElement; // "raw" | "z"
const deltaChk         = document.getElementById("delta")      as HTMLInputElement;

/* --------------------------------- helpers -------------------------------- */
async function loadJSON(u: string) {
  const r = await fetch(u, { cache: "no-store" });
  if (!r.ok) throw new Error(`Failed to load ${u}`);
  return r.json();
}
function nice(n: number) {
  if (!isFinite(n)) return String(n);
  const a = Math.abs(n);
  return a >= 1000 ? n.toFixed(0) : a >= 100 ? n.toFixed(1) : a >= 10 ? n.toFixed(2) : n.toFixed(3);
}

function openGroupProfilePage(groupKey: string, scenario: string) {
  // persist cleaned trait labels + order from your existing <select id="trait">
  const traitSel = document.getElementById("trait") as HTMLSelectElement | null;
  if (traitSel) {
    const labels: Record<string,string> = {};
    const order: string[] = [];
    for (const opt of Array.from(traitSel.options)) {
      if (!opt.value) continue;
      order.push(opt.value);
      labels[opt.value] = opt.textContent || opt.value;
    }
    sessionStorage.setItem("traitLabels", JSON.stringify(labels));
    sessionStorage.setItem("traitOrder", JSON.stringify(order));
  }

  // scenario allow-list (no 245)
  const allowed = new Set(["current","ssp126","ssp370","ssp585"]);
  const scen = allowed.has(scenario) ? scenario : "current";

  const url = `/profile.html?group=${encodeURIComponent(groupKey)}&scenario=${encodeURIComponent(scen)}`;
  window.open(url, "_blank", "noopener");
}


/* ------------------------------ friendly names ---------------------------- */
const climateLabels: Record<string, string> = {
  CHELSA_bio1:  "Mean temperature",
  CHELSA_bio7:  "Temperature range",
  CHELSA_bio9:  "Mean temperature driest quarter",
  CHELSA_bio11: "Temperature coldest quarter",
  CHELSA_bio12: "Precipitation",
  CHELSA_bio15: "Precipitation seasonality",
  CHELSA_bio17: "Precipitation driest quarter",
  CHELSA_bio19: "Precipitation coldest quarter"
};

/* --------------------------- groups & group filter ------------------------- */
const groups = await loadJSON(groupsUrl);
(function initGroupFilter() {
  groupFilter.innerHTML = "";
  const optAll = document.createElement("option");
  optAll.value = "__ALL__";
  optAll.textContent = "All groups";
  groupFilter.appendChild(optAll);
  for (const [key] of Object.entries(groups) as [string, any][]) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = key;
    groupFilter.appendChild(opt);
  }
  groupFilter.value = "__ALL__";
})();

/* ------------------------------ categorical paint ------------------------- */
function groupPaint() {
  const stops: any[] = [];
  for (const [key, cfg] of Object.entries(groups) as [string, any][]) {
    stops.push([key, cfg.color]);
  }
  return {
    "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 1.4, 6, 2.2, 8, 2.8, 10, 3.4],
    "circle-color": ["match", ["get", "FIA_group"], ...stops.flat(), "#999"],
    "circle-opacity": 0.95,
    "circle-stroke-width": 0
  };
}

/* ----------------------------------- map ---------------------------------- */
const map = new maplibregl.Map({
  container: "map",
  style: {
    version: 8,
    sources: {},
    layers: [{ id: "bg", type: "background", paint: { "background-color": "#f8f9fb" } }]
  },
  center: [-100, 43],
  zoom: 4
});

function addCountryBoundaries() {
  const srcId = "countries";
  if (!map.getSource(srcId)) {
    map.addSource(srcId, {
      type: "geojson",
      data: "https://raw.githubusercontent.com/datasets/geo-countries/master/data/countries.geojson"
    });
    map.addLayer({
      id: "countries-line",
      type: "line",
      source: srcId,
      paint: { "line-color": "#a0a4ab", "line-width": 0.6 }
    });
  }
}

/* ---------------------------------- state --------------------------------- */
let currentScenario = scenarioSelect.value; // "current" should be the default in the HTML
let currentLayer: "group" | "trait" | "climate" = layerSelect.value as any;

/* --------------------------------- caches --------------------------------- */
const scenarioCache = new Map<string, { gj: any; keys: string[] }>();
const extentCache   = new Map<string, { min: number; max: number; mean: number; sd: number; p2: number; p98: number }>();
const numericViewCache = new Map<string, any>(); // per-scenario field → __val
const deltaViewCache   = new Map<string, any>(); // per-scenario descriptor → __val delta
const deltaStatsCache  = new Map<string, { min: number; max: number; mean: number; sd: number; p2: number; p98: number }>();

/* ------------------------------ canonical scaler -------------------------- */
type Scaler = Record<string, { mu: number; sigma: number }>;
let traitScaler: Scaler | null = null;

async function loadScalerCSV(url: string): Promise<Scaler> {
  const r = await fetch(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`Failed to load ${url}`);
  const text = await r.text();
  const lines = text.trim().split(/\r?\n/);
  const hdr = lines.shift()!;
  const cols = hdr.split(",").map(s => s.trim());
  const iTrait = cols.indexOf("trait");
  const iMu    = cols.indexOf("mu");
  const iSig   = cols.indexOf("sigma");
  const out: Scaler = {};
  for (const ln of lines) {
    if (!ln) continue;
    const parts = ln.split(",");
    const trait = parts[iTrait]?.trim();
    const mu    = Number(parts[iMu]);
    const sigma = Number(parts[iSig]);
    if (trait && Number.isFinite(mu) && Number.isFinite(sigma)) out[trait] = { mu, sigma };
  }
  return out;
}

/* ------------------------------ scenario access --------------------------- */
async function getScenarioData(scen: string) {
  const c = scenarioCache.get(scen);
  if (c) return c;
  const gj   = await loadJSON(geojsonUrl(scen));
  const keys = gj.features?.length ? Object.keys(gj.features[0].properties || {}) : [];
  const out = { gj, keys };
  scenarioCache.set(scen, out);
  return out;
}
;(window as any).getScenarioData = getScenarioData;

/* --------------------------- per-scenario field key ------------------------ */
async function resolveFieldKey(scen: string, descriptor: string): Promise<string | null> {
  const { keys } = await getScenarioData(scen);
  if (keys.includes(descriptor)) return descriptor;

  const prefix = descriptor + "_";
  const cands = keys.filter(k => k.startsWith(prefix));
  if (!cands.length) return null;

  const has1981 = (k: string) => /1981-2010/i.test(k);
  const hasSSP  = (k: string) => /SSP ?(126|245|370|585)/i.test(k);
  const hasYear = (k: string) => /\b20\d{2}\b/.test(k);
  const hasScen = (k: string) => new RegExp(scen, "i").test(k);

  if (scen === "current") {
    const pref = cands.filter(has1981);
    return (pref[0] ?? cands.sort((a,b)=>a.length-b.length)[0]);
  }
  let fut = cands.filter(k => !has1981(k));
  const withScen = fut.filter(hasScen);
  if (withScen.length) return withScen.sort((a,b)=>a.length-b.length)[0];
  const futureish = fut.filter(k => hasSSP(k) || hasYear(k));
  if (futureish.length) return futureish.sort((a,b)=>a.length-b.length)[0];
  return fut.sort((a,b)=>a.length-b.length)[0] ?? null;
}

/* ----------------------------- view constructors -------------------------- */
async function getNumericView(scen: string, fieldKey: string) {
  const key = `${scen}::${fieldKey}::__val`;
  const cached = numericViewCache.get(key);
  if (cached) return cached;

  const { gj } = await getScenarioData(scen);
  const out = { type: "FeatureCollection", features: new Array(gj.features.length) as any[] };
  for (let i = 0; i < gj.features.length; i++) {
    const f = gj.features[i];
    const props = { ...(f.properties || {}) } as Record<string, any>;
    const raw = props[fieldKey];
    const num = typeof raw === "number" ? raw : Number(raw);
    (props as any).__val = Number.isFinite(num) ? num : null;
    out.features[i] = { type: "Feature", geometry: f.geometry, properties: props };
  }
  numericViewCache.set(key, out);
  return out;
}

/* ---- future trait in raw units from stored z plus canonical scaler (μ, σ) - */
async function getRawFutureView(scen: string, trait: string) {
  const key = `${scen}::${trait}::__raw_future`;
  const cached = numericViewCache.get(key);
  if (cached) return cached;
  if (!traitScaler || !traitScaler[trait]) return null;

  const { mu, sigma } = traitScaler[trait];
  const zKey = `${trait}_z_future`;
  const { gj } = await getScenarioData(scen);

  const out = { type: "FeatureCollection", features: new Array(gj.features.length) as any[] };
  for (let i = 0; i < gj.features.length; i++) {
    const f = gj.features[i];
    const p = { ...(f.properties || {}) } as Record<string, any>;
    const z = Number(p[zKey]);
    (p as any).__val = Number.isFinite(z) ? (z * sigma + mu) : null;
    out.features[i] = { type: "Feature", geometry: f.geometry, properties: p };
  }
  numericViewCache.set(key, out);
  return out;
}

/* ------------------------------ raw deltas (Δ) ----------------------------- */
async function getDeltaView(scen: string, descriptor: string) {
  const key = `${scen}::${descriptor}::__delta`;
  const cached = deltaViewCache.get(key);
  if (cached) return cached;

  const baseKey   = await resolveFieldKey("current", descriptor);
  const targetKey = await resolveFieldKey(scen, descriptor);
  if (!baseKey || !targetKey) return null;

  const { gj: base } = await getScenarioData("current");
  const baseMap = new Map<string, number>();
  for (const f of base.features) {
    const pid = String(f.properties?.pid);
    const raw = f.properties?.[baseKey];
    const num = typeof raw === "number" ? raw : Number(raw);
    if (pid && Number.isFinite(num)) baseMap.set(pid, num);
  }

  const { gj: targ } = await getScenarioData(scen);
  const out = { type: "FeatureCollection", features: new Array(targ.features.length) as any[] };
  for (let i = 0; i < targ.features.length; i++) {
    const f = targ.features[i];
    const p = { ...(f.properties || {}) } as Record<string, any>;
    const pid = String(p.pid);
    const raw = p[targetKey];
    const num = typeof raw === "number" ? raw : Number(raw);
    const baseVal = baseMap.get(pid);
    (p as any).__val = (Number.isFinite(num) && Number.isFinite(baseVal!)) ? (num - baseVal!) : null;
    out.features[i] = { type: "Feature", geometry: f.geometry, properties: p };
  }
  deltaViewCache.set(key, out);
  return out;
}

/* --------- trait Δ in raw units using canonical scaler for the future ------- */
async function getRawTraitDeltaView(scen: string, trait: string) {
  const key = `${scen}::${trait}::__raw_trait_delta`;
  const cached = deltaViewCache.get(key);
  if (cached) return cached;
  if (!traitScaler || !traitScaler[trait]) return null;

  const { mu, sigma } = traitScaler[trait];
  const zKey = `${trait}_z_future`;

  const { gj: base } = await getScenarioData("current");
  const baseMap = new Map<string, number>();
  for (const f of base.features) {
    const pid = String(f.properties?.pid);
    const raw = Number(f.properties?.[trait]);
    if (pid && Number.isFinite(raw)) baseMap.set(pid, raw);
  }

  const { gj: targ } = await getScenarioData(scen);
  const out = { type: "FeatureCollection", features: new Array(targ.features.length) as any[] };
  for (let i = 0; i < targ.features.length; i++) {
    const f = targ.features[i];
    const p = { ...(f.properties || {}) } as Record<string, any>;
    const pid = String(p.pid);
    const cur = baseMap.get(pid);
    const z   = Number(p[zKey]);
    const fut = Number.isFinite(z) ? (z * sigma + mu) : null;
    (p as any).__val = (Number.isFinite(fut as number) && Number.isFinite(cur as number)) ? ((fut as number) - (cur as number)) : null;
    out.features[i] = { type: "Feature", geometry: f.geometry, properties: p };
  }
  deltaViewCache.set(key, out);
  return out;
}

/* -------------------------- trait absolute as z --------------------------- */
async function getTraitZView(scen: string, trait: string) {
  if (!traitScaler || !traitScaler[trait]) return null;
  const { mu, sigma } = traitScaler[trait];
  const zKey = `${trait}_z_future`;
  const { gj } = await getScenarioData(scen);

  const out = { type: "FeatureCollection", features: new Array(gj.features.length) as any[] };
  for (let i = 0; i < gj.features.length; i++) {
    const f = gj.features[i];
    const p: any = { ...(f.properties || {}) };
    if (scen === "current") {
      const raw = Number(p[trait]);
      p.__val = Number.isFinite(raw) ? (raw - mu) / (sigma || 1e-9) : null;
    } else {
      const zStored = Number(p[zKey]);
      if (Number.isFinite(zStored)) p.__val = zStored;
      else if (Number.isFinite(p[trait])) p.__val = (Number(p[trait]) - mu) / (sigma || 1e-9);
      else p.__val = null;
    }
    out.features[i] = { type: "Feature", geometry: f.geometry, properties: p };
  }
  return out;
}

/* --------------------------- trait Δ in z units --------------------------- */
async function getTraitDeltaZView(scen: string, trait: string) {
  if (!traitScaler || !traitScaler[trait]) return null;
  const { mu, sigma } = traitScaler[trait];
  const { gj: base } = await getScenarioData("current");
  const curMap = new Map<string, number>();
  for (const f of base.features) {
    const pid = String(f.properties?.pid);
    const raw = Number(f.properties?.[trait]);
    if (pid && Number.isFinite(raw)) curMap.set(pid, raw);
  }
  const zKey = `${trait}_z_future`;
  const { gj: targ } = await getScenarioData(scen);
  const out = { type: "FeatureCollection", features: new Array(targ.features.length) as any[] };
  for (let i = 0; i < targ.features.length; i++) {
    const f = targ.features[i];
    const p: any = { ...(f.properties || {}) };
    const pid = String(p.pid);
    const curRaw = curMap.get(pid);
    const futZ   = Number(p[zKey]);
    const futRaw = Number.isFinite(futZ) ? (futZ * sigma + mu)
                 : Number.isFinite(p[trait]) ? Number(p[trait])
                 : null;
    p.__val = (Number.isFinite(futRaw as number) && Number.isFinite(curRaw as number))
      ? ((futRaw as number) - (curRaw as number)) / (sigma || 1e-9)
      : null;
    out.features[i] = { type: "Feature", geometry: f.geometry, properties: p };
  }
  return out;
}

/* --------------------------------- stats ---------------------------------- */
async function statsForField(scen: string, fieldKey: string) {
  const key = `${scen}::${fieldKey}`;
  const cached = extentCache.get(key);
  if (cached) return cached;

  const { gj } = await getScenarioData(scen);
  const vals: number[] = [];
  let min = +Infinity, max = -Infinity, sum = 0, sum2 = 0;
  for (const f of gj.features) {
    const raw = f.properties?.[fieldKey];
    const v = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(v)) continue;
    vals.push(v);
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v; sum2 += v * v;
  }
  if (!vals.length) {
    const out = { min: 0, max: 1, mean: 0, sd: 1, p2: 0, p98: 1 };
    extentCache.set(key, out);
    return out;
  }
  vals.sort((a, b) => a - b);
  const q   = (p: number) => vals[Math.min(vals.length - 1, Math.max(0, Math.floor(p * (vals.length - 1))))];
  const p2  = q(0.02), p98 = q(0.98);
  const n   = vals.length;
  const mean = sum / n;
  const var_ = Math.max(0, (sum2 / n) - mean * mean);
  const sd   = Math.sqrt(var_);
  const out  = { min, max, mean, sd, p2, p98 };
  extentCache.set(key, out);
  return out;
}

async function statsForDelta(scen: string, descriptor: string) {
  const key = `${scen}::${descriptor}::__dstats`;
  const cached = deltaStatsCache.get(key);
  if (cached) return cached;

  let view: any;
  if (currentLayer === "trait" && colourMode.value === "raw") {
    view = await getRawTraitDeltaView(scen, descriptor);
  } else {
    view = await getDeltaView(scen, descriptor);
  }
  if (!view) {
    const out = { min: -1, max: 1, mean: 0, sd: 1, p2: -0.5, p98: 0.5 };
    deltaStatsCache.set(key, out);
    return out;
  }

  const vals: number[] = [];
  let min = +Infinity, max = -Infinity, sum = 0, sum2 = 0;
  for (const f of view.features) {
    const v = Number(f.properties?.__val);
    if (!Number.isFinite(v)) continue;
    vals.push(v);
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v; sum2 += v * v;
  }
  if (!vals.length) {
    const out = { min: -1, max: 1, mean: 0, sd: 1, p2: -0.5, p98: 0.5 };
    deltaStatsCache.set(key, out);
    return out;
  }
  vals.sort((a,b)=>a-b);
  const q = (p:number)=> vals[Math.min(vals.length-1, Math.max(0, Math.floor(p*(vals.length-1))))];
  const p2 = q(0.02), p98 = q(0.98);
  const n = vals.length;
  const mean = sum / n;
  const var_ = Math.max(0, (sum2 / n) - mean*mean);
  const sd   = Math.sqrt(var_);
  const out  = { min, max, mean, sd, p2, p98 };
  deltaStatsCache.set(key, out);
  return out;
}

/* --------------------------------- paint ---------------------------------- */
const COL_NEG  = "#2b8cbe";
const COL_ZERO = "#ffffff";
const COL_POS  = "#f7e225";

function sequentialPaint(fieldKey: string, lo: number, hi: number) {
  const v: any = ["coalesce", ["to-number", ["get", fieldKey]], lo];
  const clamped: any = ["case", ["<", v, lo], lo, [">", v, hi], hi, v];
  const MIN_COL = "#e6e6e6";
  return {
    "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 1.4, 6, 2.2, 8, 2.8, 10, 3.4],
    "circle-color": ["interpolate", ["linear"], clamped, lo, MIN_COL, hi, COL_POS],
    "circle-opacity": 0.95,
    "circle-stroke-width": 0
  };
}
function divergingPaint(fieldKey: string, lo: number, hi: number) {
  const v: any = ["coalesce", ["to-number", ["get", fieldKey]], 0];
  const clamped: any = ["case", ["<", v, lo], lo, [">", v, hi], hi, v];
  return {
    "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 1.4, 6, 2.2, 8, 2.8, 10, 3.4],
    "circle-color": ["interpolate", ["linear"], clamped, lo, COL_NEG, 0, COL_ZERO, hi, COL_POS],
    "circle-opacity": 0.95,
    "circle-stroke-width": 0
  };
}
function zscorePaint(fieldKey: string, mean: number, sd: number, loZ: number, hiZ: number) {
  const z = ["coalesce", ["/", ["-", ["to-number", ["get", fieldKey]], mean], sd || 1e-9], 0];
  return {
    "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 1.4, 6, 2.2, 8, 2.8, 10, 3.4],
    "circle-color": ["interpolate", ["linear"], z, loZ, COL_NEG, 0, COL_ZERO, hiZ, COL_POS],
    "circle-opacity": 0.95,
    "circle-stroke-width": 0
  };
}

/* -------------------------------- legends --------------------------------- */
function showDiscreteLegend() {
  const entries = Object.entries(groups) as [string, any][];
  const html = entries.map(([key, v]) =>
    `<div class="leg-item" data-group="${key}">
       <span class="swatch" style="background:${v.color}"></span>${v.label ?? key}
     </div>`
  ).join("");
  (document.getElementById("legend") as HTMLElement).innerHTML = `<h3>Forest group</h3>${html}`;
  (document.getElementById("cont-leg") as HTMLElement).style.display = "none";

  const container = document.getElementById("legend")!;
  container.querySelectorAll<HTMLElement>(".leg-item").forEach(el => {
    el.style.cursor = "pointer";
    el.addEventListener("click", () => {
      const g = el.dataset.group!;
      openGroupProfilePage(g, currentScenario);
    });
  });
}

function showSequentialLegend(min: number, max: number, label: string) {
  (document.getElementById("legend") as HTMLElement).innerHTML = `<h3>${label}</h3>`;
  const block = document.getElementById("cont-leg") as HTMLElement;
  block.style.display = "block";
  (document.querySelector(".gradient") as HTMLElement).style.background =
    `linear-gradient(to right, #e6e6e6, ${COL_POS})`;
  (document.getElementById("minv") as HTMLElement).textContent = nice(min);
  (document.getElementById("midv") as HTMLElement).textContent = "";
  (document.getElementById("maxv") as HTMLElement).textContent = nice(max);
}
function showDivergingLegend(min: number, max: number, label: string) {
  (document.getElementById("legend") as HTMLElement).innerHTML = `<h3>${label}</h3>`;
  const block = document.getElementById("cont-leg") as HTMLElement;
  block.style.display = "block";
  (document.querySelector(".gradient") as HTMLElement).style.background =
    `linear-gradient(to right, ${COL_NEG}, ${COL_ZERO}, ${COL_POS})`;
  (document.getElementById("minv") as HTMLElement).textContent = nice(min);
  (document.getElementById("midv") as HTMLElement).textContent = "0";
  (document.getElementById("maxv") as HTMLElement).textContent = nice(max);
}

/* ------------------------- UI visibility / identifiers -------------------- */
function toggleSelectors() {
  groupFilterWrap.style.display = currentLayer === "group" ? "inline-block" : "none";
  const isQuant = currentLayer === "trait" || currentLayer === "climate";
  traitWrap.style.display   = currentLayer === "trait"   ? "inline-block" : "none";
  climateWrap.style.display = currentLayer === "climate" ? "inline-block" : "none";
  colourWrap.style.display  = isQuant ? "inline-block" : "none";
  deltaWrap.style.display   = isQuant ? "inline-block" : "none";
}
function sourceId() { return `plots-${currentScenario}`; }
function calcKey() {
  const kind = currentLayer;
  const mode = (currentLayer === "group")
    ? "cat"
    : (deltaChk.checked ? `delta-${colourMode.value}` : colourMode.value);
  const desc = currentLayer === "trait" ? traitSelect.value
    : currentLayer === "climate" ? climateSelect.value
    : "group";
  return `${kind}:${mode}:${desc}`;
}
function layerId() { return `plots-layer-${calcKey()}`; }
function removeExistingPlotLayers() {
  const ids = map.getStyle().layers?.map(l => l.id) || [];
  for (const id of ids) {
    if (id.startsWith("plots-layer-") && map.getLayer(id)) map.removeLayer(id);
  }
}
function ensurePlotsSource() {
  const sid = sourceId();
  if (!map.getSource(sid)) {
    map.addSource(sid, { type: "geojson", data: geojsonUrl(currentScenario) });
  } else {
    (map.getSource(sid) as any).setData(geojsonUrl(currentScenario));
  }
}
function friendlyLabel(descriptor: string) {
  return currentLayer === "climate" ? (climateLabels[descriptor] || descriptor) : descriptor;
}
function updateDeltaAvailability() {
  const quantLayer = currentLayer === "trait" || currentLayer === "climate";
  const canDelta = quantLayer && currentScenario !== "current";
  deltaChk.disabled = !canDelta;
  if (!canDelta && deltaChk.checked) deltaChk.checked = false;
}
function clearScaleCaches() {
  extentCache.clear();
  deltaStatsCache.clear();
}

/* -------------------------------- tooltips -------------------------------- */
function getLatLonFromFeature(f: any): { lat: number | null; lon: number | null } {
  const p = f.properties || {};
  let lat = Number(p.lat), lon = Number(p.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    if (f.geometry?.type === "Point" && Array.isArray(f.geometry.coordinates)) {
      const [gx, gy] = f.geometry.coordinates;
      lon = Number(gx); lat = Number(gy);
      if (!Number.isFinite(lat)) lat = null as any;
      if (!Number.isFinite(lon)) lon = null as any;
    } else {
      lat = null as any; lon = null as any;
    }
  }
  return { lat, lon };
}
function currentDescriptor(): string {
  return currentLayer === "trait" ? traitSelect.value :
         currentLayer === "climate" ? climateSelect.value : "FIA_group";
}
function currentModeLabel(): string {
  if (currentLayer === "group") return "group";
  const base = deltaChk.checked ? "Δ" : (colourMode.value === "z" ? "z" : "raw");
  return base;
}
function formatTooltip(f: any): string {
  const p: any = f.properties || {};
  const { lat, lon } = getLatLonFromFeature(f);
  const latlon = (Number.isFinite(lat as any) && Number.isFinite(lon as any))
    ? `${(lat as number).toFixed(4)}, ${(lon as number).toFixed(4)}`
    : "–";
  const base =
    `<div><b>pid</b> ${p.pid ?? "–"}</div>` +
    `<div><b>FIA_group</b> ${p.FIA_group ?? "–"}</div>` +
    `<div><b>lat, lon</b> ${latlon}</div>`;
  if (currentLayer === "group") return base;
  const label = friendlyLabel(currentDescriptor());
  const val   = Number(p.__val);
  const valStr = Number.isFinite(val) ? nice(val) : "–";
  const mode = currentModeLabel();
  return base + `<div><b>${label} (${mode})</b> ${valStr}</div>`;
}
let lastTooltipLayerId: string | null = null;
const hoverPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false });
function onMove(e: any) {
  const f = e.features && e.features[0]; if (!f) return;
  hoverPopup.setLngLat(e.lngLat).setHTML(formatTooltip(f)).addTo(map);
}
function onLeave() { hoverPopup.remove(); }
function onClick(e: any) {
  const f = e.features && e.features[0]; if (!f) return;
  new maplibregl.Popup({ closeButton: true }).setLngLat(e.lngLat).setHTML(formatTooltip(f)).addTo(map);

  const g = String(f.properties?.FIA_group || "");
  if (g) openGroupProfilePage(g, currentScenario);
}
function bindTooltipForLayer(lid: string) {
  if (lastTooltipLayerId && lastTooltipLayerId !== lid) {
    try { map.off("mousemove", lastTooltipLayerId, onMove as any); } catch {}
    try { map.off("mouseleave", lastTooltipLayerId, onLeave as any); } catch {}
    try { map.off("click",     lastTooltipLayerId, onClick as any); } catch {}
  }
  map.on("mousemove", lid, onMove as any);
  map.on("mouseleave", lid, onLeave as any);
  map.on("click", lid, onClick as any);
  lastTooltipLayerId = lid;
}

/* -------------------------------- renderer -------------------------------- */
async function renderLayer() {
  ensurePlotsSource();
  removeExistingPlotLayers();
  const lid = layerId();

  if (currentLayer === "group") {
    (map.getSource(sourceId()) as any).setData(geojsonUrl(currentScenario));
    const layerSpec: any = { id: lid, type: "circle", source: sourceId(), paint: groupPaint() };
    const sel = groupFilter.value;
    if (sel && sel !== "__ALL__") layerSpec.filter = ["==", ["get", "FIA_group"], sel];
    map.addLayer(layerSpec);
    showDiscreteLegend();
    bindTooltipForLayer(lid);
    return;
  }

  const descriptor = currentLayer === "trait" ? traitSelect.value : climateSelect.value;

  /* ----------------------------- delta branches ---------------------------- */
  if (deltaChk.checked && currentScenario !== "current") {
    if (currentLayer === "trait" && colourMode.value === "raw") {
      const view = await getRawTraitDeltaView(currentScenario, descriptor);
      if (!view) {
        (document.getElementById("legend") as HTMLElement).innerHTML =
          `<h3>${descriptor}</h3><div class="mono">Delta unavailable.</div>`;
        (document.getElementById("cont-leg") as HTMLElement).style.display = "none";
        return;
      }
      const sid = sourceId();
      (map.getSource(sid) as any).setData(view);
      const s = await statsForDelta(currentScenario, descriptor);
      map.addLayer({ id: lid, type: "circle", source: sid, paint: divergingPaint("__val", s.p2, s.p98) });
      showDivergingLegend(s.p2, s.p98, `${friendlyLabel(descriptor)} (Δ raw)`);
      bindTooltipForLayer(lid);
      return;
    }

    if (currentLayer === "trait" && colourMode.value === "z") {
      const view = await getTraitDeltaZView(currentScenario, descriptor);
      if (!view) {
        (document.getElementById("legend") as HTMLElement).innerHTML =
          `<h3>${descriptor}</h3><div class="mono">Δz unavailable.</div>`;
        (document.getElementById("cont-leg") as HTMLElement).style.display = "none";
        return;
      }
      const sid = sourceId();
      (map.getSource(sid) as any).setData(view);

      const vals: number[] = [];
      for (const f of view.features) {
        const v = Number(f.properties?.__val);
        if (Number.isFinite(v)) vals.push(v);
      }
      if (!vals.length) return;
      vals.sort((a,b)=>a-b);
      const q = (p:number)=> vals[Math.min(vals.length-1, Math.max(0, Math.floor(p*(vals.length-1))))];
      const p2 = q(0.02), p98 = q(0.98);

      if (p2 < 0 && p98 > 0) {
        map.addLayer({ id: lid, type: "circle", source: sid, paint: divergingPaint("__val", p2, p98) });
        showDivergingLegend(p2, p98, `${friendlyLabel(descriptor)} (Δz, canonical)`);
      } else {
        map.addLayer({ id: lid, type: "circle", source: sid, paint: sequentialPaint("__val", p2, p98) });
        showSequentialLegend(p2, p98, `${friendlyLabel(descriptor)} (Δz, canonical)`);
      }
      bindTooltipForLayer(lid);
      return;
    }

    // climate (and any other raw) delta
    const view = await getDeltaView(currentScenario, descriptor);
    if (!view) {
      (document.getElementById("legend") as HTMLElement).innerHTML =
        `<h3>${descriptor}</h3><div class="mono">Delta field not found.</div>`;
      (document.getElementById("cont-leg") as HTMLElement).style.display = "none";
      return;
    }

    const sid = sourceId();
    (map.getSource(sid) as any).setData(view);
    const sΔ = await statsForDelta(currentScenario, descriptor);

    // choose ramp that matches the data; avoid invalid stops
    const eps = 1e-9;
    let lo = sΔ.p2, hi = sΔ.p98;
    if (lo === hi) { const pad = Math.max(eps, Math.abs(lo) * 0.01); lo -= pad; hi += pad; }

    if (currentLayer === "climate" && colourMode.value === "z") {
      const loZ = (lo - sΔ.mean) / (sΔ.sd || eps);
      const hiZ = (hi - sΔ.mean) / (sΔ.sd || eps);
      if (lo < 0 && hi > 0) {
        map.addLayer({ id: lid, type: "circle", source: sid,
          paint: zscorePaint("__val", sΔ.mean, sΔ.sd || eps, loZ, hiZ) });
        showDivergingLegend(loZ, hiZ, `${friendlyLabel(descriptor)} (Δ, z)`);
      } else {
        map.addLayer({ id: lid, type: "circle", source: sid,
          paint: sequentialPaint("__val", lo, hi) });
        showSequentialLegend(lo, hi, `${friendlyLabel(descriptor)} (Δ, z)`);
      }
    } else {
      if (lo < 0 && hi > 0) {
        map.addLayer({ id: lid, type: "circle", source: sid,
          paint: divergingPaint("__val", lo, hi) });
        showDivergingLegend(lo, hi, `${friendlyLabel(descriptor)} (Δ)`);
      } else {
        map.addLayer({ id: lid, type: "circle", source: sid,
          paint: sequentialPaint("__val", lo, hi) });
        showSequentialLegend(lo, hi, `${friendlyLabel(descriptor)} (Δ)`);
      }
    }

    bindTooltipForLayer(lid);
    return;             
  }                     


  if (deltaChk.checked && currentScenario === "current") {
    (document.getElementById("legend") as HTMLElement).innerHTML =
      `<h3>${friendlyLabel(descriptor)}</h3><div class="mono">Δ vs current not applicable for 'current'. Showing absolute.</div>`;
  }

  /* ---------------------------- absolute branches -------------------------- */
  if (currentLayer === "trait" && colourMode.value === "raw") {
    if (currentScenario === "current") {
      const fieldKey = await resolveFieldKey("current", descriptor);
      if (!fieldKey) {
        (document.getElementById("legend") as HTMLElement).innerHTML =
          `<h3>${descriptor}</h3><div class="mono">Field not found.</div>`;
        (document.getElementById("cont-leg") as HTMLElement).style.display = "none";
        return;
      }
      const sid = sourceId();
      const view = await getNumericView("current", fieldKey);
      (map.getSource(sid) as any).setData(view);
      const s = await statsForField("current", fieldKey);
      map.addLayer({ id: lid, type: "circle", source: sid, paint: sequentialPaint("__val", s.p2, s.p98) });
      showSequentialLegend(s.p2, s.p98, `${friendlyLabel(descriptor)} (raw)`);
      bindTooltipForLayer(lid);
      return;
    } else {
      const view = await getRawFutureView(currentScenario, descriptor);
      if (!view) {
        (document.getElementById("legend") as HTMLElement).innerHTML =
          `<h3>${descriptor}</h3><div class="mono">Future z not found or scaler missing.</div>`;
        (document.getElementById("cont-leg") as HTMLElement).style.display = "none";
        return;
      }
      const sid = sourceId();
      (map.getSource(sid) as any).setData(view);
      const vals: number[] = [];
      for (const f of view.features) {
        const v = Number(f.properties?.__val);
        if (Number.isFinite(v)) vals.push(v);
      }
      let min = vals.length ? Math.min(...vals) : 0;
      let max = vals.length ? Math.max(...vals) : 1;
      if (min === max) { const eps = Math.max(1e-9, Math.abs(min) * 0.01); min -= eps; max += eps; }
      map.addLayer({ id: lid, type: "circle", source: sid, paint: sequentialPaint("__val", min, max) });
      showSequentialLegend(min, max, `${friendlyLabel(descriptor)} (raw future)`);
      bindTooltipForLayer(lid);
      return;
    }
  }

  if (currentLayer === "trait" && colourMode.value === "z") {
    const view = await getTraitZView(currentScenario, descriptor);
    if (!view) {
      (document.getElementById("legend") as HTMLElement).innerHTML =
        `<h3>${descriptor}</h3><div class="mono">Canonical scaler or field missing.</div>`;
      (document.getElementById("cont-leg") as HTMLElement).style.display = "none";
      return;
    }
    const sid = sourceId();
    (map.getSource(sid) as any).setData(view);
    const vals: number[] = [];
    for (const f of view.features) {
      const v = Number(f.properties?.__val);
      if (Number.isFinite(v)) vals.push(v);
    }
    if (!vals.length) return;
    vals.sort((a,b)=>a-b);
    const q = (p:number)=> vals[Math.min(vals.length-1, Math.max(0, Math.floor(p*(vals.length-1))))];
    const p2 = q(0.02), p98 = q(0.98);
    if (p2 < 0 && p98 > 0) {
      map.addLayer({ id: lid, type: "circle", source: sid, paint: divergingPaint("__val", p2, p98) });
      showDivergingLegend(p2, p98, `${friendlyLabel(descriptor)} (z, canonical)`);
    } else {
      map.addLayer({ id: lid, type: "circle", source: sid, paint: sequentialPaint("__val", p2, p98) });
      showSequentialLegend(p2, p98, `${friendlyLabel(descriptor)} (z, canonical)`);
    }
    bindTooltipForLayer(lid);
    return;
  }

  // Absolute climate (or other raw) values
  const fieldKey = await resolveFieldKey(currentScenario, descriptor);
  if (!fieldKey) {
    (document.getElementById("legend") as HTMLElement).innerHTML =
      `<h3>${descriptor}</h3><div class="mono">Field not found in data.</div>`;
    (document.getElementById("cont-leg") as HTMLElement).style.display = "none";
    return;
  }
  const sid = sourceId();
  const view = await getNumericView(currentScenario, fieldKey);
  (map.getSource(sid) as any).setData(view);
  const s = await statsForField(currentScenario, fieldKey);

  if (currentLayer === "climate" && colourMode.value === "z") {
    const loZ = (s.min - s.mean) / (s.sd || 1e-9);
    const hiZ = (s.max - s.mean) / (s.sd || 1e-9);
    map.addLayer({ id: lid, type: "circle", source: sid, paint: zscorePaint("__val", s.mean, s.sd || 1e-9, loZ, hiZ) });
    showDivergingLegend(loZ, hiZ, `${friendlyLabel(descriptor)} (z)`);
  } else if (colourMode.value === "z") {
    const loZ = (s.min - s.mean) / (s.sd || 1e-9);
    const hiZ = (s.max - s.mean) / (s.sd || 1e-9);
    map.addLayer({ id: lid, type: "circle", source: sid, paint: zscorePaint("__val", s.mean, s.sd || 1e-9, loZ, hiZ) });
    showDivergingLegend(loZ, hiZ, `${friendlyLabel(descriptor)} (z)`);
  } else {
    map.addLayer({ id: lid, type: "circle", source: sid, paint: sequentialPaint("__val", s.p2, s.p98) });
    showSequentialLegend(s.p2, s.p98, `${friendlyLabel(descriptor)} (P2–P98)`);
  }
  bindTooltipForLayer(lid);
}

/* --------------------------------- boot ----------------------------------- */
map.on("load", async () => {
  traitScaler = await loadScalerCSV(scalerUrl).catch(() => null);
  addCountryBoundaries();
  toggleSelectors();
  updateDeltaAvailability();
  await renderLayer();
});

;(window as any).traitScaler = traitScaler;

/* ------------------------------- listeners -------------------------------- */
scenarioSelect.addEventListener("change", async (e) => {
  currentScenario = (e.target as HTMLSelectElement).value;
  extentCache.clear(); numericViewCache.clear(); deltaViewCache.clear(); deltaStatsCache.clear();
  updateDeltaAvailability();
  await renderLayer();
});
layerSelect.addEventListener("change", async (e) => {
  currentLayer = (e.target as HTMLSelectElement).value as any;
  toggleSelectors();
  updateDeltaAvailability();
  clearScaleCaches();
  await renderLayer();
});
groupFilter.addEventListener("change", async () => {
  if (currentLayer === "group") await renderLayer();
});
traitSelect?.addEventListener("change", async () => {
  if (currentLayer === "trait") { clearScaleCaches(); await renderLayer(); }
});
climateSelect?.addEventListener("change", async () => {
  if (currentLayer === "climate") { clearScaleCaches(); await renderLayer(); }
});
colourMode?.addEventListener("change", async () => {
  if (currentLayer !== "group") { clearScaleCaches(); await renderLayer(); }
});
deltaChk?.addEventListener("change", async () => {
  if (currentLayer !== "group") { clearScaleCaches(); await renderLayer(); }
});

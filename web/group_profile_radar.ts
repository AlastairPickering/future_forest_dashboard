/* Group Profile Radar (self-contained, single file)
   Renders one large radar with all traits from canonical scaler (z-units).
   Reads: window.traitScaler, window.getScenarioData, #scenario, #groupfilter.
   Does not modify existing variables.
*/
(function () {
  'use strict';

  type CohortMode = "follows" | "fixed";
  type Q = { p25: number; p50: number; p75: number };
  type Summary = { n: number } & Q;
  type PolyStats = { current: Summary; optimal: Summary };

  const SEL_SCEN   = "#scenario";
  const SEL_GROUP  = "#groupfilter";
  const DEFAULT_SIZE = 720;
  const COHORT_MODE: CohortMode = "follows";

  const pidIndexByScenario = new Map<string, Map<string, any>>();
  const pidSetByScenarioGroup = new Map<string, Set<string>>();

  function $(sel: string) { return document.querySelector(sel) as HTMLElement | null; }
  function clamp(x:number, lo:number, hi:number) { return Math.max(lo, Math.min(hi, x)); }
  function toZ(raw:number, mu:number, sigma:number) { return (raw - mu) / (sigma || 1e-9); }
  function quantiles(arr: number[]): Q {
    const v = arr.filter(Number.isFinite).slice().sort((a,b)=>a-b);
    const n = v.length; if (!n) return { p25: NaN, p50: NaN, p75: NaN };
    const at = (p:number)=> v[Math.min(n-1, Math.max(0, Math.round(p*(n-1))))];
    return { p25: at(0.25), p50: at(0.50), p75: at(0.75) };
  }
  function escapeHtml(s:string) {
    return String(s).replace(/[&<>\"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c] as string));
  }
  function polar(cx:number, cy:number, r:number, angRad:number) {
    return { x: cx + r * Math.cos(angRad), y: cy + r * Math.sin(angRad) };
  }
  function ringPath(level:number, spokes:number, cx:number, cy:number, rMax:number): string {
    const r = ((level + 3) / 6) * rMax;
    let d = ""; const step = (Math.PI * 2) / spokes;
    for (let i=0;i<spokes;i++) {
      const ang = -Math.PI/2 + i*step; const {x,y} = polar(cx, cy, r, ang);
      d += (i===0?`M ${x} ${y}`:` L ${x} ${y}`);
    }
    return d + " Z";
  }
  function pathFromValues(vals:number[], cx:number, cy:number, rMax:number): string {
    const n = vals.length; const step = (Math.PI * 2) / n; let d = "";
    for (let i=0;i<n;i++) {
      const v = clamp(vals[i] ?? 0, -3, 3);
      const r = ((v + 3) / 6) * rMax;
      const ang = -Math.PI/2 + i*step;
      const {x,y} = polar(cx, cy, r, ang);
      d += (i===0?`M ${x} ${y}`:` L ${x} ${y}`);
    }
    return d + " Z";
  }

  async function pidIndex(scen: string): Promise<Map<string, any>> {
    const c = pidIndexByScenario.get(scen);
    if (c) return c;
    const { gj } = await (window as any).getScenarioData(scen);
    const m = new Map<string, any>();
    for (const f of gj.features) {
      const pid = String(f.properties?.pid);
      if (pid) m.set(pid, f);
    }
    pidIndexByScenario.set(scen, m);
    return m;
  }
  async function groupPidSet(scen: string, groupKey: string): Promise<Set<string>> {
    const key = `${scen}::${groupKey}`;
    const c = pidSetByScenarioGroup.get(key);
    if (c) return c;
    const { gj } = await (window as any).getScenarioData(scen);
    const s = new Set<string>();
    for (const f of gj.features) {
      if (String(f.properties?.FIA_group) === groupKey) {
        const pid = String(f.properties?.pid);
        if (pid) s.add(pid);
      }
    }
    pidSetByScenarioGroup.set(key, s);
    return s;
  }
  async function resolveCohortPids(scenario: string, groupKey: string, mode: CohortMode) {
    return mode === "fixed" ? groupPidSet("current", groupKey) : groupPidSet(scenario, groupKey);
  }
async function traitStatsForCohort(opts: {
  scenario: string; groupKey: string; mode: CohortMode;
  trait: string; mu: number; sigma: number;
}): Promise<PolyStats> {
  const { scenario, groupKey, mode, trait, mu, sigma } = opts;
  const pids = await resolveCohortPids(scenario, groupKey, mode);

  const curIdx = await pidIndex("current");

  // current → z
  const curZ: number[] = [];
  for (const pid of pids) {
    const f = curIdx.get(pid); if (!f) continue;
    const raw = Number(f.properties?.[trait]);
    if (Number.isFinite(raw)) curZ.push(clamp(toZ(raw, mu, sigma), -3, 3));
  }

  if (scenario === "current") {
    // optimal (current) = current traits
    const cq = quantiles(curZ);
    return { current: { n: curZ.length, ...cq }, optimal: { n: curZ.length, ...cq } };
  }

  // future optimal from z_future
  const futIdx = await pidIndex(scenario);
  const zKey = `${trait}_z_future`;
  const optZ: number[] = [];
  for (const pid of pids) {
    const f = futIdx.get(pid); if (!f) continue;
    const z = Number(f.properties?.[zKey]);
    if (Number.isFinite(z)) optZ.push(clamp(toZ(z * sigma + mu, mu, sigma), -3, 3));
  }

  const cq = quantiles(curZ);
  const oq = quantiles(optZ);
  return { current: { n: curZ.length, ...cq }, optimal: { n: optZ.length, ...oq } };
}

  async function renderRadar(container: HTMLElement, size = DEFAULT_SIZE) {
    const scaler = (window as any).traitScaler as Record<string,{mu:number;sigma:number}> | null;
    if (!scaler) { container.innerHTML = `<div class="mono">Canonical scaler not loaded.</div>`; return; }
    const scenarioEl = $(SEL_SCEN) as HTMLSelectElement | null;
    const groupEl = $(SEL_GROUP) as HTMLSelectElement | null;
    if (!scenarioEl || !groupEl) { container.innerHTML = `<div class="mono">Scenario/group controls not found.</div>`; return; }

    const scenario = scenarioEl.value;
    const groupKey = groupEl.value;

    const traits = Object.keys(scaler); // uses canonical set; no redefinition
    // Stable order: by label then key
    traits.sort((a,b)=>a.localeCompare(b));

    const stats: PolyStats[] = [];
    for (const t of traits) {
      const sc = scaler[t]; if (!sc) {
        stats.push({ current:{n:0,p25:NaN,p50:NaN,p75:NaN}, optimal:{n:0,p25:NaN,p50:NaN,p75:NaN} });
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const s = await traitStatsForCohort({ scenario, groupKey, mode: COHORT_MODE, trait: t, mu: sc.mu, sigma: sc.sigma });
      stats.push(s);
    }

    const curMed = stats.map(s=>s.current.p50);
    const optMed = stats.map(s=>s.optimal.p50);
    const curP25 = stats.map(s=>s.current.p25), curP75 = stats.map(s=>s.current.p75);
    const optP25 = stats.map(s=>s.optimal.p25), optP75 = stats.map(s=>s.optimal.p75);

    const pad = 90; const cx = size/2, cy = size/2; const rMax = size/2 - pad;
    const spokes = traits.length; const step = (Math.PI * 2) / spokes;

    const parts: string[] = [];
    parts.push(`<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="Trait radar (z units)">`);

    for (const lvl of [-2, -1, 0, 1, 2]) {
      parts.push(`<path d="${ringPath(lvl, spokes, cx, cy, rMax)}" class="${lvl===0?'grid zero':'grid ring'}" />`);
    }
    for (let i=0;i<spokes;i++) {
      const ang = -Math.PI/2 + i*step;
      const end = polar(cx, cy, rMax, ang);
      const tick = polar(cx, cy, rMax+12, ang);
      parts.push(`<line x1="${cx}" y1="${cy}" x2="${end.x}" y2="${end.y}" class="spoke" />`);
      const align = Math.abs(Math.cos(ang)) < 0.3 ? "middle" : (Math.cos(ang) > 0 ? "start" : "end");
      parts.push(`<text x="${tick.x}" y="${tick.y}" text-anchor="${align}" class="axis-label">${escapeHtml(traits[i])}</text>`);
    }

    parts.push(`<path d="${pathFromValues(curP75, cx, cy, rMax)}" class="band current" />`);
    parts.push(`<path d="${pathFromValues(curP25, cx, cy, rMax)}" class="band current" />`);
    parts.push(`<path d="${pathFromValues(optP75, cx, cy, rMax)}" class="band optimal" />`);
    parts.push(`<path d="${pathFromValues(optP25, cx, cy, rMax)}" class="band optimal" />`);

    parts.push(`<path d="${pathFromValues(curMed, cx, cy, rMax)}" class="poly current" />`);
    parts.push(`<path d="${pathFromValues(optMed, cx, cy, rMax)}" class="poly optimal" />`);

    parts.push(`
      <g class="legend" transform="translate(${pad*0.6}, ${size - pad*0.7})">
        <rect width="14" height="6" class="leg current" y="-4" />
        <text x="20" y="0">Current</text>
        <rect width="14" height="6" class="leg optimal" y="18" />
        <text x="20" y="22">Optimal (${escapeHtml(scenario)})</text>
      </g>
      <style>
        .grid { fill:none; stroke:#e2e5ea; stroke-width:1 }
        .grid.zero { stroke:#aeb4bf; stroke-width:1.5 }
        .spoke { stroke:#e2e5ea; stroke-width:1 }
        .axis-label { font:11px system-ui,sans-serif; fill:#333 }
        .poly.current { fill:rgba(55,125,255,.16); stroke:#377dff; stroke-width:2 }
        .poly.optimal { fill:rgba(247,201,24,.16); stroke:#f7c918; stroke-width:2; stroke-dasharray:5 3 }
        .band.current { fill:none; stroke:rgba(55,125,255,.35); stroke-width:1 }
        .band.optimal { fill:none; stroke:rgba(247,201,24,.35); stroke-width:1 }
        .legend text { font:12px system-ui,sans-serif; fill:#333 }
        .leg.current { fill:#377dff } .leg.optimal { fill:#f7c918 }
      </style>
    `);

    parts.push(`</svg>`);
    container.innerHTML = parts.join("");
  }

  async function ensureContainer(): Promise<HTMLElement> {
    let el = document.getElementById("group-profile");
    if (!el) {
      el = document.createElement("div");
      el.id = "group-profile";
      el.style.margin = "12px 0";
      document.body.appendChild(el);
    }
    return el;
  }

  async function initAndWire() {
    const container = await ensureContainer();

    const waitFor = async (test:()=>any, tries=60, delay=250) => {
      for (let i=0;i<tries;i++){ if (test()) return true; await new Promise(r=>setTimeout(r,delay)); }
      return false;
    };

    const ok = await waitFor(()=> (window as any).traitScaler && (window as any).getScenarioData && $(SEL_SCEN) && $(SEL_GROUP));
    if (!ok) { container.innerHTML = `<div class="mono">Dependencies unavailable.</div>`; return; }

    await renderRadar(container);

    const scenEl = $(SEL_SCEN); const grpEl = $(SEL_GROUP);
    scenEl?.addEventListener("change", () => renderRadar(container));
    grpEl?.addEventListener("change", () => renderRadar(container));

    (window as any).GroupProfileRadar = {
      render: () => renderRadar(container),
      container
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initAndWire, { once: true });
  } else {
    initAndWire();
  }
})();

#!/usr/bin/env python3
import json
from pathlib import Path
import pandas as pd

# ---- config (adjust only paths) ----
SCALER_CSV = Path("data/lookups/trait_scaler_canonical.csv")  
CURR_CSV   = Path("data/raw/plot_and_abiotic_data_current.csv")
SCENS = {
    "ssp126": Path("data/raw/plot_and_abiotic_data_ssp126.csv"),
    "ssp370": Path("data/raw/plot_and_abiotic_data_ssp370.csv"),
    "ssp585": Path("data/raw/plot_and_abiotic_data_ssp585.csv"),
}
OUT_DIR = Path("web/public/data/geojson")
OUT_DIR.mkdir(parents=True, exist_ok=True)
# ------------------------------------

scaler = pd.read_csv(SCALER_CSV).set_index("trait")
traits = scaler.index.tolist()

cur = pd.read_csv(CURR_CSV).set_index("pid")

cur_z = cur.copy()
for t in traits:
    mu = scaler.at[t, "mu"]
    sd = scaler.at[t, "sigma"]
    cur_z[f"{t}_z_current"] = (cur_z[t] - mu) / sd

def df_to_geojson(df: pd.DataFrame, name: str, lon_col="lon", lat_col="lat") -> dict:
    import numpy as np
    import pandas as pd

    def sanitize(v):
      # None/null
      if v is None or (isinstance(v, float) and (np.isnan(v) or np.isinf(v))) or (isinstance(v, (np.floating,)) and (np.isnan(v) or np.isinf(v))):
          return None
      # pandas NA types
      if pd.isna(v):
          return None
      # numeric -> native python types
      if isinstance(v, (np.integer,)):
          return int(v)
      if isinstance(v, (np.floating,)):
          return float(v)
      # leave other types (str, bool) as-is
      return v

    feats = []
    # replace inf with NaN first; we’ll turn NaN -> None in sanitize
    df_clean = df.replace([np.inf, -np.inf], np.nan)

    for pid, row in df_clean.iterrows():
        # require coords
        if lon_col not in row.index or lat_col not in row.index:
            continue
        try:
            lon = float(row[lon_col])
            lat = float(row[lat_col])
        except Exception:
            continue

        # build properties, dropping lon/lat columns
        props = {k: sanitize(v) for k, v in row.items() if k not in (lon_col, lat_col)}
        props["pid"] = str(pid)

        feats.append({
            "type": "Feature",
            "properties": props,
            "geometry": {"type": "Point", "coordinates": [lon, lat]}
        })

    return {"type": "FeatureCollection", "name": name, "features": feats}

gj_cur = df_to_geojson(cur_z, "current")
(OUT_DIR / "current.geojson").write_text(json.dumps(gj_cur, allow_nan=False))

cur_keep = cur_z[[f"{t}_z_current" for t in traits]]

for scen, csv_path in SCENS.items():
    df = pd.read_csv(csv_path).set_index("pid")

    # If SSP CSV has trait columns with SAME names as current, treat them as z_future
    if all(t in df.columns for t in traits):
        fut_z = df[traits].rename(columns={t: f"{t}_z_future" for t in traits})
    else:
        zf = [f"{t}_z_future" for t in traits]
        missing = [c for c in zf if c not in df.columns]
        if missing:
            raise RuntimeError(f"{scen}: missing z_future trait columns: {missing}")
        fut_z = df[zf]

    out = df.join(cur_keep, how="left").join(fut_z, how="left")

    for t in traits:
        out[f"dz_{t}_z"] = out[f"{t}_z_future"] - out[f"{t}_z_current"]

    gj = df_to_geojson(out, scen)
    (OUT_DIR / f"{scen}.geojson").write_text(json.dumps(gj, allow_nan=False))

print("GeoJSONs written to", OUT_DIR)

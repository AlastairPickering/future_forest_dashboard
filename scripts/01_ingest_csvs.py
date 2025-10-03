# scripts/01_ingest_csvs.py
import pandas as pd, pyarrow as pa, pyarrow.parquet as pq
import geopandas as gpd
from pathlib import Path

SCEN_MAP = {
    "current": "plot_and_abiotic_data_current.csv",
    "ssp126":  "plot_and_abiotic_data_ssp126.csv",
    "ssp370":  "plot_and_abiotic_data_ssp370.csv",
    "ssp585":  "plot_and_abiotic_data_ssp585.csv",
}

RAW = Path("data/raw"); OUT = Path("data/processed"); OUT.mkdir(parents=True, exist_ok=True)

CORE = ["pid","lat","lon","FIA_group"]  # pass through all other columns as-is

for scen, fname in SCEN_MAP.items():
    df = pd.read_csv(RAW / fname)
    # sanity
    assert {"pid","lat","lon"}.issubset(df.columns), f"Missing columns in {fname}"
    # normalise types
    df["pid"] = df["pid"].astype(str)
    df = df.dropna(subset=["lat","lon"])
    # build geodataframe (WGS84)
    gdf = gpd.GeoDataFrame(
        df,
        geometry=gpd.points_from_xy(df["lon"].astype(float), df["lat"].astype(float)),
        crs="EPSG:4326"
    )
    # write GeoParquet
    out = OUT / f"{scen}.parquet"
    gdf.to_parquet(out, index=False)
    print("Wrote", out)

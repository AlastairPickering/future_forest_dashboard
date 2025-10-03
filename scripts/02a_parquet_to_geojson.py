import geopandas as gpd
from pathlib import Path

SRC = Path("data/processed")
DST = Path("data/tiles/tmp"); DST.mkdir(parents=True, exist_ok=True)

for scen in ["current","ssp126","ssp370","ssp585"]:
    src = SRC / f"{scen}.parquet"
    dst = DST / f"{scen}.geojson"
    gdf = gpd.read_parquet(src)
    # Keep only what we need for the map (reduce size if you like)
    # gdf = gdf[["pid","lat","lon","FIA_group","geometry"]]
    gdf.to_file(dst, driver="GeoJSON")
    print("Wrote", dst)

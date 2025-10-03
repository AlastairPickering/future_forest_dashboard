# scripts/03_make_groups_lookup.py
import json, random
import pandas as pd
from pathlib import Path

df = pd.read_parquet("data/processed/ssp585.parquet", columns=["FIA_group"])
labels = sorted(df["FIA_group"].dropna().astype(str).unique().tolist())

# colour-blind–friendly-ish rotating palette
palette = [
    "#377eb8","#e41a1c","#4daf4a","#984ea3","#ff7f00",
    "#a65628","#f781bf","#999999","#66c2a5","#fc8d62",
    "#8da0cb","#e78ac3","#a6d854","#ffd92f","#e5c494",
    "#1b9e77","#d95f02","#7570b3","#e7298a","#66a61e",
]
out = {lab: {"label": lab, "color": palette[i % len(palette)]} for i, lab in enumerate(labels)}
Path("lookups").mkdir(exist_ok=True)
with open("lookups/groups.json","w") as f: json.dump(out, f, indent=2)
print("Wrote lookups/groups.json with", len(out), "groups")

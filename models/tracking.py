"""
tracking.py - Stage 5 (v2): causal, FEDS-style fire tracking on VIIRS detections.

"Causal" = when we process satellite pass p we only use passes <= p, exactly as a live system
would. (The v1 events.py used the whole history at once, so a later hotspot could join two
earlier fires after the fact.)

Method (after Chen et al. 2022, FEDS), one 12-hour pass at a time:
  1. New detections of the pass are clustered: pixels within 0.75 km (2 VIIRS pixels) chain together.
  2. A fire is "active" if it had a detection within its active window: 2 days for wildland
     (forest, shrub/grass), 1 day otherwise.
  3. A cluster joins an active fire if any of its pixels lies within B km of one of the fire's
     pixels: B = 1 km for wildland, 0.75 km otherwise, plus half a pixel.
     (FEDS uses 5 km forest / 1 km other / 5 days; see the settings block below for why we deviate.)
  4. A cluster touching 2+ fires merges them into the oldest one (merge recorded).
  5. A cluster touching none starts a new fire.
Fire type (forest / shrub_grass / crop / urban / bare_other / water) = dominant WorldCover group
around all the fire's pixels so far (~500 m neighbourhood), updated as the fire grows.

Inputs : detections from harmonize_v2() (NOAA-20 SP + SNPP SP, low confidence and static-mask removed)
Outputs (data/v2/tracking/):
  detections.parquet-like CSV : one row per detection with fire_id at the time it was seen
  links.csv                   : (pass, cluster, fire_id) for every fire a cluster touched (for labels)
  merges.csv                  : (pass, source_fire, target_fire)
  fires.csv                   : one row per fire (start, end, n, type, province of centre, ...)
Run: python tracking.py [--test]      (--test = 2 months only, for debugging)
"""
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from sklearn.neighbors import BallTree

from boundaries import assign_province
from data_client import load_raw_firms
from data_client_v2 import load_firms_v2
from static_layers import GROUPS, OUT as STATIC_DIR, cell_index

ROOT = Path(__file__).parent
OUT = ROOT / "data" / "v2" / "tracking"
R_KM = 6371.0
CLUSTER_KM = 0.75
HALF_PIXEL_KM = 0.1875
# Final settings "H1" (approved 2026-11-14 after the Phase 5.2 sensitivity study,
# data/v2/tracking/compare/report.txt). Deviation from FEDS (5 km forest / 1 km other / 5-day window),
# which chained unrelated Pakistan crop burns and spring hill fires into months-long "fires":
#   wildland (forest + shrub_grass): 1 km buffer, 2-day active window (bridges 1-2 day detection gaps)
#   crop / urban / bare / water    : 0.75 km buffer, 1-day active window (avoids merging separate field burns)
# shrub_grass counts as wildland because WorldCover classes open forests (e.g. Shirani chilgoza pine) as shrub/grass.
BUFFER_KM = {"forest": 1.0, "shrub_grass": 1.0}
DEFAULT_BUFFER_KM = 0.75
ACTIVE_PASSES = 2                    # 1 day (default for every fire type)
WINDOW_PASSES = {"forest": 4, "shrub_grass": 4}   # 2 days for wildland
EPOCH = pd.Timestamp("2000-01-01")


# ------------------------------------------------------------ inputs ----

def _prep(df, sat):
    out = pd.DataFrame({
        "lat": df.latitude.astype(float), "lon": df.longitude.astype(float),
        "acq_date": df.acq_date, "acq_time": df.acq_time.astype(int),
        "frp": df.frp.astype(float), "confidence": df.confidence.astype(str),
        "daynight": df.daynight, "sat": sat,
        "type": df["type"] if "type" in df else -1,
    })
    return out


EVAL_MASK = STATIC_DIR / "static_source_mask.npz"            # built from data <= 2024 (training / evaluation)
DEPLOY_MASK = STATIC_DIR / "static_source_mask_deploy.npz"   # built from all years (use for live data)


def harmonize_v2(include_noaa21=False, sources=None, mask_file=None):
    """VIIRS detections for tracking. Same filters for training and live data:
    drop low confidence and anything inside the static-source mask (the live feed has no 'type').
    mask_file: static-source mask to apply. Default = the evaluation mask (unchanged training behaviour);
               for live NRT data pass tracking.DEPLOY_MASK."""
    frames = []
    if sources is None:
        frames.append(_prep(load_raw_firms("VIIRS_NOAA20_SP"), "N20"))
        frames.append(_prep(load_firms_v2("VIIRS_SNPP_SP"), "SNPP"))
        if include_noaa21:
            frames.append(_prep(load_firms_v2("VIIRS_NOAA21_SP"), "N21"))
    else:
        frames = [_prep(df, sat) for sat, df in sources.items()]
    d = pd.concat(frames, ignore_index=True)
    n0 = len(d)
    d = d[d.confidence != "l"]
    d = d.drop_duplicates(subset=["lat", "lon", "acq_date", "acq_time", "sat"])
    mask = np.load(mask_file or EVAL_MASK)["mask"]
    r, c = cell_index(d.lat, d.lon)
    in_mask = mask[r, c]
    d = d[~in_mask].copy()
    ts = pd.to_datetime(d.acq_date) + pd.to_timedelta(d.acq_time // 100, "h") + pd.to_timedelta(d.acq_time % 100, "m")
    d["t_hours"] = (ts - EPOCH) / pd.Timedelta(hours=1)
    d["pass_id"] = np.floor((d.t_hours + 6) / 12).astype(np.int64)     # 12 h bins centred on overpasses
    d["province"] = assign_province(d.lat.to_numpy(), d.lon.to_numpy())
    d = d.sort_values(["pass_id", "t_hours"]).reset_index(drop=True)
    print(f"harmonize_v2: {n0:,} raw -> {len(d):,} kept "
          f"(low confidence/duplicates removed, {int(in_mask.sum()):,} in static mask)")
    return d


# ------------------------------------------------------------ land cover ----

class LandCover:
    """Group fractions around a point: mean over the 3 x 3 grid cells (~1.1 km x 1 km)."""
    def __init__(self):
        self.frac = np.load(STATIC_DIR / "landcover_grid.npz")["frac"]

    def fractions(self, lat, lon):
        r, c = cell_index(lat, lon)
        acc = np.zeros((len(GROUPS), len(r)), np.float32)
        for dr in (-1, 0, 1):
            for dc in (-1, 0, 1):
                rr = np.clip(r + dr, 0, self.frac.shape[1] - 1)
                cc = np.clip(c + dc, 0, self.frac.shape[2] - 1)
                acc += self.frac[:, rr, cc]
        return acc / 9.0                                    # percent, shape (groups, n)


# ------------------------------------------------------------ tracker ----

def cluster_pass(rad):
    """Connected components of pixels within CLUSTER_KM (single linkage)."""
    if len(rad) == 1:
        return np.zeros(1, int)
    tree = BallTree(rad, metric="haversine")
    nb = tree.query_radius(rad, r=CLUSTER_KM / R_KM)
    rows = np.repeat(np.arange(len(rad)), [len(x) for x in nb])
    cols = np.concatenate(nb)
    g = coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(len(rad), len(rad)))
    return connected_components(g, directed=False)[1]


def track(d):
    lc = LandCover()
    rad_all = np.radians(d[["lat", "lon"]].to_numpy())
    lcf = lc.fractions(d.lat.to_numpy(), d.lon.to_numpy())      # (groups, n) for every detection

    fire_of = np.full(len(d), -1, np.int64)       # fire id when the detection was seen
    # per-fire state
    fire_pixels = {}                              # fire -> list of detection indices
    fire_last = {}                                # fire -> last pass with a detection
    fire_lc_sum = {}                              # fire -> summed land-cover fractions
    fire_start = {}
    alive = {}                                    # fire -> True until merged away
    links, merges = [], []
    next_id = 0
    passes = d.pass_id.to_numpy()
    starts = np.flatnonzero(np.r_[True, passes[1:] != passes[:-1]])
    ends = np.r_[starts[1:], len(d)]
    t0 = time.time()

    for k, (s, e) in enumerate(zip(starts, ends)):
        p = passes[s]
        idx = np.arange(s, e)
        labels = cluster_pass(rad_all[idx])
        # active fires and their pixels
        def window(f):
            return WINDOW_PASSES.get(GROUPS[int(np.argmax(fire_lc_sum[f]))], ACTIVE_PASSES)
        active = [f for f, last in fire_last.items() if alive[f] and last >= p - window(f)]
        if active:
            act_idx = np.concatenate([fire_pixels[f] for f in active])
            act_fire = np.concatenate([np.full(len(fire_pixels[f]), f) for f in active])
            buf = {f: BUFFER_KM.get(GROUPS[int(np.argmax(fire_lc_sum[f]))], DEFAULT_BUFFER_KM) for f in active}
            buf_pix = np.array([buf[f] for f in act_fire]) if len(active) < 50 else \
                pd.Series(buf).reindex(act_fire).to_numpy()
            tree = BallTree(rad_all[act_idx], metric="haversine")
            max_r = (max(buf.values()) + HALF_PIXEL_KM) / R_KM
            nb, dist = tree.query_radius(rad_all[idx], r=max_r, return_distance=True)
            # vectorised: which (cluster, fire) pairs are within that fire's buffer
            lens = np.array([len(x) for x in nb])
            qi = np.repeat(np.arange(len(idx)), lens)
            jj = np.concatenate(nb).astype(int) if lens.sum() else np.array([], int)
            dd = np.concatenate(dist) * R_KM if lens.sum() else np.array([])
            ok = dd <= buf_pix[jj] + HALF_PIXEL_KM
            pairs = pd.DataFrame({"cl": labels[qi[ok]], "f": act_fire[jj[ok]]}).drop_duplicates()
            touched_by = pairs.groupby("cl")["f"].apply(lambda s: set(int(x) for x in s)).to_dict()
        else:
            touched_by = {}

        redirect = {}                                       # fires merged earlier in this same pass

        def live(f):
            while f in redirect:
                f = redirect[f]
            return f

        for cl in np.unique(labels):
            members = idx[labels == cl]
            raw_touched = touched_by.get(cl, set())
            for f in raw_touched:                           # label links use the fire as it was
                if live(f) != f:
                    links.append((p, k, cl, f))
            touched = {live(f) for f in raw_touched}
            if not touched:
                target = next_id
                next_id += 1
                fire_pixels[target], fire_lc_sum[target] = [], np.zeros(len(GROUPS))
                fire_start[target], alive[target] = p, True
            else:
                target = min(touched)                         # oldest fire survives
                for f in sorted(touched):
                    links.append((p, k, cl, f))
                    if f != target:
                        merges.append((p, f, target))
                        fire_pixels[target].extend(fire_pixels[f])
                        fire_lc_sum[target] += fire_lc_sum[f]
                        alive[f] = False
                        redirect[f] = target
            fire_pixels[target].extend(members.tolist())
            fire_lc_sum[target] += lcf[:, members].sum(axis=1)
            fire_last[target] = p
            fire_of[members] = target
        # forget fires that are no longer active (keeps the active list short)
        longest = max([ACTIVE_PASSES] + list(WINDOW_PASSES.values()))
        for f in [f for f, last in fire_last.items() if last < p - longest]:
            fire_last.pop(f)
        if (k + 1) % 500 == 0:
            print(f"  pass {k + 1}/{len(starts)}: {next_id:,} fires so far ({time.time() - t0:.0f}s)", flush=True)

    d = d.copy()
    d["fire_id_at_detection"] = fire_of
    links = pd.DataFrame(links, columns=["pass_id", "pass_index", "cluster", "fire_id"])
    merges = pd.DataFrame(merges, columns=["pass_id", "source_fire", "target_fire"])
    return d, links, merges


def final_fire(merges):
    """Map every fire id to the id it was finally merged into (for whole-fire summaries)."""
    parent = dict(zip(merges.source_fire, merges.target_fire))

    def root(f):
        while f in parent:
            f = parent[f]
        return f
    return root


def summarise(d, merges):
    root = final_fire(merges)
    d = d.copy()
    d["fire_final"] = [root(f) for f in d.fire_id_at_detection]
    lc = LandCover()
    fr = lc.fractions(d.lat.to_numpy(), d.lon.to_numpy())
    for i, g in enumerate(GROUPS):
        d[f"lc_{g}"] = fr[i]
    g = d.groupby("fire_final")
    fires = g.agg(n_det=("lat", "size"), first_pass=("pass_id", "min"), last_pass=("pass_id", "max"),
                  n_passes=("pass_id", "nunique"), lat=("lat", "mean"), lon=("lon", "mean"),
                  frp_sum=("frp", "sum"), **{f"lc_{x}": (f"lc_{x}", "mean") for x in GROUPS})
    fires["fire_type"] = np.array(GROUPS)[fires[[f"lc_{x}" for x in GROUPS]].to_numpy().argmax(axis=1)]
    fires["duration_h"] = (fires.last_pass - fires.first_pass) * 12
    fires["province"] = assign_province(fires.lat.to_numpy(), fires.lon.to_numpy())
    # detected footprint = distinct 375 m cells ever detected x 0.1406 km2
    dlat = 0.375 / 111.2
    cy = np.floor(d.lat / dlat).astype(np.int64)
    cx = np.floor(d.lon / (dlat / np.cos(np.radians(30.5)))).astype(np.int64)
    cells = pd.DataFrame({"f": d.fire_final, "cy": cy, "cx": cx}).drop_duplicates()
    fires["area_km2"] = cells.groupby("f").size().reindex(fires.index).fillna(0) * 0.375 ** 2
    # longest gap between consecutive passes with detections (shows chaining across quiet days)
    gaps = d[["fire_final", "pass_id"]].drop_duplicates().sort_values(["fire_final", "pass_id"])
    gaps["gap"] = gaps.groupby("fire_final").pass_id.diff()
    fires["max_gap_passes"] = gaps.groupby("fire_final").gap.max().reindex(fires.index).fillna(0)
    n_merged = merges.groupby("target_fire").size()
    fires["merges_in"] = n_merged.reindex(fires.index).fillna(0).astype(int)
    return fires


def export_samples(d, fires, n=20, seed=42):
    """20 random multi-detection Pakistan wildfires and 20 agricultural fires as GeoJSON points."""
    import json
    pk = fires[(fires.province != "outside_pakistan") & (fires.n_det >= 5)]
    groups = {"wildfire": pk[pk.fire_type.isin(["forest", "shrub_grass"])],
              "agricultural": pk[pk.fire_type == "crop"]}
    for name, sel in groups.items():
        chosen = sel.sample(n=min(n, len(sel)), random_state=seed).index
        pts = d[d.fire_final.isin(chosen)]
        feats = [{"type": "Feature",
                  "geometry": {"type": "Point", "coordinates": [round(float(r.lon), 5), round(float(r.lat), 5)]},
                  "properties": {"fire_id": int(r.fire_final), "fire_type": fires.loc[r.fire_final, "fire_type"],
                                 "date": r.acq_date, "time_utc": int(r.acq_time), "satellite": r.sat,
                                 "frp_mw": float(r.frp), "pass_id": int(r.pass_id)}}
                 for r in pts.itertuples()]
        out = OUT / f"sample_events_{name}.geojson"
        out.write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
        print(f"Exported {len(chosen)} {name} fires ({len(feats)} detections) to {out}")


def main(test=False):
    OUT.mkdir(parents=True, exist_ok=True)
    d = harmonize_v2()
    if test:
        d = d[(d.acq_date >= "2022-04-01") & (d.acq_date < "2022-06-01")].reset_index(drop=True)
        print(f"TEST MODE: {len(d):,} detections (Apr-May 2022)")
    t0 = time.time()
    d, links, merges = track(d)
    fires = summarise(d, merges)
    print(f"tracked in {time.time() - t0:.0f}s: {len(fires):,} fires, {len(merges):,} merges")
    suffix = "_test" if test else ""
    root = final_fire(merges)
    d["fire_final"] = [root(f) for f in d.fire_id_at_detection]
    d.to_csv(OUT / f"detections{suffix}.csv", index=False)
    links.to_csv(OUT / f"links{suffix}.csv", index=False)
    merges.to_csv(OUT / f"merges{suffix}.csv", index=False)
    fires.to_csv(OUT / f"fires{suffix}.csv")
    report(d, fires, merges)
    if not test:
        export_samples(d, fires)


def report(d, fires, merges):
    pk = fires[fires.province != "outside_pakistan"]
    print(f"\nDetections tracked: {len(d):,} (by satellite: {d.sat.value_counts().to_dict()})")
    print(f"Fires: {len(fires):,} total, {len(pk):,} with centre in Pakistan; merges: {len(merges):,}")
    print(f"Single-detection share (Pakistan): {(pk.n_det == 1).mean():.1%}; "
          f"single-pass share: {(pk.n_passes == 1).mean():.1%}")
    print("\nPakistan fires by province x fire type:")
    print(pk.groupby(["province", "fire_type"]).size().unstack(fill_value=0).to_string())
    print("\nPakistan fires: duration (h) and area (km2) percentiles:")
    print(pk[["duration_h", "area_km2", "n_det"]].quantile([.5, .9, .99, 1]).round(2).to_string())
    print("\nFire size classes (Pakistan): area >= 1 km2:", int((pk.area_km2 >= 1).sum()),
          "| >= 4 km2 (FEDS large):", int((pk.area_km2 >= 4).sum()))
    print("\nLargest 10 Pakistan fires:")
    cols = ["n_det", "duration_h", "area_km2", "n_passes", "max_gap_passes", "merges_in", "fire_type",
            "province", "lat", "lon"]
    print(pk.sort_values("area_km2", ascending=False).head(10)[cols].round(3).to_string())


if __name__ == "__main__":
    main(test="--test" in sys.argv)

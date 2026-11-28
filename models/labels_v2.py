"""
labels_v2.py - Stage 5 (v2) Phase 5.3: labels for persistence, expansion and spread.

Unit = SNAPSHOT: one tracked fire at one 12-hour satellite pass k where it had detections.
Everything describing the snapshot uses only passes <= k (causal). Labels look 12-24 h ahead
(passes k+1 and k+2).

PERSISTENCE (three states)
  persisted (1) : the SAME fire (same tracker id, or the fire it merged into) has a detection in
                  k+1..k+2 that lies within the fire's own buffer of its footprint
  censored      : not persisted, but we cannot trust "it stopped":
                    - any detection (any fire id) within 1 km of the fire's recent pixels in k+3..k+10
                      (it re-appeared within 5 days: likely missed by the satellite)   [spatial rule]
                    - the label window contains a satellite outage pass (no detections at all
                      in Pakistan while the surrounding median is >= 20)
                    - the label window was cloudy (POWER daily CLOUD_AMT >= CLOUD_THRESHOLD)
  stopped (0)   : everything else
  Censored snapshots are excluded from training and evaluation.

EXPANSION (threshold chosen in Phase 5.3 from a grid; not fixed here)
  new_area_km2 = area of 375 m cells detected for the same fire in k+1..k+2 that are OUTSIDE the
                 current footprint dilated by one cell (375 m) and within the fire's buffer.
  expansion = 1 if new_area_km2 >= A and new_area_km2 >= r * current area (A, r from the grid);
  stopped snapshots have expansion 0; censored snapshots are censored for expansion too.

MODEL 3 TARGETS (only meaningful for expanding snapshots)
  shift_dx_km, shift_dy_km : centre of the new cells minus centre of the current footprint (east, north)
  new_sx_km, new_sy_km, new_rho : spread of the new cells around their own centre (floor 0.1875 km)

Reads : data/v2/tracking/detections.csv, merges.csv; data/raw_v2/power_daily/*.json; static grids
Writes: data/v2/labels/snapshots.csv.gz, data/v2/labels/label_report.txt, sample GeoJSONs
Run   : python labels_v2.py
"""
import bisect
import json
import time
from collections import defaultdict
from pathlib import Path

import numpy as np
import pandas as pd

from data_client import power_cell
from data_client_v2 import POWER_DAILY_DIR
from static_layers import GROUPS
from tracking import BUFFER_KM, DEFAULT_BUFFER_KM, EPOCH, HALF_PIXEL_KM, LandCover

ROOT = Path(__file__).parent
TRACK = ROOT / "data" / "v2" / "tracking"
OUT = ROOT / "data" / "v2" / "labels"
CELL_KM = 0.375
CELL_KM2 = CELL_KM ** 2
DLAT = CELL_KM / 111.2
DLON = DLAT / np.cos(np.radians(30.5))
REAPPEAR_KM = 1.0
REAPPEAR_PASSES = (3, 10)            # 1.5 to 5 days after the snapshot
CLOUD_THRESHOLD = 80.0               # % (approved 2026-11-14)
EXPANSION_MIN_KM2 = 1.0              # approved 2026-11-14
EXPANSION_MIN_REL = 0.25             # new area must also be >= 25% of the current footprint
RECENT_PASSES = 4                    # "recent pixels" of a fire for the re-appearance check
SPREAD_FLOOR_KM = 0.1875

LINES = []


def say(*a):
    s = " ".join(str(x) for x in a)
    print(s, flush=True)
    LINES.append(s)


def cells_of(lat, lon):
    return np.floor(lat / DLAT).astype(np.int64), np.floor(lon / DLON).astype(np.int64)


def cell_centre_km(cy, cx, lat0):
    """Cell centres in km relative to an origin latitude (east, north)."""
    y = (cy + 0.5) * DLAT * 111.2
    x = (cx + 0.5) * DLON * 111.2 * np.cos(np.radians(lat0))
    return x, y


def outage_passes(det):
    """Passes with zero Pakistan detections while the surrounding 29-pass median is >= 20."""
    pk = det[det.province != "outside_pakistan"]
    cnt = pk.groupby("pass_id").size()
    allp = pd.Series(0, index=np.arange(det.pass_id.min(), det.pass_id.max() + 1)).add(cnt, fill_value=0)
    med = allp.rolling(29, center=True, min_periods=5).median()
    return set(allp[(allp == 0) & (med >= 20)].index.astype(int))


def load_cloud():
    """{(cell_lat, cell_lon): pd.Series(CLOUD_AMT by date)} from POWER daily v2."""
    out = {}
    for f in POWER_DAILY_DIR.glob("power_*.json"):
        _, lat, lon = f.stem.split("_")
        p = json.loads(f.read_text())["properties"]["parameter"]["CLOUD_AMT"]
        s = pd.Series(p, dtype=float)
        s.index = pd.to_datetime(s.index, format="%Y%m%d")
        out[(round(float(lat), 2), round(float(lon), 2))] = s.replace(-999.0, np.nan)
    return out


def pass_date(p):
    return (EPOCH + pd.Timedelta(hours=12 * int(p))).normalize()


def resolve_ids(det, merges):
    """
    Fire id of each detection AFTER all merges of its own pass. (Within one pass, a cluster can join
    fire A just before a later cluster merges A into B; the tracker leaves the first cluster labelled A.)
    """
    merged_into = {int(s): (int(t), int(p)) for p, s, t in
                   merges[["pass_id", "source_fire", "target_fire"]].itertuples(index=False)}

    def root(f, p):
        while f in merged_into and merged_into[f][1] <= p:
            f = merged_into[f][0]
        return f
    return np.array([root(int(f), int(p)) for f, p in zip(det.fire_id_at_detection, det.pass_id)])


def build():
    t0 = time.time()
    det = pd.read_csv(TRACK / "detections.csv",
                      usecols=["lat", "lon", "acq_date", "pass_id", "sat", "frp", "province", "fire_id_at_detection"])
    merges = pd.read_csv(TRACK / "merges.csv")
    det = det.sort_values("pass_id").reset_index(drop=True)
    det["cy"], det["cx"] = cells_of(det.lat.to_numpy(), det.lon.to_numpy())
    lcf = LandCover().fractions(det.lat.to_numpy(), det.lon.to_numpy())        # (groups, n) percent
    say(f"detections {len(det):,}; merges {len(merges):,}; land cover looked up ({time.time() - t0:.0f}s)")

    # merge chain with timing: fire -> (target, pass)
    merged_into = {int(s): (int(t), int(p)) for p, s, t in merges[["pass_id", "source_fire", "target_fire"]].itertuples(index=False)}

    def root_at(f, p):
        while f in merged_into and merged_into[f][1] <= p:
            f = merged_into[f][0]
        return f

    merges_at = defaultdict(list)
    for s, (t, p) in merged_into.items():
        merges_at[p].append((s, t))

    # any-fire cell -> sorted passes (for the spatial re-appearance rule)
    cell_passes = defaultdict(list)
    for cy, cx, p in zip(det.cy.to_numpy(), det.cx.to_numpy(), det.pass_id.to_numpy()):
        cell_passes[(cy, cx)].append(int(p))
    say(f"cell index built: {len(cell_passes):,} cells ({time.time() - t0:.0f}s)")
    outages = outage_passes(det)
    say(f"outage passes (no Pakistan detections while median >= 20): {len(outages)}")

    passes = det.pass_id.to_numpy()
    starts = np.flatnonzero(np.r_[True, passes[1:] != passes[:-1]])
    ends = np.r_[starts[1:], len(det)]
    pass_rows = {int(passes[s]): (s, e) for s, e in zip(starts, ends)}
    live = resolve_ids(det, merges)            # ids after same-pass merges
    cyA, cxA = det.cy.to_numpy(), det.cx.to_numpy()

    # running per-fire state (causal)
    cells = {}                    # fire -> set of cells (footprint)
    recent = {}                   # fire -> {cell: last pass}
    lc_sum = {}                   # fire -> summed land-cover fractions
    n_det = defaultdict(int)
    first_pass = {}
    rows = []

    def buffer_cells(f):
        g = GROUPS[int(np.argmax(lc_sum[f]))]
        km = BUFFER_KM.get(g, DEFAULT_BUFFER_KM) + HALF_PIXEL_KM
        return g, int(np.ceil(km / CELL_KM))

    for k, (s, e) in enumerate(zip(starts, ends)):
        p = int(passes[s])
        for src, tgt in merges_at.get(p, []):          # apply merges that happened at this pass
            if src in cells:
                cells.setdefault(tgt, set()).update(cells.pop(src))
                recent.setdefault(tgt, {}).update(recent.pop(src))
                lc_sum[tgt] = lc_sum.get(tgt, 0) + lc_sum.pop(src)
                n_det[tgt] += n_det.pop(src, 0)
                first_pass[tgt] = min(first_pass.get(tgt, p), first_pass.pop(src, p))
        idx = np.arange(s, e)
        for f in np.unique(live[idx]):
            f = int(f)
            m = idx[live[idx] == f]
            cells.setdefault(f, set()).update(zip(cyA[m], cxA[m]))
            rc = recent.setdefault(f, {})
            for c in zip(cyA[m], cxA[m]):
                rc[c] = p
            lc_sum[f] = lc_sum.get(f, 0) + lcf[:, m].sum(axis=1)
            n_det[f] += len(m)
            first_pass.setdefault(f, p)

            # ---- snapshot (F, p): current state
            fp = cells[f]
            fy = np.array([c[0] for c in fp]); fx = np.array([c[1] for c in fp])
            lat_c = (fy.mean() + 0.5) * DLAT
            lon_c = (fx.mean() + 0.5) * DLON
            ftype, r_cells = buffer_cells(f)

            # ---- look ahead: same fire, passes p+1..p+2, within the fire's buffer of its footprint
            fut = []
            for q in (p + 1, p + 2):
                if q not in pass_rows:
                    continue
                qs, qe = pass_rows[q]
                tgt = root_at(f, q)
                qi = np.arange(qs, qe)
                qi = qi[live[qi] == tgt]
                for c in zip(cyA[qi], cxA[qi]):
                    fut.append(c)
            near, new = [], set()
            for c in set(fut):
                hit = any((c[0] + dy, c[1] + dx) in fp
                          for dy in range(-r_cells, r_cells + 1) for dx in range(-r_cells, r_cells + 1))
                if not hit:
                    continue
                near.append(c)
                inside = any((c[0] + dy, c[1] + dx) in fp for dy in (-1, 0, 1) for dx in (-1, 0, 1))
                if not inside:
                    new.add(c)
            persisted = len(near) > 0

            # ---- censoring checks (only matter if not persisted)
            reappear, outage = False, bool({p + 1, p + 2} & outages)
            if not persisted:
                lo_p, hi_p = p + REAPPEAR_PASSES[0], p + REAPPEAR_PASSES[1]
                rc_cells = [c for c, lp in rc.items() if lp >= p - RECENT_PASSES]
                r1 = int(np.ceil(REAPPEAR_KM / CELL_KM))
                for c in rc_cells:
                    for dy in range(-r1, r1 + 1):
                        for dx in range(-r1, r1 + 1):
                            lst = cell_passes.get((c[0] + dy, c[1] + dx))
                            if lst:
                                j = bisect.bisect_left(lst, lo_p)
                                if j < len(lst) and lst[j] <= hi_p:
                                    reappear = True
                                    break
                        if reappear:
                            break
                    if reappear:
                        break

            # ---- Model 3 geometry of the new cells
            if new:
                ny = np.array([c[0] for c in new]); nx = np.array([c[1] for c in new])
                lat0 = lat_c
                fxk, fyk = cell_centre_km(fy, fx, lat0)
                nxk, nyk = cell_centre_km(ny, nx, lat0)
                dx_km, dy_km = nxk.mean() - fxk.mean(), nyk.mean() - fyk.mean()
                sx = np.sqrt(nxk.var() + SPREAD_FLOOR_KM ** 2)
                sy = np.sqrt(nyk.var() + SPREAD_FLOOR_KM ** 2)
                rho = float(((nxk - nxk.mean()) * (nyk - nyk.mean())).mean() / (sx * sy))
            else:
                dx_km = dy_km = sx = sy = rho = np.nan

            rows.append((f, p, lat_c, lon_c, ftype, len(fp) * CELL_KM2, n_det[f], (p - first_pass[f]) * 12,
                         float(det.frp.to_numpy()[m].sum()), len(m), int(persisted), int(reappear), int(outage),
                         len(new) * CELL_KM2, dx_km, dy_km, sx, sy, rho,
                         *[float(v) for v in lc_sum[f] / max(n_det[f], 1)]))
        # forget fires that can no longer receive detections (keeps memory small)
        if k % 50 == 0:
            for f in [f for f, rc in recent.items() if max(rc.values()) < p - 12]:
                cells.pop(f, None); recent.pop(f, None); lc_sum.pop(f, None)
        if (k + 1) % 500 == 0:
            say(f"  pass {k + 1}/{len(starts)}: {len(rows):,} snapshots ({time.time() - t0:.0f}s)")

    cols = ["fire_id", "pass_id", "lat", "lon", "fire_type", "area_km2", "n_det_cum", "track_age_h",
            "frp_pass_mw", "n_det_pass", "persisted", "reappeared_1p5_5d", "outage_in_window",
            "new_area_km2", "shift_dx_km", "shift_dy_km", "new_sx_km", "new_sy_km", "new_rho"] + \
           [f"lcfrac_{g}" for g in GROUPS]
    snaps = pd.DataFrame(rows, columns=cols)
    return snaps


def add_context(snaps):
    from boundaries import assign_province
    snaps["province"] = assign_province(snaps.lat.to_numpy(), snaps.lon.to_numpy())
    snaps["date"] = [pass_date(p) for p in snaps.pass_id]
    snaps["year"] = snaps.date.dt.year
    snaps["month"] = snaps.date.dt.month
    # cloud amount over the label window (dates of passes k+1, k+2), from the 0.5-degree POWER cell
    cloud = load_cloud()
    cells = [power_cell(a, b) for a, b in zip(snaps.lat, snaps.lon)]
    d1 = [pass_date(p + 1) for p in snaps.pass_id]
    d2 = [pass_date(p + 2) for p in snaps.pass_id]
    vals = []
    for c, a, b in zip(cells, d1, d2):
        s = cloud.get(c)
        vals.append(np.nan if s is None else np.nanmean([s.get(a, np.nan), s.get(b, np.nan)]))
    snaps["cloud_amt_window"] = vals
    return snaps


LAST_PASS = int(np.floor(((pd.Timestamp("2026-01-01") - EPOCH) / pd.Timedelta(hours=1) + 6) / 12)) - 1


def persistence_state(snaps, cloud_threshold=CLOUD_THRESHOLD):
    cloudy = snaps.cloud_amt_window >= cloud_threshold
    # end of record: the re-appearance window (up to k+10) runs past the last pass of 2025
    end = snaps.pass_id > LAST_PASS - REAPPEAR_PASSES[1]
    cens = (snaps.persisted == 0) & ((snaps.reappeared_1p5_5d == 1) | (snaps.outage_in_window == 1) | cloudy | end)
    state = np.where(snaps.persisted == 1, "persisted", np.where(cens, "censored", "stopped"))
    reason = np.select([snaps.persisted == 1, end, snaps.reappeared_1p5_5d == 1, snaps.outage_in_window == 1, cloudy],
                       ["", "end_of_data", "reappeared", "outage", "cloudy"], default="")
    return state, reason


def final_labels(snaps):
    """Persistence state and expansion label with the approved thresholds (censored -> NaN)."""
    state, reason = persistence_state(snaps)
    out = pd.DataFrame({"persist_state": state, "censor_reason": reason}, index=snaps.index)
    out["y_persist"] = np.where(state == "censored", np.nan, (state == "persisted").astype(float))
    exp = (state == "persisted") & (snaps.new_area_km2 >= EXPANSION_MIN_KM2) & \
          (snaps.new_area_km2 >= EXPANSION_MIN_REL * snaps.area_km2)
    out["y_expand"] = np.where(state == "censored", np.nan, exp.astype(float))
    return out


def report(snaps):
    pk = snaps[snaps.province != "outside_pakistan"].copy()
    say(f"\n=== Snapshots: {len(snaps):,} total, {len(pk):,} in Pakistan ===")
    say("\n--- Cloud flag: persistence among non-reappearing snapshots by cloud amount (helps pick the threshold)")
    base = pk[(pk.reappeared_1p5_5d == 0) & (pk.outage_in_window == 0)]
    bins = pd.cut(base.cloud_amt_window, [0, 20, 40, 60, 70, 80, 90, 100], include_lowest=True)
    say(base.groupby(bins, observed=True).persisted.agg(["mean", "size"]).round(3).to_string())
    for thr in (60, 70, 80, 90):
        st, _ = persistence_state(pk, thr)
        say(f"cloud threshold {thr}%: persisted {np.mean(st == 'persisted'):.1%}, censored {np.mean(st == 'censored'):.1%}, "
            f"stopped {np.mean(st == 'stopped'):.1%}")

    st, reason = persistence_state(pk)
    pk["state"], pk["reason"] = st, reason
    wild = pk.fire_type.isin(["forest", "shrub_grass"])
    say(f"\n--- Persistence (cloud threshold {CLOUD_THRESHOLD:.0f}%)")
    say(pd.crosstab(pk.state, pk.reason).to_string())
    say("\nby province (share of snapshots):")
    say(pd.crosstab(pk.province, pk.state, normalize="index").round(3).join(pk.groupby("province").size().rename("n")).to_string())
    say("\nby fire type:")
    say(pd.crosstab(pk.fire_type, pk.state, normalize="index").round(3).join(pk.groupby("fire_type").size().rename("n")).to_string())
    say("\nby year:")
    say(pd.crosstab(pk.year, pk.state, normalize="index").round(3).join(pk.groupby("year").size().rename("n")).to_string())

    say("\n--- Expansion threshold grid (Pakistan, censored excluded): positives, share of usable snapshots")
    use = pk[pk.state != "censored"]
    grid = []
    for A in (0.5, 1.0, 2.0):
        for r in (0.0, 0.25):
            pos = (use.new_area_km2 >= A) & (use.new_area_km2 >= r * use.area_km2) & (use.state == "persisted")
            w = use.fire_type.isin(["forest", "shrub_grass"])
            grid.append({"min_new_km2": A, "min_rel": r, "positives": int(pos.sum()), "rate": round(pos.mean(), 4),
                         "wildfire_pos": int((pos & w).sum()), "crop_pos": int((pos & (use.fire_type == "crop")).sum()),
                         "pos_2025": int((pos & (use.year == 2025)).sum()),
                         "pos_by_province": pos.groupby(use.province).sum().astype(int).to_dict()})
    g = pd.DataFrame(grid)
    say(g.drop(columns=["pos_by_province"]).to_string(index=False))
    for row in grid:
        say(f"  {row['min_new_km2']} km2 & >= {int(row['min_rel'] * 100)}%: by province {row['pos_by_province']}")
    say("\nNew-area distribution among persisted Pakistan snapshots (km2):")
    say(use[use.state == "persisted"].new_area_km2.describe(percentiles=[.5, .75, .9, .95, .99]).round(3).to_string())
    return pk


def export_samples(pk, det_path=TRACK / "detections.csv", n=10, seed=0):
    """For thresholds 0.5/1/2 km2 (& 25%): 10 wildfire + 10 crop positive snapshots, current vs new pixels."""
    det = pd.read_csv(det_path, usecols=["lat", "lon", "pass_id", "fire_id_at_detection", "fire_final"])
    for A in (0.5, 1.0, 2.0):
        pos = pk[(pk.state == "persisted") & (pk.new_area_km2 >= A) & (pk.new_area_km2 >= 0.25 * pk.area_km2)]
        feats = []
        for label, sel in [("wildfire", pos[pos.fire_type.isin(["forest", "shrub_grass"])]),
                           ("crop", pos[pos.fire_type == "crop"])]:
            for _, s in sel.sample(n=min(n, len(sel)), random_state=seed).iterrows():
                # the snapshot's final fire id, then its detections up to p (current) and p+1..p+2 (next)
                ff = det.loc[det.fire_id_at_detection == s.fire_id, "fire_final"]
                if ff.empty:
                    continue
                g = det[(det.fire_final == ff.iloc[0]) & (det.pass_id <= s.pass_id + 2) & (det.pass_id >= s.pass_id - 20)]
                for r in g.itertuples():
                    feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [r.lon, r.lat]},
                                  "properties": {"snapshot": f"{int(s.fire_id)}@{int(s.pass_id)}", "group": label,
                                                 "role": "current" if r.pass_id <= s.pass_id else "next_12_24h",
                                                 "area_now_km2": round(s.area_km2, 2),
                                                 "new_area_km2": round(s.new_area_km2, 2),
                                                 "date": str(s.date.date())}})
        out = OUT / f"sample_expansion_{A}km2.geojson"
        out.write_text(json.dumps({"type": "FeatureCollection", "features": feats}))
        say(f"Exported expansion samples ({A} km2 & 25%): {out}")


if __name__ == "__main__":
    import sys
    OUT.mkdir(parents=True, exist_ok=True)
    if "--report-only" in sys.argv:                     # re-run the report from saved snapshots
        snaps = pd.read_csv(OUT / "snapshots.csv.gz", parse_dates=["date"])
    else:
        snaps = add_context(build())
        snaps.to_csv(OUT / "snapshots.csv.gz", index=False)
    pk = report(snaps)
    export_samples(pk)
    (OUT / "label_report.txt").write_text("\n".join(LINES))
    say(f"\nSaved {OUT / 'snapshots.csv.gz'}")

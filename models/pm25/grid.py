"""1 km x 1 km cells within 25 km of a fire, laid out on a local azimuthal equidistant projection centred on the
fire (so cells really are 1 km), returned with lon/lat polygons (GeoJSON order: lon, lat)."""
import numpy as np
from pyproj import Transformer

from .config import CELL_KM, GRID_RADIUS_KM


def make_grid(lat, lon, radius_km=GRID_RADIUS_KM, cell_km=CELL_KM):
    to_ll = Transformer.from_crs(f"+proj=aeqd +lat_0={lat} +lon_0={lon} +units=km +datum=WGS84", "EPSG:4326",
                                 always_xy=True)
    n = int(np.ceil(radius_km / cell_km))
    ix = np.arange(-n, n)
    gx, gy = np.meshgrid((ix + 0.5) * cell_km, (ix + 0.5) * cell_km)
    keep = np.hypot(gx, gy) <= radius_km
    cx, cy = gx[keep], gy[keep]
    clon, clat = to_ll.transform(cx, cy)
    h = cell_km / 2
    corners = [(-h, -h), (h, -h), (h, h), (-h, h), (-h, -h)]
    polys = np.stack([np.stack(to_ll.transform(cx + dx, cy + dy), axis=-1) for dx, dy in corners], axis=1)
    return dict(x_km=cx, y_km=cy, lat=np.asarray(clat), lon=np.asarray(clon), polygons=polys)   # polys: (n, 5, 2)

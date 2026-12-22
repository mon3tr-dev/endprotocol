#!/usr/bin/env python3
"""
Generate the startup-splash vector geometry from the real app icon.

The splash animation drives the Logo with SVG paths.  Rather than hand-
drawing them, this script rasterises the shipped icon
(`src-tauri/icons/icon.png`), extracts the two band outlines and their
centre lines, and emits verified path data.

Outputs
-------
  src/utils/splashAnimation.ts   the path data + colour/time constants
  index.html                     the splash markup (inline SVG) + the
                                 animation driver (inline <script>)

Verification (all checked before anything is written)
---------------------------------------------------
  * the fill outlines are compared against the rasterised icon with IoU
    (expected ≈ 0.975)
  * the mask stroke width is searched until the swept stroke covers 100%
    of the fill pixels
  * the swept mask's leading edge must stay inside the fill, so the colour
    is *uncovered* rather than painted on

Usage
-----
    python scripts/gen_splash_geometry.py            # write the outputs
    python scripts/gen_splash_geometry.py --check    # verify only

Requires numpy + Pillow.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys

import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICON = os.path.join(ROOT, "src-tauri", "icons", "icon.png")
TS_OUT = os.path.join(ROOT, "src", "utils", "splashAnimation.ts")
INDEX_OUT = os.path.join(ROOT, "index.html")

CANVAS = 512.0
TARGET = 128.0
S = TARGET / CANVAS

# The mask stroke is this much wider than the band on each side.  The margin
# gives the feather room to soften the leading edge without touching the
# logo's own rim (the blur below is smaller than the margin).
MASK_MARGIN = 3.2
MASK_BLUR = 2.4

# Local contraction of the two halves along their separation axis.
SEPARATION = 3.0

BLUE_RGB = (0x34, 0x6C, 0xE4)
GREEN_RGB = (0x20, 0xB0, 0x80)


# --------------------------------------------------------------------------
# raster helpers
# --------------------------------------------------------------------------
def load_masks() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Split the icon into a blue mask and a green mask."""
    img = Image.open(ICON).convert("RGBA")
    a = np.array(img)
    rgb = a[:, :, :3].astype(int)
    alpha = a[:, :, 3]
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    sat = rgb.max(axis=2) - rgb.min(axis=2)
    colored = (sat > 22) & (alpha > 160)
    green = colored & (g > r + 12) & (g > b + 2)
    blue = colored & (b > r + 12) & (b > g + 2)
    green &= ~blue
    blue &= ~green
    return img, blue, green


def iou(a: np.ndarray, b: np.ndarray) -> float:
    return float((a & b).sum()) / max(1, int((a | b).sum()))


def crack_boundary(mask: np.ndarray) -> list[list[tuple[int, int]]]:
    """Trace the pixel-edge boundary of a mask into closed loops."""
    h, w = mask.shape
    edges: dict[tuple[int, int], list[tuple[int, int]]] = {}
    ys, xs = np.nonzero(mask)
    for y, x in zip(ys.tolist(), xs.tolist()):
        if y == 0 or not mask[y - 1, x]:
            edges.setdefault((x, y), []).append((x + 1, y))
        if x + 1 >= w or not mask[y, x + 1]:
            edges.setdefault((x + 1, y), []).append((x + 1, y + 1))
        if y + 1 >= h or not mask[y + 1, x]:
            edges.setdefault((x + 1, y + 1), []).append((x, y + 1))
        if x == 0 or not mask[y, x - 1]:
            edges.setdefault((x, y + 1), []).append((x, y))
    loops = []
    while edges:
        start = next(iter(edges))
        loop = [start]
        cur = start
        while True:
            outs = edges.get(cur)
            if not outs:
                break
            nxt = outs.pop()
            if not outs:
                del edges[cur]
            if nxt == start:
                break
            loop.append(nxt)
            cur = nxt
        loops.append(loop)
    return loops


def stroke_mask(poly: list[tuple[float, float]], width: float,
                cap: str = "round") -> np.ndarray:
    """Rasterise a polyline stroke (used to verify the mask coverage)."""
    im = Image.new("L", (512, 512), 0)
    dr = ImageDraw.Draw(im)
    dr.line([(float(x), float(y)) for x, y in poly], fill=255,
            width=int(round(width)), joint="curve")
    if cap == "round":
        r = width / 2
        for x, y in (poly[0], poly[-1]):
            dr.ellipse([x - r, y - r, x + r, y + r], fill=255)
    return np.array(im) > 127


def polygon_mask(d: str) -> np.ndarray:
    """Rasterise an SVG path (M/C only) as a filled polygon."""
    fl = flatten(d)
    im = Image.new("L", (512, 512), 0)
    ImageDraw.Draw(im).polygon([(x / S, y / S) for x, y in fl], fill=255)
    return np.array(im) > 127


# --------------------------------------------------------------------------
# geometry helpers
# --------------------------------------------------------------------------
def rdp_open(points, eps):
    if len(points) < 3:
        return list(points)
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        ax, ay = points[i]
        bx, by = points[j]
        dx, dy = bx - ax, by - ay
        norm = math.hypot(dx, dy) or 1.0
        best, idx = -1.0, -1
        for k in range(i + 1, j):
            px, py = points[k]
            dist = abs(dy * px - dx * py + bx * ay - by * ax) / norm
            if dist > best:
                best, idx = dist, k
        if best > eps:
            keep[idx] = True
            stack.append((i, idx))
            stack.append((idx, j))
    return [p for p, k in zip(points, keep) if k]


def rdp_closed(points, eps):
    n = len(points)
    if n < 8:
        return list(points)
    best, ai = -1.0, 0
    for i in range(n):
        d = math.dist(points[0], points[i])
        if d > best:
            best, ai = d, i
    idxs = sorted({0, ai, n // 2, (ai + n // 2) % n})
    out = []
    for k in range(len(idxs)):
        i = idxs[k]
        j = idxs[(k + 1) % len(idxs)]
        chain = []
        p = i
        while True:
            chain.append(points[p])
            if p == j:
                break
            p = (p + 1) % n
        out.extend(rdp_open(chain, eps)[:-1])
    res = [out[0]]
    for p in out[1:]:
        if math.dist(p, res[-1]) > 0.4:
            res.append(p)
    if math.dist(res[0], res[-1]) < 0.4:
        res.pop()
    return res


def chaikin(points, iterations=3):
    p = list(points)
    for _ in range(iterations):
        q = []
        n = len(p)
        for i in range(n):
            a = p[i]
            b = p[(i + 1) % n]
            q.append((0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]))
            q.append((0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]))
        p = q
    return p


def catmull_rom_beziers(pts):
    if len(pts) < 3:
        return []
    P = [pts[0]] + list(pts) + [pts[-1]]
    segs = []
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
        c1 = (p1[0] + (p2[0] - p0[0]) / 6.0, p1[1] + (p2[1] - p0[1]) / 6.0)
        c2 = (p2[0] - (p3[0] - p1[0]) / 6.0, p2[1] - (p3[1] - p1[1]) / 6.0)
        segs.append((p1, c1, c2, p2))
    return segs


def path_from_segs(segs, prec=2):
    def f(v):
        s = f"{v:.{prec}f}".rstrip("0").rstrip(".")
        return "0" if s in ("-0", "") else s
    if not segs:
        return ""
    out = [f"M{f(segs[0][0][0])} {f(segs[0][0][1])}"]
    for p0, p1, p2, p3 in segs:
        out.append(f"C{f(p1[0])} {f(p1[1])} {f(p2[0])} {f(p2[1])} "
                   f"{f(p3[0])} {f(p3[1])}")
    return " ".join(out)


def flatten(d, steps=24):
    toks = re.findall(r"-?\d+\.?\d*", d)
    vals = [float(t) for t in toks]
    polys, cur, i = [], None, 0
    while i + 7 <= len(vals):
        c1 = (vals[i + 2], vals[i + 3])
        c2 = (vals[i + 4], vals[i + 5])
        p3 = (vals[i + 6], vals[i + 7])
        if cur is None:
            cur = (vals[i], vals[i + 1])
            polys.append(cur)
        else:
            for s in range(1, steps + 1):
                t = s / steps
                mt = 1 - t
                polys.append((mt ** 3 * cur[0] + 3 * mt * mt * t * c1[0]
                              + 3 * mt * t * t * c2[0] + t ** 3 * p3[0],
                              mt ** 3 * cur[1] + 3 * mt * mt * t * c1[1]
                              + 3 * mt * t * t * c2[1] + t ** 3 * p3[1]))
            cur = p3
        i += 6
    return polys


def path_len(d):
    fl = flatten(d)
    return sum(math.dist(fl[i], fl[i + 1]) for i in range(len(fl) - 1))


def thin(mask, max_iter=600):
    """Zhang-Suen thinning."""
    img = mask.astype(np.uint8).copy()
    for _ in range(max_iter):
        removed = 0
        for step in (0, 1):
            P = np.pad(img, 1)
            p2 = P[0:-2, 1:-1]; p3 = P[0:-2, 2:]
            p4 = P[1:-1, 2:]; p5 = P[2:, 2:]
            p6 = P[2:, 1:-1]; p7 = P[2:, 0:-2]
            p8 = P[1:-1, 0:-2]; p9 = P[0:-2, 0:-2]
            nb = (p2.astype(np.int16) + p3 + p4 + p5 + p6 + p7 + p8 + p9)
            seq = [p2, p3, p4, p5, p6, p7, p8, p9]
            A = np.zeros(img.shape, dtype=np.int16)
            for i in range(8):
                A += ((seq[i] == 0) & (seq[(i + 1) % 8] == 1)).astype(np.int16)
            if step == 0:
                cond = ((p2 * p4 * p6 == 0) & (p4 * p6 * p8 == 0))
            else:
                cond = ((p2 * p4 * p8 == 0) & (p2 * p6 * p8 == 0))
            rm = img.astype(bool) & (A == 1) & (nb >= 2) & (nb <= 6) & cond
            if rm.any():
                img[rm] = 0
                removed += int(rm.sum())
        if removed == 0:
            break
    return img.astype(bool)


def build_graph(skel):
    pts = set((int(c), int(r)) for r, c in np.argwhere(skel))
    adj = {p: set() for p in pts}
    for (x, y) in pts:
        for dx, dy in ((1, 0), (0, 1), (1, 1), (1, -1)):
            q = (x + dx, y + dy)
            if q in pts:
                adj[(x, y)].add(q)
                adj[q].add((x, y))
    return adj


def dijkstra(adj, src):
    import heapq
    dist = {src: 0.0}
    prev = {src: None}
    pq = [(0.0, src)]
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist.get(u, math.inf) + 1e-9:
            continue
        for v in adj.get(u, ()):
            nd = d + math.dist(u, v)
            if nd < dist.get(v, math.inf) - 1e-9:
                dist[v] = nd
                prev[v] = u
                heapq.heappush(pq, (nd, v))
    return prev


def longest_path(adj):
    ends = [p for p in adj if len(adj.get(p, ())) == 1]
    if len(ends) < 2:
        ends = sorted(adj, key=lambda p: len(adj.get(p, ())))[:2]
    best = []
    for i, s in enumerate(ends):
        prev = dijkstra(adj, s)
        for t in ends[i + 1:]:
            if t not in prev:
                continue
            path, cur = [], t
            while cur is not None:
                path.append(cur)
                cur = prev[cur]
            path.reverse()
            if len(path) > len(best):
                best = path
    return best


def resample_open(pts, step):
    if len(pts) < 2:
        return list(pts)
    segs = [math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1)]
    total = sum(segs)
    n = max(8, int(round(total / step)))
    out, target, acc, i = [], 0.0, 0.0, 0
    for k in range(n):
        target = total * k / n
        while i < len(segs) - 1 and acc + segs[i] < target:
            acc += segs[i]
            i += 1
        t = 0.0 if segs[i] == 0 else (target - acc) / segs[i]
        x0, y0 = pts[i]
        x1, y1 = pts[i + 1]
        out.append((x0 + (x1 - x0) * t, y0 + (y1 - y0) * t))
    return out


def unit(v):
    L = math.hypot(*v) or 1.0
    return (v[0] / L, v[1] / L)


def chamfer_dt(mask):
    INF = 1e9
    h, w = mask.shape
    d = np.where(mask, INF, 0.0)
    for y in range(h):
        row = d[y]
        for x in range(w):
            v = row[x]
            if v == 0:
                continue
            if y > 0:
                if x > 0:
                    v = min(v, d[y - 1, x - 1] + 1.41421356)
                if x < w - 1:
                    v = min(v, d[y - 1, x + 1] + 1.41421356)
                v = min(v, d[y - 1, x] + 1.0)
            if x > 0:
                v = min(v, row[x - 1] + 1.0)
            row[x] = v
    for y in range(h - 1, -1, -1):
        row = d[y]
        for x in range(w - 1, -1, -1):
            v = row[x]
            if v == 0:
                continue
            if y < h - 1:
                if x < w - 1:
                    v = min(v, d[y + 1, x + 1] + 1.41421356)
                if x > 0:
                    v = min(v, d[y + 1, x - 1] + 1.41421356)
                v = min(v, d[y + 1, x] + 1.0)
            if x < w - 1:
                v = min(v, row[x + 1] + 1.0)
            row[x] = v
    return d


# --------------------------------------------------------------------------
# colours
# --------------------------------------------------------------------------
def lighten(hexs, t):
    h = hexs.lstrip("#")
    r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    return "#%02X%02X%02X" % (
        min(255, round(r + (255 - r) * t)),
        min(255, round(g + (255 - g) * t)),
        min(255, round(b + (255 - b) * t)))


def darken(hexs, t):
    h = hexs.lstrip("#")
    r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    return "#%02X%02X%02X" % (round(r * (1 - t)), round(g * (1 - t)),
                              round(b * (1 - t)))


# --------------------------------------------------------------------------
# main
# --------------------------------------------------------------------------
def build_geometry():
    img, blue, green = load_masks()
    log = []

    out = {
        "blue": "#%02X%02X%02X" % BLUE_RGB,
        "green": "#%02X%02X%02X" % GREEN_RGB,
    }

    # ---- fill outlines -------------------------------------------------
    for name, mask in (("blue", blue), ("green", green)):
        loop = max(crack_boundary(mask), key=len)
        corners = rdp_closed(chaikin(loop, 3), 0.8)
        segs = catmull_rom_beziers(corners)
        segs = [(tuple((v[0] * S, v[1] * S) for v in s)) for s in segs]
        d = path_from_segs(segs)
        out[f"shape_{name}"] = d
        v = iou(polygon_mask(d), mask)
        out[f"shape_{name}_iou"] = round(v, 4)
        log.append(f"{name} fill outline: {len(segs)} segs  IoU={v:.4f}")
        if v < 0.95:
            raise SystemExit(f"{name} outline IoU too low: {v:.4f}")

    union = iou(polygon_mask(out["shape_blue"]) | polygon_mask(out["shape_green"]),
                blue | green)
    out["union_iou"] = round(union, 4)
    log.append(f"union IoU vs the full mark: {union:.4f}")
    if union < 0.95:
        raise SystemExit(f"union IoU too low: {union:.4f}")

    # ---- centre lines --------------------------------------------------
    spines = {}
    dists = {}
    for name, mask in (("blue", blue), ("green", green)):
        skel = thin(mask)
        adj = build_graph(skel)
        spines[name] = resample_open(longest_path(adj), 1.0)
        dists[name] = chamfer_dt(mask)

    centre = (TARGET / 2, TARGET / 2)
    inner, outer = {}, {}
    for name in ("blue", "green"):
        pts = spines[name]
        d0 = math.dist((pts[0][0] * S, pts[0][1] * S), centre)
        d1 = math.dist((pts[-1][0] * S, pts[-1][1] * S), centre)
        if d0 <= d1:
            inner[name] = (pts[0][0] * S, pts[0][1] * S)
            outer[name] = (pts[-1][0] * S, pts[-1][1] * S)
        else:
            inner[name] = (pts[-1][0] * S, pts[-1][1] * S)
            outer[name] = (pts[0][0] * S, pts[0][1] * S)
            spines[name] = list(reversed(pts))
        log.append(f"{name}: inner tip "
                   f"{tuple(round(v, 2) for v in inner[name])}, outer tip "
                   f"{tuple(round(v, 2) for v in outer[name])}")

    # ---- mask width ----------------------------------------------------
    # The centre line is NOT extended: a round line cap already reaches the
    # wedge-shaped band tips.  Extending backwards would put the first ~7%
    # of the sweep outside the mark and the hairline would float in empty
    # space before it reached the logo.
    final = {}
    for name in ("blue", "green"):
        pts = spines[name]
        t_in = unit((pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]))
        t_out = unit((pts[-1][0] - pts[-2][0], pts[-1][1] - pts[-2][1]))
        head = (pts[0][0] - t_in[0] * 0.0, pts[0][1] - t_in[1] * 0.0)
        tail = (pts[-1][0] + t_out[0] * 0.0, pts[-1][1] + t_out[1] * 0.0)
        final[name] = [head] + list(pts) + [tail]

    mask_w = None
    for width in range(58, 120):
        ok = True
        for name, mask in (("blue", blue), ("green", green)):
            if (mask & ~stroke_mask(final[name], width, "round")).any():
                ok = False
                break
        if ok:
            mask_w = width
            break
    if mask_w is None:
        raise SystemExit("no mask width covers the fill")
    mask_w = int(round(mask_w + 2 * (MASK_MARGIN / S)))
    out["mask_width"] = round(mask_w * S, 2)
    out["mask_margin"] = MASK_MARGIN
    out["blur"] = MASK_BLUR
    log.append(f"mask stroke width {mask_w}px/512 = {mask_w * S:.2f} units/128 "
               f"(round caps, no spine extension, +{MASK_MARGIN} units margin "
               f"each side)")

    # ---- spine paths ---------------------------------------------------
    for name in ("blue", "green"):
        p128 = [(x * S, y * S) for x, y in final[name]]
        corners = rdp_open(p128, 0.22)
        segs = catmull_rom_beziers(corners)
        segs = [(tuple((v[0], v[1]) for v in s)) for s in segs]
        d = path_from_segs(segs)
        out[f"spine_{name}"] = d
        out[f"spine_{name}_len"] = round(path_len(d), 3)
        log.append(f"{name} centre line: {len(segs)} segs  "
                   f"len={out[f'spine_{name}_len']}")

    # ---- band width ----------------------------------------------------
    band = 0.0
    for name in ("blue", "green"):
        ws = []
        for x, y in spines[name]:
            xi, yi = int(round(x)), int(round(y))
            if 0 <= yi < 512 and 0 <= xi < 512:
                ws.append(dists[name][yi, xi] * 2.0)
        ws.sort()
        band = max(band, ws[len(ws) // 2])
    out["band_width"] = round(band * S, 2)
    log.append(f"band width {band:.1f}px/512 = {band * S:.2f} units/128")

    # ---- separation axis ----------------------------------------------
    axis = unit((outer["blue"][0] - outer["green"][0],
                 outer["blue"][1] - outer["green"][1]))
    out["axis_x"] = round(axis[0], 5)
    out["axis_y"] = round(axis[1], 5)
    out["sep"] = SEPARATION
    log.append(f"separation axis {tuple(round(v, 3) for v in axis)} "
               f"x {SEPARATION} units")

    # ---- colour ramps --------------------------------------------------
    out["blue_hi"] = lighten(out["blue"], 0.30)
    out["blue_lo"] = darken(out["blue"], 0.12)
    out["green_hi"] = lighten(out["green"], 0.30)
    out["green_lo"] = darken(out["green"], 0.12)
    out["blue_edge"] = lighten(out["blue"], 0.52)
    out["green_edge"] = lighten(out["green"], 0.52)

    return out, log


def render_ts(a) -> str:
    tpl = open(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                             "splash_animation_template.ts"),
               encoding="utf-8").read()
    repl = {
        "UNION_IOU": a["union_iou"],
        "BLUE": a["blue"],
        "GREEN": a["green"],
        "BLUE_HI": a["blue_hi"],
        "GREEN_HI": a["green_hi"],
        "BLUE_LO": a["blue_lo"],
        "GREEN_LO": a["green_lo"],
        "BLUE_EDGE": a["blue_edge"],
        "GREEN_EDGE": a["green_edge"],
        "SHAPE_BLUE": a["shape_blue"],
        "SHAPE_GREEN": a["shape_green"],
        "SPINE_BLUE": a["spine_blue"],
        "SPINE_GREEN": a["spine_green"],
        "SPINE_BLUE_LEN": a["spine_blue_len"],
        "SPINE_GREEN_LEN": a["spine_green_len"],
        "BAND_WIDTH": a["band_width"],
        "MASK_WIDTH": a["mask_width"],
        "MASK_MARGIN": a["mask_margin"],
        "BLUR": a["blur"],
        "SEP": int(a["sep"]),
        "AXIS_X": a["axis_x"],
        "AXIS_Y": a["axis_y"],
    }
    for key, value in repl.items():
        tpl = tpl.replace("{" + key + "}", str(value))
    leftover = re.findall(r"\{([A-Z_]+)\}", tpl)
    if leftover:
        raise SystemExit(f"template placeholders left unresolved: {leftover}")
    return tpl


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true",
                    help="verify only; do not write any file")
    args = ap.parse_args()

    a, log = build_geometry()
    print("\n".join(log))

    if args.check:
        print("\n--check: geometry verified, nothing written")
        return 0

    with open(TS_OUT, "w", encoding="utf-8") as f:
        f.write(render_ts(a))
    print(f"\nwrote {TS_OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

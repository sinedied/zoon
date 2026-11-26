"""Shape helpers for OP-Z engine icons: a 120x120 viewBox, one colour, greys through fill-opacity.

Import it from a generator script kept in the session folder:

    import sys; sys.path.insert(0, "<repo>/.agents/skills/opz-engine-docs/scripts")
    from shapes import *
    write("c_knob.svg", "nioh", stack([(None, line((60, 60), (60, 30), 8)), (LG, circle(60, 60, 40))]))

Shapes are skia-pathops Paths, combined with union/inter/diff into flat outlines. Needs skia-pathops==0.9.2.
`python shapes.py out.svg` writes a sample icon.
"""

import math
import sys

import pathops

LG, DG = 0.72, 0.4  # the two greys; None = full ink
LC, LJ = pathops.LineCap, pathops.LineJoin
K = 0.5523  # cubic handle length of a quarter circle


def f(v):
    return f"{v:.1f}".rstrip("0").rstrip(".")


class Pen:
    def __init__(self):
        self.d = []

    def moveTo(self, p):
        self.d.append(f"M{f(p[0])} {f(p[1])}")

    def lineTo(self, p):
        self.d.append(f"L{f(p[0])} {f(p[1])}")

    def qCurveTo(self, *ps):
        # TrueType style: several off-curve points with implied on-curve midpoints
        offs, end = ps[:-1], ps[-1]
        for i, c in enumerate(offs):
            on = end if i == len(offs) - 1 else ((c[0] + offs[i + 1][0]) / 2, (c[1] + offs[i + 1][1]) / 2)
            self.d.append(f"Q{f(c[0])} {f(c[1])} {f(on[0])} {f(on[1])}")

    def curveTo(self, *ps):
        self.d.append("C" + " ".join(f"{f(x)} {f(y)}" for x, y in ps))

    def closePath(self):
        self.d.append("Z")

    def endPath(self):
        pass


def d_of(path):
    pen = Pen()
    path.draw(pen)
    return "".join(pen.d)


# --- shapes -----------------------------------------------------------------------------------------------------------


def rpoly(pts, radii):
    """Closed polygon, each corner rounded by a quadratic of its radius."""
    p, n = pathops.Path(), len(pts)

    def cut(a, b, r):
        t = min(r / math.dist(a, b), 0.5)
        return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)

    for i in range(n):
        cur = pts[i]
        a, b = cut(cur, pts[i - 1], radii[i]), cut(cur, pts[(i + 1) % n], radii[i])
        if i == 0:
            p.moveTo(*a)
        else:
            p.lineTo(*a)
        p.quadTo(cur[0], cur[1], b[0], b[1])
    p.close()
    return p


def poly(pts, r=0):
    """Closed polygon; r: one corner radius or one per corner."""
    return pathops.simplify(rpoly(pts, r if isinstance(r, list) else [r] * len(pts)))


def rect(x0, y0, x1, y1, r=0):
    """r: one radius or [top-left, top-right, bottom-right, bottom-left]."""
    return rpoly([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], r if isinstance(r, list) else [r] * 4)


def circle(cx, cy, r):
    p, k = pathops.Path(), K * r
    p.moveTo(cx + r, cy)
    p.cubicTo(cx + r, cy + k, cx + k, cy + r, cx, cy + r)
    p.cubicTo(cx - k, cy + r, cx - r, cy + k, cx - r, cy)
    p.cubicTo(cx - r, cy - k, cx - k, cy - r, cx, cy - r)
    p.cubicTo(cx + k, cy - r, cx + r, cy - k, cx + r, cy)
    p.close()
    return p


def ell(cx, cy, rx, ry, deg=0, a0=0, a1=360, n=180):
    """Points along an ellipse rotated by deg, from angle a0 to a1: an arc to stroke() or poly()."""
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    out = []
    for i in range(n + 1):
        t = math.radians(a0 + (a1 - a0) * i / n)
        x, y = rx * math.cos(t), ry * math.sin(t)
        out.append((cx + c * x - s * y, cy + s * x + c * y))
    return out


def ellipse(cx, cy, rx, ry, deg=0):
    return poly(ell(cx, cy, rx, ry, deg)[:-1])


def stroke(pts, w, cap=LC.ROUND_CAP, join=LJ.ROUND_JOIN, closed=False):
    """A polyline of width w as a filled outline."""
    p = pathops.Path()
    p.moveTo(*pts[0])
    for q in pts[1:]:
        p.lineTo(*q)
    if closed:
        p.close()
    p.stroke(w, cap, join, 4)
    p.convertConicsToQuads()
    return pathops.simplify(p)


def line(a, b, w):
    return stroke([a, b], w)


# --- booleans and transforms -----------------------------------------------------------------------------------------


def union(*ps):
    out = ps[0]
    for q in ps[1:]:
        out = pathops.op(out, q, pathops.PathOp.UNION)
    return out


def inter(a, b):
    return pathops.op(a, b, pathops.PathOp.INTERSECTION)


def diff(a, b):
    return pathops.op(a, b, pathops.PathOp.DIFFERENCE)


def xf(path, deg=0, s=1, cx=60, cy=60, dx=0, dy=0):
    """Rotates by deg and scales by s about (cx, cy), then moves by (dx, dy). Strokes scale too: redraw them at
    their width instead of scaling when the icon's line widths must match."""
    a = math.radians(deg)
    c, si = math.cos(a) * s, math.sin(a) * s
    return path.transform(c, si, -si, c, cx - c * cx + si * cy + dx, cy - si * cx - c * cy + dy)


def grow(path, g):
    """The outline pushed out by g on every side."""
    q = pathops.Path()
    q.addPath(path)
    q.stroke(2 * g, LC.ROUND_CAP, LJ.ROUND_JOIN, 4)
    q.convertConicsToQuads()
    return union(path, pathops.simplify(q))


def stack(layers, gap=2.6):
    """Layers front to back as (opacity, path). Each is cut by everything in front of it plus a gap, so no two
    shades overlap (overlapping translucent paths add up into darker seams). Returns them back to front."""
    out, front = [], None
    for o, p in layers:
        out.append((o, p if front is None else diff(p, grow(front, gap))))
        front = p if front is None else union(front, p)
    return out[::-1]


# --- output -----------------------------------------------------------------------------------------------------------


def write(out, title, layers):
    """Writes (opacity, path) layers, back to front, as an icon SVG; prints its path and size."""
    body = "".join(f'<path{"" if o is None else f" fill-opacity=\"{o}\""} d="{d_of(p)}"/>' for o, p in layers)
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><title>{title}</title>{body}</svg>\n'
    with open(out, "w") as fh:
        fh.write(svg)
    size = len(svg.encode())
    print(out, size, "bytes")
    if size > 16384:
        print(f"{out}: over the 16 KB limit", file=sys.stderr)


if __name__ == "__main__":
    # A knob: a light ring, a full-ink pointer and centre, a dark scale of ticks behind.
    ticks = union(*(xf(line((60, 8), (60, 14), 3), a) for a in range(-135, 136, 45)))
    knob = stack([(None, union(line((60, 60), (60, 26), 8), circle(60, 60, 9))), (LG, circle(60, 60, 38)), (DG, ticks)])
    write(sys.argv[1] if len(sys.argv) > 1 else "shapes-demo.svg", "demo", knob)

# (v361) Writes the website's FIG 0.5 (the body in layers): python3 scripts/landing/bodyfig.py out.svg, then paste it into web/index.html.
"""The body in layers, in the website's line style (FIG 0.5): skin, muscles, skeleton and organs drawn front-on, each
on a see-through sheet turned into the iso view, that slide apart along the depth line and back together."""
import math

def smooth(pts, closed=False):
    """Catmull-Rom through the points, as cubic Bezier commands."""
    P = pts[:] if not closed else pts[-1:] + pts + pts[:2]
    if not closed: P = [pts[0]] + pts + [pts[-1]]
    d = f"M{P[1][0]:.1f} {P[1][1]:.1f}"
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
        c1 = (p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6)
        c2 = (p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6)
        d += f" C{c1[0]:.1f} {c1[1]:.1f} {c2[0]:.1f} {c2[1]:.1f} {p2[0]:.1f} {p2[1]:.1f}"
    return d + (" Z" if closed else "")

def mirror(pts): return [(-x, y) for x, y in pts]

# the body, front on: x across (0 the middle), y down from the top of the head (about 124 tall)
R = [(4, 19), (13, 22), (20, 26), (23, 36), (25, 50), (27, 64), (28.5, 74), (27, 79), (24, 77), (23.5, 66), (21, 52), (18, 40),
     (16.5, 50), (15.5, 59), (17, 68), (15.5, 84), (14, 100), (13, 117), (16, 123), (7, 123), (7.5, 112), (7, 96), (4.5, 76), (0, 71)]
outline_pts = R + mirror(R[::-1])[1:]
SKIN = [smooth(outline_pts[:-1], closed=True), "M0 1 a9 9.5 0 1 1 -0.01 0"]

MUSCLE = [
    SKIN[0], SKIN[1],
    "M2 28 C8 25 15 26 18 31 C15 37 8 38 2 36", "M-2 28 C-8 25 -15 26 -18 31 C-15 37 -8 38 -2 36",   # chest
    "M0 38 L0 64", "M-6 42 L6 42 M-6.5 48 L6.5 48 M-6.5 54 L6.5 54",                                    # stomach
    "M14 24 C19 25 22 29 22 35", "M-14 24 C-19 25 -22 29 -22 35",                                      # shoulders
    "M21 38 C23.5 44 24 50 23 54", "M-21 38 C-23.5 44 -24 50 -23 54",                                  # upper arms
    "M8 74 C12 82 13 90 11 99", "M-8 74 C-12 82 -13 90 -11 99", "M4 78 C6 88 7 94 7.5 99", "M-4 78 C-6 88 -7 94 -7.5 99",  # thighs
    "M11 103 C13 108 13 112 12 116", "M-11 103 C-13 108 -13 112 -12 116",                              # calves
]
def ribs():
    out = []
    for i, (y, w) in enumerate([(27, 11), (31, 13), (35, 13.5), (39, 13), (43, 11)]):
        out.append(f"M1 {y} C{w*0.6:.1f} {y-1.5} {w:.1f} {y+1} {w-1:.1f} {y+4}")
        out.append(f"M-1 {y} C{-w*0.6:.1f} {y-1.5} {-w:.1f} {y+1} {-(w-1):.1f} {y+4}")
    return out
SKELETON = [
    "M0 2 a7.5 8 0 1 1 -0.01 0", "M-4.5 14 C-3 18 3 18 4.5 14",  # skull, jaw
    "M0 18 L0 66",                                                                       # spine
    "M1.5 22 L17 24.5", "M-1.5 22 L-17 24.5",                                            # collarbones
    "M0 25 L0 41",                                                                       # breastbone
    *ribs(),
    "M-13 62 C-10 70 -4 71 0 69 C4 71 10 70 13 62 C9 64 4 64 0 66 C-4 64 -9 64 -13 62",  # hips
    "M19 27 L23.5 51", "M-19 27 L-23.5 51",                                              # upper arm bones
    "M23.5 53 L26 74 M24.5 53 L27.5 73", "M-23.5 53 L-26 74 M-24.5 53 L-27.5 73",        # forearm bones
    "M9 69 L10.5 98", "M-9 69 L-10.5 98",                                                # thigh bones
    "M10.5 101 L11.5 120 M12 101 L13 119", "M-10.5 101 L-11.5 120 M-12 101 L-13 119",    # shin bones
    "M10 99 a1.6 1.6 0 1 0 0.01 0 M-10 99 a1.6 1.6 0 1 0 0.01 0",                        # knees
]
ORGANS = [
    "M0 1.5 a8 8.5 0 1 1 -0.01 0", "M-5.5 7 C-3.5 4 -1.5 9 0.5 6 C2.5 3 4 8 6 6.5 M-6 11 C-3 9 0 13 3 10.5",  # brain
    "M2 24 C10 21 16 30 15.5 46 C11 48.5 5.5 46.5 2.5 43.5 C4 38 3 30 2 24 Z",                       # left lung (the viewer's right)
    "M-2 24 C-10 21 -16 30 -15.5 46 C-11 48.5 -5.5 46.5 -2.5 43.5 C-4 38 -3 30 -2 24 Z",             # right lung
    "M0 34 C0.5 30.5 6.5 30.5 6.5 35 C6.5 39.5 3 42.5 0.5 45 C-2 42 -4.5 39 -4 35.5 C-3.5 32 -0.5 32 0 34 Z",  # heart, a little to the body's left
    "M-15 47.5 C-9 45 1 46 3.5 49 C1 54 -8 55.5 -15 52.5 Z",                                         # liver, on the body's right
    "M4.5 47 C10 45 14.5 48.5 13 54 C11.5 58 6.5 57.5 5 54 C6 52 5.5 49 4.5 47 Z",                   # stomach
    "M-11 61 C-11 57.5 11 57.5 11 61 L11 70 C11 73 -11 73 -11 70 Z",                                 # large intestine, a frame
    "M-7 62.5 C-3 60.5 3 64.5 7 62.5 M-7 66 C-3 64 3 68 7 66 M-7 69.5 C-3 67.5 3 71.5 7 69.5",       # small intestine, its coils
    "M-3 75 C-3 72.5 3 72.5 3 75 C3 77.5 -3 77.5 -3 75 Z",                                           # bladder
]
LAYERS = [SKIN, MUSCLE, SKELETON, ORGANS]   # front (skin) to back (organs)

# the sheet a layer is drawn on, and the turn into the iso view: across goes down-right, down stays down
SHEET = "M-32 -6 L32 -6 L32 128 L-32 128 Z"
S = 0.72                                         # body scale in the figure
ISO = f"matrix({0.866*S:.3f} {0.5*S:.3f} 0 {S:.3f} 0 0)"
STEP = (-31.0, 18.0)                             # one layer nearer you: down and to the left, along the depth line

def fig(dur=7):
    n = len(LAYERS)
    # where each sheet's middle goes, apart: the skin (nearest you) lowest and left, the organs furthest, up and right
    # the whole group is centred in the 240 x 180 figure
    sx, sy = 0.866 * S * 32, 0.5 * S * 32         # half the sheet's width across, and the rise across it
    w = 2 * sx + (n - 1) * -STEP[0]; h = (134 * S + 2 * sy) + (n - 1) * STEP[1]
    x0 = 120 - w / 2 + sx + (n - 1) * -STEP[0]     # the back sheet's middle x
    y0 = 90 - h / 2 + sy + 6 * S                   # its top
    parts = []
    for i, paths in enumerate(LAYERS[::-1]):     # back first, so the front is drawn on top
        k = n - 1 - i                            # 0 = front (skin)
        a = (x0 + STEP[0] * (n - 1 - k), y0 + STEP[1] * (n - 1 - k))
        mid = (x0 + STEP[0] * (n - 1) / 2, y0 + STEP[1] * (n - 1) / 2)
        t = (mid[0] + (k - 1.5) * 1.2, mid[1] - (k - 1.5) * 0.7)   # together: one body, the layers a hair apart
        anim = (f'<animateTransform attributeName="transform" type="translate" dur="{dur}s" begin="-1.2s" repeatCount="indefinite" '
                f'values="{t[0]:.1f} {t[1]:.1f};{t[0]:.1f} {t[1]:.1f};{a[0]:.1f} {a[1]:.1f};{t[0]:.1f} {t[1]:.1f}" '
                f'keyTimes="0;.06;.52;1" calcMode="spline" keySplines="0 0 1 1;.3 0 .7 1;.3 0 .7 1"/>')
        ghost = "" if k in (0, 1) else "".join(f'<path class="ln faint" pathLength="1" vector-effect="non-scaling-stroke" d="{d}"/>' for d in SKIN)  # the body's outline, faint, on the inner sheets
        body = ghost + "".join(f'<path class="ln{" faint" if (k == 1 and j < 2) else ""}" pathLength="1" vector-effect="non-scaling-stroke" d="{d}"/>' for j, d in enumerate(paths))
        sheet = f'<path class="ln sheet" pathLength="1" vector-effect="non-scaling-stroke" d="{SHEET}"/>'
        parts.append(f'<g transform="translate({t[0]:.1f} {t[1]:.1f})">{anim}<g transform="{ISO}">{sheet}{body}</g></g>')
    return '<svg viewBox="0 0 240 180" aria-hidden="true">' + "".join(parts) + "</svg>"

if __name__ == "__main__":
    import sys
    open(sys.argv[1], "w").write(fig())

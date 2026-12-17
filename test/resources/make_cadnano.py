"""Write a small square-lattice cadnano v2 design with two scaffolds, insertions and a skip.

Each scaffold is a 2-helix hairpin (bases 8-55) held by two crossover staples.
Scaffold A (helices 0-1) has a 2-nt insertion, a 1-nt insertion and a skip;
scaffold B (helices 2-3) has a 1-nt insertion. Regression design for #123/#131.
"""
import json, sys

L, START, END, MID = 64, 8, 55, 31
EMPTY = [-1, -1, -1, -1]

def helix(num, row, col):
    return {"num": num, "row": row, "col": col,
            "scaf": [EMPTY[:] for _ in range(L)], "stap": [EMPTY[:] for _ in range(L)],
            "loop": [0] * L, "skip": [0] * L,
            "stap_colors": [], "scafLoop": [], "stapLoop": []}

def route(hs, kind, path):
    """path: list of (helix, idx) in 5'->3' order."""
    for k, (h, i) in enumerate(path):
        prev = path[k - 1] if k > 0 else (-1, -1)
        nxt = path[k + 1] if k < len(path) - 1 else (-1, -1)
        hs[h][kind][i] = [prev[0], prev[1], nxt[0], nxt[1]]

def up(h, a, b): return [(h, i) for i in range(a, b + 1)]
def down(h, a, b): return [(h, i) for i in range(a, b - 1, -1)]

def hairpin(hs, e, o):
    # e is even (scaffold runs left->right), o is odd (scaffold runs right->left)
    route(hs, "scaf", up(e, START, END) + down(o, END, START))
    route(hs, "stap", up(o, START, MID) + down(e, MID, START))
    route(hs, "stap", down(e, END, MID + 1) + up(o, MID + 1, END))
    hs[e]["stap_colors"] = [[END, 0x1700E2]]
    hs[o]["stap_colors"] = [[START, 0xF74308]]

hs = {0: helix(0, 0, 0), 1: helix(1, 0, 1), 2: helix(2, 1, 1), 3: helix(3, 1, 0)}
hairpin(hs, 0, 1)
hairpin(hs, 2, 3)
if "plain" not in sys.argv:
    hs[0]["loop"][20] = 2
    hs[1]["loop"][40] = 1
    hs[0]["skip"][44] = -1
    hs[2]["loop"][24] = 1

json.dump({"name": "two_scaffolds_insertions.json", "vstrands": [hs[k] for k in sorted(hs)]},
          open(sys.argv[1], "w"))

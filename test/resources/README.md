# Test structures

Regression inputs for previously reported import bugs. Drag them into oxView.

## cadnano import (#123, #131)

`cadnano_two_scaffolds_insertions.json` is a square-lattice cadnano design with two
scaffolds. Each is a 2-helix hairpin held by two staples. Scaffold A (98 nt) has a
2-nt and a 1-nt insertion plus a skip; scaffold B (97 nt) has a 1-nt insertion.
`make_cadnano.py` regenerates it (`python make_cadnano.py out.json [plain]`; `plain`
leaves out the insertions and skip).

Import it with the cadnano importer (square lattice), once with a random scaffold
sequence and once with a pasted one. Expected: all 390 paired nucleotides are
complementary, on both scaffolds and across the insertions. Before the fix, about
150 of them were mismatched.

## Topology / configuration mismatch (#7)

All based on the tetrahedron example (240 nucleotides).

| Load together | Expected |
|---|---|
| `mismatch.top` + `mismatch_too_long.dat` (245 particles) | Alert that the configuration has 245 particles but the topology has 240; nothing loaded |
| `mismatch.top` + `mismatch_too_short.dat` (235 particles) | Same alert with 235; nothing loaded |
| `mismatch_truncated.top` (header says 240, lists 239) + any `.dat` | Alert that the header declares 240 particles but the file lists 239; nothing loaded |

Dropping a mismatched `.dat` onto a structure that is already loaded should leave that
structure untouched.

## Backward oxView file (#87)

`backward_tacoxdna.oxview` is the `plain` cadnano design above converted by the
unfixed Python tacoxDNA (`cadnano_oxDNA.py ... sq -o`), whose oxView writer swaps the
3' and 5' neighbours. Every strand loads with reversed polarity. Expected: a
warning that the strand directions look reversed. Before the fix, the structure
loaded silently and forces exported from it did not match tacoxDNA's own `.top`.

## Trajectory read from a URL

`DNA_duplex_trajectory.dat` is `DNA_duplex_newtop.dat` (load it with
`DNA_duplex_newtop.top`) as a 5-frame trajectory: frame *i* has `t = i * 1000` and
the duplex moved 0.5 along x per frame. `test/launcher.spec.js` and
`test/url_loading.spec.js` load it through `?file=` URLs.
`DNA_duplex_trajectory.zst` is the same trajectory as an oxDNA compressed trajectory
(`OXD` header, then one zstd frame per configuration).

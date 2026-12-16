/**
 * extends BasicElement with nucleotide properties.  This mostly involves any function that takes orientation into account.
 * This also specifies the visual structure of a nucleotide.
 */

abstract class Nucleotide extends BasicElement {

    pair: Nucleotide | null;

    constructor(id: number, strand: Strand) {
        super(id, strand);
    };

    calcPositionsFromConfLine(l: string[]) {
        //extract position
        let p = new THREE.Vector3(
            parseFloat(l[0]),
            parseFloat(l[1]),
            parseFloat(l[2])
        );

        // extract axis vector a1 (backbone vector) and a3 (stacking vector) 
        let a1 = new THREE.Vector3(
            parseFloat(l[3]),
            parseFloat(l[4]),
            parseFloat(l[5])
        );
        let a3 = new THREE.Vector3(
            parseFloat(l[6]),
            parseFloat(l[7]),
            parseFloat(l[8])
        );
        this.calcPositions(p, a1, a3)
    };

    calcPositions(p: THREE.Vector3, a1: THREE.Vector3, a3: THREE.Vector3) {
        
        let sys = this.getSystem(),
            sid = this.sid;
        if (this.dummySys !== null) {
            sys = this.dummySys;
        }
        // a2 is the negative cross product of a1 and a3
        let a2 = a1.clone().cross(a3).multiplyScalar(-1).normalize();
        
        // compute backbone position
        let bb = this.calcBBPos(p, a1, a2, a3);

        // compute nucleoside cm
        let ns = new THREE.Vector3(
            p.x + 0.34 * a1.x,
            p.y + 0.34 * a1.y,
            p.z + 0.34 * a1.z
        )

        // compute nucleoside rotation
        const baseRotation = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0),a3);

        //compute connector position
        const con = bb.clone().add(ns).divideScalar(2);

        // compute connector rotation
        const rotationCon = new THREE.Quaternion().setFromUnitVectors(
            new THREE.Vector3(0, 1, 0),
            con.clone().sub(ns).normalize());
        
        // compute connector length
        let conLen = this.bbnsDist;
        if (a1.length() == 0 && a2.length() == 0) {
                conLen = 0;
        }

        // compute sugar-phosphate positions/rotations, or set them all to 0 if there is no sugar-phosphate.
        let sp: THREE.Vector3, spLen: number, spRotation;
        if (this.n3) {
            let bbLast = this.n3.getInstanceParameter3('bbOffsets');
            sp = bb.clone().add(bbLast).divideScalar(2);
            spLen = bb.distanceTo(bbLast);
            //introduce distance based cutoff of the backbone connectors
            if (spLen>=box.x*.9 ||spLen>=box.y*.9 || spLen>=box.z*.9 ) spLen = 0; 
            spRotation = new THREE.Quaternion().setFromUnitVectors(
                new THREE.Vector3(0, 1, 0), sp.clone().sub(bb).normalize()
            );
        }
        else {
            sp = new THREE.Vector3();
            spLen = 0;
            spRotation = new THREE.Quaternion(0, 0, 0, 0);
        }

        this.handleCircularStrands(sys, sid, bb);

        //fill the instance matrices with data
        sys.fillVec('cmOffsets', 3, sid, p.toArray());
        sys.fillVec('bbOffsets', 3, sid, bb.toArray());
        sys.fillVec('nsOffsets', 3, sid, ns.toArray());
        sys.fillVec('nsRotation', 4, sid, [baseRotation.w, baseRotation.z, baseRotation.y, baseRotation.x]);
        sys.fillVec('conOffsets', 3, sid, con.toArray());
        sys.fillVec('conRotation', 4, sid, [rotationCon.w, rotationCon.z, rotationCon.y, rotationCon.x]);
        sys.fillVec('bbconOffsets', 3, sid, sp.toArray());
        sys.fillVec('bbconRotation', 4, sid, [spRotation.w, spRotation.z, spRotation.y, spRotation.x]);
        sys.fillVec('scales', 3, sid, [1, 1, 1]);
        sys.fillVec('nsScales', 3, sid, [0.7, 0.3, 0.7]);
        sys.fillVec('conScales', 3, sid, [1, conLen, 1]);
        if(spLen == 0) {
            sys.fillVec('bbconScales', 3, sid, [0, 0, 0]);
        } else {
            sys.fillVec('bbconScales', 3, sid, [1, spLen, 1]);
        }
        sys.fillVec('visibility', 3, sid, [1,1,1]);
    };

    translatePosition(amount: THREE.Vector3) {
        let sys = this.getSystem();
        let sid = this.sid;
        if (this.dummySys !== null) {
            sys = this.dummySys;
        }

        sys.bbOffsets[sid * 3] += amount.x;
        sys.bbOffsets[sid * 3 + 1] += amount.y;
        sys.bbOffsets[sid * 3 + 2] += amount.z;

        sys.nsOffsets[sid * 3] += amount.x;
        sys.nsOffsets[sid * 3 + 1] += amount.y;
        sys.nsOffsets[sid * 3 + 2] += amount.z;

        sys.conOffsets[sid * 3] += amount.x;
        sys.conOffsets[sid * 3 + 1] += amount.y;
        sys.conOffsets[sid * 3 + 2] += amount.z;

        sys.bbconOffsets[sid * 3] += amount.x;
        sys.bbconOffsets[sid * 3 + 1] += amount.y;
        sys.bbconOffsets[sid * 3 + 2] += amount.z;

        sys.cmOffsets[sid * 3] += amount.x;
        sys.cmOffsets[sid * 3 + 1] += amount.y;
        sys.cmOffsets[sid * 3 + 2] += amount.z;
    }

    //different in DNA and RNA
    calcBBPos(p: THREE.Vector3, a1: THREE.Vector3, a2: THREE.Vector3, a3: THREE.Vector3): THREE.Vector3 {
        return p.clone();
    };

    updateColor() {
        let sys = this.getSystem(),
            sid = this.sid;
        if (this.dummySys !== null) {
            sys = this.dummySys;
        }
        let color: THREE.Color;
        switch (view.coloringMode.get()) {
            case "Strand": color = backboneColors[(Math.abs(this.strand.id) + this.getSystem().id) % backboneColors.length]; break;
            case "System": color = backboneColors[this.getSystem().id % backboneColors.length]; break;
            case "Cluster":
                if(!this.clusterId || this.clusterId < 0) {
                    color = new THREE.Color(0xE60A0A);
                } else {
                    color = backboneColors[this.clusterId % backboneColors.length];
                } 
                break;
            case "Overlay": 
                if (sys.lutCols[sid]) {
                    color = sys.lutCols[sid];
                }
                else {
                    color = GREY;
                }
                break;
            case "Custom":
                if (!this.color) {
                    // Use overlay color if overlay is loaded, otherwise color gray
                    if(sys.lutCols[sid]) {
                        color = sys.lutCols[sid];
                    } else {
                        color = GREY;
                    }
                } else {
                    color = this.color;
                }
                break;
        }
        if (selectedBases.has(this)) {
            color = color.clone().lerp(selectionColor, 0.6).multiplyScalar(2);
        }

        sys.fillVec('bbColors', 3, sid, [color.r, color.g, color.b]);
    }

    elemToColor(elem: number | string): THREE.Color {
        elem = { "A": 0, "G": 1, "C": 2, "T": 3, "U": 3 }[elem];
        if (elem ==undefined){
            return GREY
        }
        return nucleosideColors[elem];
    };

    getTypeNumber(): number {
        let c = this.type;
        if (c == 'U') {c = 'T';}
        let i = ['A', 'G', 'C', 'T'].indexOf(c);
        if (i>=0) {
            return i;
        } else {
            return parseInt(c);
        }
    }

    abstract getComplementaryType();

    // Maximum distance between nucleoside centres, and the most parallel a1 vectors may be, for two nucleotides to pair
    static readonly PAIR_CUTOFF = 0.6;
    static readonly PAIR_MAX_A1_DOT = -0.85;

    // Whether the sequence and connectivity allow this nucleotide to pair with e (geometry is checked separately)
    isPairCandidate(e: Nucleotide): boolean {
        const thisType = this.getTypeNumber();
        const otherType = e.getTypeNumber();
        return this.n3 != e && this.n5 != e &&
            thisType != otherType && (
                (thisType + otherType) % 3 == 0 ||
                (this.isRNA && ((e.type == 'G' && this.type == 'U') || (e.type == 'U' && this.type == 'G')))
            );
    }

    // Find this nucleotide's base-pairing partner in its system with a single scan. Building a PairGrid
    // also takes a pass over the system, so for many nucleotides build one PairGrid and query it repeatedly.
    findPair(): Nucleotide {
        let bestCandidate = null;
        let bestDist = Nucleotide.PAIR_CUTOFF;
        const thisPos = this.getInstanceParameter3("nsOffsets");
        const thisA1 = this.getA1();
        this.getSystem().strands.forEach(strand => {
            if (!strand.isNucleicAcid()) return;
            strand.forEach((e: BasicElement) => {
                if (e instanceof Nucleotide && this.isPairCandidate(e)) {
                    const dist = e.getInstanceParameter3("nsOffsets").distanceTo(thisPos);
                    if (dist < bestDist && e.getA1().dot(thisA1) < Nucleotide.PAIR_MAX_A1_DOT) {
                        bestCandidate = e;
                        bestDist = dist;
                    }
                }
            });
        });
        return bestCandidate;
    }

    isPaired() {
        return this.pair? true : false;
    }

    abstract weakPyrimindine(): string;

    typeOptions(type: string) {
        // https://www.megasoftware.net/web_help_7/rh_iupac_single_letter_codes.htm
        const wp = this.weakPyrimindine;
        switch (type) {
            case 'R': return ['A','G']; // Purine
            case 'Y': return ['C', wp()]; // Pyrimindine
            case 'M': return ['A','C'];
            case 'K': return ['G', wp()];
            case 'S': return ['C','G']; // String
            case 'W': return ['A', wp()]; // Weak
            case 'H': return ['A','C', wp()]; // Not G
            case 'B': return ['C','G', wp()]; // Not A
            case 'V': return ['A','C','G']; // Not U/T
            case 'D': return ['A','G', wp()]; // Not C
            case 'N': return ['A','C','G',wp()]; // Ambiguous
            default: return [type];
        }
    }

    setType(type: string) {
        this.type = randomChoice(this.typeOptions(type));
    }

    isNucleotide() {
        return true;
    }

    getA1 () {
        const cm = this.getPos();
        const ns = this.getInstanceParameter3("nsOffsets");
        return ns.clone().sub(cm).divideScalar(0.34).normalize();
    }

    abstract getA2(): THREE.Vector3;
    abstract getA3(): THREE.Vector3;

    abstract extendStrand(len, direction, double);

    toJSON() {
        // Get superclass attributes
        let json = super.toJSON();
        if (this.isPaired()) json['bp'] = this['pair'].id;
        json['class'] = 'nucleotide';
        return json;
    }
};

/**
 * Spatial index of a system's nucleotides for base-pair searches. Nucleotides are bucketed into cells the
 * size of the pairing cutoff, so a query only compares against the 27 surrounding cells instead of the whole
 * system. Positions are read when the grid is built, so build a new grid after the structure has moved.
 */
class PairGrid {
    private nucleotides: Nucleotide[] = [];
    private pos: Float64Array;
    private a1: Float64Array;
    private cells = new Map<string, number[]>();

    constructor(system: System) {
        system.strands.forEach(strand => {
            if (strand.isNucleicAcid()) {
                strand.forEach((e: BasicElement) => { if (e instanceof Nucleotide) this.nucleotides.push(e); });
            }
        });
        // Read positions and orientations once, as getInstanceParameter3 and getA1 allocate
        this.pos = new Float64Array(this.nucleotides.length * 3);
        this.a1 = new Float64Array(this.nucleotides.length * 3);
        this.nucleotides.forEach((e, i) => {
            const p = e.getInstanceParameter3("nsOffsets");
            const a = e.getA1();
            this.pos.set([p.x, p.y, p.z], i * 3);
            this.a1.set([a.x, a.y, a.z], i * 3);
            const key = this.cellKey(PairGrid.cellOf(p.x), PairGrid.cellOf(p.y), PairGrid.cellOf(p.z));
            const cell = this.cells.get(key);
            if (cell) { cell.push(i); } else { this.cells.set(key, [i]); }
        });
    }

    private static cellOf(x: number): number {
        return Math.floor(x / Nucleotide.PAIR_CUTOFF);
    }

    private cellKey(cx: number, cy: number, cz: number): string {
        return `${cx},${cy},${cz}`;
    }

    // The closest nucleotide that e can pair with, or null. Ties go to the one listed first in the system.
    findPair(e: Nucleotide): Nucleotide {
        const p = e.getInstanceParameter3("nsOffsets");
        const a = e.getA1();
        const [cx, cy, cz] = [PairGrid.cellOf(p.x), PairGrid.cellOf(p.y), PairGrid.cellOf(p.z)];
        let best = -1;
        let bestDist = Nucleotide.PAIR_CUTOFF;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
            const cell = this.cells.get(this.cellKey(cx + dx, cy + dy, cz + dz));
            if (!cell) continue;
            for (const j of cell) {
                const dist = Math.hypot(this.pos[j * 3] - p.x, this.pos[j * 3 + 1] - p.y, this.pos[j * 3 + 2] - p.z);
                if ((dist < bestDist || (dist === bestDist && best >= 0 && j < best)) &&
                    a.x * this.a1[j * 3] + a.y * this.a1[j * 3 + 1] + a.z * this.a1[j * 3 + 2] < Nucleotide.PAIR_MAX_A1_DOT &&
                    e.isPairCandidate(this.nucleotides[j])) {
                    best = j;
                    bestDist = dist;
                }
            }
        }
        return best >= 0 ? this.nucleotides[best] : null;
    }
}

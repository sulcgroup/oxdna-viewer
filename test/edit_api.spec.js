// The edit.* console API, function by function.
// Strands are always read 5'->3' by walking end5 -> n3, and every test also checks that the topology is consistent
// (see topology() in helpers.js), that the geometry runs the same way as the topology (polarity), and that pairs are real.
// Tests marked test.fail document a known bug: they assert the correct behaviour and will start "failing" once it is fixed.
const { test, expect, topology, notes, loadFiles, waitForSystems, waitForConfiguration, expectFilledInstancing } = require('./helpers');

const R = 'test/resources/';
const COMPLEMENT = { A: 'T', T: 'A', G: 'C', C: 'G', U: 'A' };
const reverseComplement = (seq, rna = false) => Array.from(seq).reverse().map(c => (rna && c === 'A') ? 'U' : COMPLEMENT[c]).join('');

// Sequences (5'->3') of the strands of one system
async function sequences(page, systemIndex = 0) {
    return (await topology(page)).systems[systemIndex].map(s => s.sequence);
}

// Every strand consistent, no strand running against its geometry, every pair reciprocal, complementary and in place
async function expectHealthyTopology(page) {
    const t = await topology(page);
    t.systems.flat().forEach(s => {
        expect(s.consistent, `strand ${s.sequence} has inconsistent ends or links`).toBe(true);
        if (s.polarity !== null) expect(s.polarity, `strand ${s.sequence} runs against its geometry`).toBeGreaterThan(0);
    });
    expect(t.pairs).toMatchObject({ nonReciprocal: 0, mismatched: 0, tooFar: 0 });
    return t;
}

// Strands built from scratch by oxView must run exactly along their geometry
async function expectStraightPolarity(page, systemIndex = 0) {
    (await topology(page)).systems[systemIndex].forEach(s => {
        if (s.polarity !== null) expect(s.polarity, `polarity of ${s.sequence}`).toBe(1);
    });
}

async function loadDuplex(page) {
    await loadFiles(page, R + 'DNA_duplex_newtop.top', R + 'DNA_duplex_newtop.dat');
    await waitForSystems(page, 1);
    await waitForConfiguration(page);
}

test.describe('edit.createStrand', () => {
    test('single DNA strand, written 5\'->3\'', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTTG'));
        expect(await sequences(app)).toEqual(['ACGTTG']);
        await expectHealthyTopology(app);
        await expectStraightPolarity(app);
        await expectFilledInstancing(app, 6);
    });

    test('DNA duplex: the second strand is the reverse complement and every base is paired', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('GGCATC', true));
        expect(await sequences(app)).toEqual(['GGCATC', reverseComplement('GGCATC')]);
        const t = await expectHealthyTopology(app);
        expect(t.pairs.total).toBe(12);
        await expectStraightPolarity(app);
        await expectFilledInstancing(app, 12);
    });

    test('RNA is inferred from U, and its complement uses U', async ({ app }) => {
        const types = await app.evaluate(() => edit.createStrand('ACGUAG', true).map(e => e.isRNA()));
        expect(types.every(Boolean)).toBe(true);
        expect(await sequences(app)).toEqual(['ACGUAG', reverseComplement('ACGUAG', true)]);
        await expectHealthyTopology(app);
        await expectStraightPolarity(app);
    });

    test('a second strand joins the existing system', async ({ app }) => {
        await app.evaluate(() => { edit.createStrand('AAAA'); edit.createStrand('CCCC', true); });
        expect(await app.evaluate(() => systems.length)).toBe(1);
        expect(await sequences(app)).toEqual(['AAAA', 'CCCC', 'GGGG']);
        await expectHealthyTopology(app);
        await expectStraightPolarity(app);
    });

    test('mixed or wrong U/T is refused', async ({ app }) => {
        const errors = await app.evaluate(() => [['ACGUT'], ['ACGTA', false, true], ['ACGUA', false, false]].map(args => {
            try { edit.createStrand(...args); return 'created'; } catch (e) { return e.message; }
        }));
        expect(errors).toEqual([
            'Sequence cannot contain both U and T',
            'Sequence contains T, but RNA cannot contain T',
            'Sequence contains U, but DNA cannot contain U',
        ]);
        expect(await app.evaluate(() => elements.size)).toBe(0);
    });
});

test.describe('edit.validateSequence', () => {
    test('accepts matching sequences and rejects the rest', async ({ app }) => {
        const results = await app.evaluate(() => [['ACGT', false], ['acgu', true], ['ACGT', true], ['ACGU', false], ['AUT', true], ['', false]].map(([s, rna]) => {
            try { edit.validateSequence(s, rna); return 'ok'; } catch (e) { return 'error'; }
        }));
        expect(results).toEqual(['ok', 'ok', 'error', 'error', 'error', 'ok']);
    });
});

test.describe('edit.extendStrand', () => {
    test('from the 3\' end, the sequence is appended 5\'->3\'', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('AAAA'));
        const added = await app.evaluate(() => edit.extendStrand(systems[0].strands[0].end3, 'CGT').map(e => e.type).join(''));
        expect(added).toBe('CGT');
        expect(await sequences(app)).toEqual(['AAAACGT']);
        await expectHealthyTopology(app);
        await expectStraightPolarity(app);
        await expectFilledInstancing(app, 7);
    });

    test('from the 5\' end, the typed sequence grows outward from the selected base', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('AAAA'));
        await app.evaluate(() => edit.extendStrand(systems[0].strands[0].end5, 'CGT'));
        // C is next to the selected base, T is the new 5' end
        expect(await sequences(app)).toEqual(['TGCAAAA']);
        await expectHealthyTopology(app);
        await expectStraightPolarity(app);
    });

    test('both ends of a strand loaded from a file', async ({ app }) => {
        await loadDuplex(app);
        await app.evaluate(() => edit.extendStrand(systems[0].strands[0].end3, 'GG'));
        await app.evaluate(() => edit.extendStrand(systems[0].strands[0].end5, 'TC'));
        expect(await sequences(app)).toEqual(['CT' + 'CTTTGCATATG' + 'GG', 'CATATGCAAAG']);
        await expectHealthyTopology(app);
        await expectStraightPolarity(app);
        await expectFilledInstancing(app, 26);
    });

    test('a monomer without an open end is refused', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('AAAA'));
        expect(await app.evaluate(() => edit.extendStrand(systems[0].strands[0].getMonomers()[1], 'GG') === undefined)).toBe(true);
        expect(await notes(app)).toContain('Please select a monomer that has an open neighbor');
        expect(await sequences(app)).toEqual(['AAAA']);
    });

    test('U is refused when extending DNA', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('AAAA'));
        expect(await app.evaluate(() => { try { edit.extendStrand(systems[0].strands[0].end3, 'GU'); return 'extended'; } catch (e) { return e.message; } }))
            .toBe('Sequence contains U, but DNA cannot contain U');
        expect(await sequences(app)).toEqual(['AAAA']);
    });
});

test.describe('edit.extendDuplex', () => {
    test('from the 3\' end of a created duplex', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC', true));
        await app.evaluate(() => edit.extendDuplex(systems[0].strands[0].end3, 'GGA'));
        expect(await sequences(app)).toEqual(['ACGTAC' + 'GGA', 'TCC' + 'GTACGT']);
        const t = await expectHealthyTopology(app);
        expect(t.pairs.total).toBe(18);
        await expectStraightPolarity(app);
    });

    test('from the 5\' end, the typed sequence grows outward from the selected base', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC', true));
        await app.evaluate(() => edit.extendDuplex(systems[0].strands[0].end5, 'TTC'));
        expect(await sequences(app)).toEqual(['CTT' + 'ACGTAC', 'GTACGT' + 'AAG']);
        const t = await expectHealthyTopology(app);
        expect(t.pairs.total).toBe(18);
        await expectStraightPolarity(app);
    });

    test('both ends of a duplex loaded from a file', async ({ app }) => {
        await loadDuplex(app);
        await app.evaluate(() => findBasepairs());
        await app.evaluate(() => edit.extendDuplex(systems[0].strands[0].end3, 'GGA'));
        await app.evaluate(() => edit.extendDuplex(systems[0].strands[0].end5, 'TTC'));
        expect(await sequences(app)).toEqual(['CTT' + 'CTTTGCATATG' + 'GGA', 'TCC' + 'CATATGCAAAG' + 'AAG']);
        const t = await expectHealthyTopology(app);
        expect(t.pairs.total).toBe(34);
        await expectStraightPolarity(app);
        await expectFilledInstancing(app, 34);
    });

    test('on a single strand, a partner is created first', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGT'));
        await app.evaluate(() => edit.extendDuplex(systems[0].strands[0].end3, 'GGA'));
        expect(await sequences(app)).toEqual(['ACGT' + 'GGA', 'TCC' + 'A']);
        const t = await expectHealthyTopology(app);
        expect(t.pairs.total).toBe(8);
        await expectStraightPolarity(app);
    });
});

test.describe('edit.insert', () => {
    test('inserts 3\' of the given monomer, and undo removes it', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC'));
        await app.evaluate(() => edit.insert(systems[0].strands[0].getMonomers()[2], 'TTT'));
        expect(await sequences(app)).toEqual(['ACG' + 'TTT' + 'TAC']);
        await expectHealthyTopology(app);
        await expectStraightPolarity(app);
        await app.evaluate(() => editHistory.undo());
        expect(await sequences(app)).toEqual(['ACGTAC']);
        await expectHealthyTopology(app);
        await app.evaluate(() => editHistory.redo());
        expect(await sequences(app)).toEqual(['ACGTTTTAC']);
        await expectHealthyTopology(app);
    });

    test('is refused at the 3\' end', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC'));
        await app.evaluate(() => edit.insert(systems[0].strands[0].end3, 'GG'));
        expect(await notes(app)).toContain('Cannot insert at the end of a strand, use extend instead');
        expect(await sequences(app)).toEqual(['ACGTAC']);
    });
});

test.describe('edit.skip', () => {
    test('removes a monomer and joins its neighbours; undo and redo', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC'));
        await app.evaluate(() => edit.skip([systems[0].strands[0].getMonomers()[1]]));
        expect(await sequences(app)).toEqual(['AGTAC']);
        await expectHealthyTopology(app);
        await app.evaluate(() => editHistory.undo());
        expect(await sequences(app)).toEqual(['ACGTAC']);
        await expectHealthyTopology(app);
        await app.evaluate(() => editHistory.redo());
        expect(await sequences(app)).toEqual(['AGTAC']);
    });

    test('adjacent monomers; undo', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC'));
        await app.evaluate(() => { const m = systems[0].strands[0].getMonomers(); edit.skip([m[2], m[3]]); });
        expect(await sequences(app)).toEqual(['ACAC']);
        await app.evaluate(() => editHistory.undo());
        expect(await sequences(app)).toEqual(['ACGTAC']);
        await expectHealthyTopology(app);
    });

    test('a strand end leaves the rest of the strand', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC'));
        await app.evaluate(() => edit.skip([systems[0].strands[0].end5]));
        expect(await sequences(app)).toEqual(['CGTAC']);
        await expectHealthyTopology(app);
    });

    // Known bug: the monomer between the two skipped ones is restored as a one-nucleotide strand, and
    // addElements' ligate() guesses the direction to reconnect it from its free ends, which are both free.
    test.fail('two monomers with one between them; undo', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC'));
        await app.evaluate(() => { const m = systems[0].strands[0].getMonomers(); edit.skip([m[1], m[4]]); });
        expect(await sequences(app)).toEqual(['AGTC']);
        await app.evaluate(() => editHistory.undo());
        expect(await sequences(app)).toEqual(['ACGTAC']);
        await expectHealthyTopology(app);
    });
});

test.describe('edit.nick', () => {
    test('cuts 3\' of the given monomer', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC'));
        await app.evaluate(() => edit.nick(systems[0].strands[0].getMonomers()[1]));
        expect(await sequences(app)).toEqual(['AC', 'GTAC']);
        await expectHealthyTopology(app);
        await expectStraightPolarity(app);
    });

    test('does nothing at the 3\' end', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC'));
        await app.evaluate(() => edit.nick(systems[0].strands[0].end3));
        expect(await sequences(app)).toEqual(['ACGTAC']);
    });

    test('opens a circular strand 3\' of the given monomer', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC'));
        await app.evaluate(() => { const s = systems[0].strands[0]; edit.ligate(s.end3, s.end5); });
        expect((await topology(app)).systems[0][0].circular).toBe(true);
        await app.evaluate(() => edit.nick(systems[0].strands[0].getMonomers()[2]));
        const [strand] = (await topology(app)).systems[0];
        expect(strand).toMatchObject({ sequence: 'TACACG', circular: false, consistent: true });
    });
});

test.describe('edit.ligate and edit.canLigate', () => {
    test('joins a 3\' end to a 5\' end, whichever order they are given in', async ({ app }) => {
        await app.evaluate(() => { edit.createStrand('AAAA'); edit.createStrand('CCCC'); });
        await app.evaluate(() => { const [a, b] = systems[0].strands; edit.ligate(b.end5, a.end3); });
        expect(await sequences(app)).toEqual(['AAAACCCC']);
        await expectHealthyTopology(app);
        await app.evaluate(() => { edit.createStrand('GGGG'); });
        await app.evaluate(() => { const [a, b] = systems[0].strands; edit.ligate(a.end3, b.end5); });
        expect(await sequences(app)).toEqual(['AAAACCCCGGGG']);
        await expectHealthyTopology(app);
    });

    test('refuses monomers that are not a free 3\' and a free 5\' end', async ({ app }) => {
        await app.evaluate(() => { edit.createStrand('AAAA'); edit.createStrand('CCCC'); });
        await app.evaluate(() => { const [a, b] = systems[0].strands; edit.ligate(a.end5, b.end5); });
        await app.evaluate(() => { const [a, b] = systems[0].strands; edit.ligate(a.getMonomers()[1], b.end5); });
        expect(await notes(app)).toEqual([
            "Please select one nucleotide with an available 3' connection and one with an available 5'",
            "Please select one nucleotide with an available 3' connection and one with an available 5'",
        ]);
        expect(await sequences(app)).toEqual(['AAAA', 'CCCC']);
    });

    test('joins strands from different systems', async ({ app }) => {
        await loadDuplex(app);
        await loadFiles(app, R + 'DNA_duplex_oldtop.top', R + 'DNA_duplex_oldtop.dat');
        await waitForSystems(app, 2);
        await waitForConfiguration(app);
        await app.evaluate(() => edit.ligate(systems[0].strands[0].end3, systems[1].strands[0].end5));
        const all = (await topology(app)).systems.flat().map(s => s.sequence).sort();
        expect(all).toEqual(['CATATGCAAAG', 'CATATGCAAAG', 'CTTTGCATATG' + 'CTTTGCATATG']);
        await expectHealthyTopology(app);
    });

    test('refuses to join DNA to protein', async ({ app }) => {
        await loadDuplex(app);
        await loadFiles(app, R + 'mper_gth1.top', R + 'mper_gth1.dat');
        await waitForSystems(app, 2);
        await waitForConfiguration(app);
        expect(await app.evaluate(() => edit.canLigate(systems[0].strands[0].end3, systems[1].strands[0].end5))).toBe(false);
        expect(await app.evaluate(() => edit.canLigate(systems[0].strands[0].end3, systems[0].strands[1].end5))).toBe(true);
        await app.evaluate(() => edit.ligate(systems[0].strands[0].end3, systems[1].strands[0].end5));
        expect(await notes(app)).toContainEqual(expect.stringContaining("Can't ligate a DNA strand to a protein strand"));
        expect((await topology(app)).systems.map(s => s.length)).toEqual([2, 1]);
    });
});

test.describe('edit.deleteElements', () => {
    test('deleting from the middle splits the strand and unpairs the partner', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTACGT', true));
        await app.evaluate(() => edit.deleteElements([systems[0].strands[0].getMonomers()[3]]));
        expect((await sequences(app)).sort()).toEqual(['ACG', 'ACGT', 'ACGTACGT']);
        const t = await expectHealthyTopology(app);
        expect(t.pairs.total).toBe(14);
        expect(await app.evaluate(() => elements.size)).toBe(15);
    });

    test('deleting a whole strand removes it, and deleting everything removes the system', async ({ app }) => {
        await app.evaluate(() => { edit.createStrand('AAAA'); edit.createStrand('CCCC'); });
        await app.evaluate(() => edit.deleteElements(systems[0].strands[0].getMonomers()));
        expect(await sequences(app)).toEqual(['CCCC']);
        await app.evaluate(() => edit.deleteElements([...elements.values()]));
        expect(await app.evaluate(() => [systems.length, elements.size])).toEqual([0, 0]);
    });

    test('delete and undo (the Delete key) restores a single monomer', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC', true));
        await app.evaluate(() => editHistory.do(new RevertableDeletion([systems[0].strands[0].getMonomers()[1]])));
        await app.evaluate(() => editHistory.undo());
        expect((await sequences(app)).sort()).toEqual(['ACGTAC', 'GTACGT']);
        const t = await expectHealthyTopology(app);
        expect(t.pairs.total).toBe(12);
    });

    // Known bug: same cause as the skip undo above; the monomer left between the two deleted ones is reconnected backwards
    test.fail('delete and undo (the Delete key) of two monomers with one between them', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC'));
        await app.evaluate(() => { const m = systems[0].strands[0].getMonomers(); editHistory.do(new RevertableDeletion([m[1], m[3]])); });
        expect(await sequences(app)).toEqual(['A', 'G', 'AC']);
        await app.evaluate(() => editHistory.undo());
        expect(await sequences(app)).toEqual(['ACGTAC']);
        await expectHealthyTopology(app);
    });
});

test.describe('edit.addElements and edit.addElementsAt', () => {
    test('a deleted strand comes back with its ids and pairs', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC', true));
        const result = await app.evaluate(() => {
            const victims = systems[0].strands[0].getMonomers();
            const ids = victims.map(e => e.id);
            const copies = victims.map(e => new InstanceCopy(e));
            edit.deleteElements(victims);
            const added = edit.addElements(copies);
            return { sameIds: added.map(e => e.id).join() === ids.join() };
        });
        expect(result.sameIds).toBe(true);
        expect((await sequences(app)).sort()).toEqual(['ACGTAC', 'GTACGT']);
        const t = await expectHealthyTopology(app);
        expect(t.pairs.total).toBe(12);
        await expectStraightPolarity(app);
    });

    test('a pasted copy is a new strand centred at the given position, unpaired', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC', true));
        const centre = await app.evaluate(() => {
            const copies = systems[0].strands[0].getMonomers().map(e => new InstanceCopy(e));
            const added = edit.addElementsAt(copies, new THREE.Vector3(5, -3, 2));
            const c = new THREE.Vector3();
            added.forEach(e => c.add(e.getPos()));
            return c.divideScalar(added.length).toArray();
        });
        centre.forEach((v, i) => expect(v).toBeCloseTo([5, -3, 2][i], 4));
        expect(await sequences(app)).toEqual(['ACGTAC', 'GTACGT', 'ACGTAC']);
        const t = await expectHealthyTopology(app);
        expect(t.pairs.total).toBe(12);
        await expectStraightPolarity(app);
    });
});

test.describe('edit.getSequence and edit.setSequence', () => {
    test('read and write part of a strand 5\'->3\'', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC'));
        expect(await app.evaluate(() => edit.getSequence(new Set(systems[0].strands[0].getMonomers().slice(1, 4))))).toBe('CGT');
        await app.evaluate(() => edit.setSequence(new Set(systems[0].strands[0].getMonomers().slice(1, 4)), 'TTG'));
        expect(await sequences(app)).toEqual(['ATTGAC']);
    });

    test('setting a duplex strand\'s sequence can update its partner', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC', true));
        await app.evaluate(() => edit.setSequence(new Set(systems[0].strands[0].getMonomers()), 'GGATTC', true));
        expect(await sequences(app)).toEqual(['GGATTC', reverseComplement('GGATTC')]);
        await expectHealthyTopology(app);
    });

    test('without updating the partner, the pairs become mismatches', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGTAC', true));
        await app.evaluate(() => edit.setSequence(new Set(systems[0].strands[0].getMonomers()), 'GGATTC'));
        expect(await sequences(app)).toEqual(['GGATTC', reverseComplement('ACGTAC')]);
    });
});

test.describe('edit.createBP', () => {
    test('creates a complementary partner where findPair finds it; undoable', async ({ app }) => {
        await app.evaluate(() => edit.createStrand('ACGT'));
        const result = await app.evaluate(() => {
            const e = systems[0].strands[0].getMonomers()[1];
            const partner = edit.createBP(e, true);
            return { type: partner.type, found: e.findPair() === partner, again: edit.createBP(e) === undefined };
        });
        expect(result).toEqual({ type: 'G', found: true, again: true });
        expect(await notes(app)).toContain('Element already has a base pair');
        const t = await expectHealthyTopology(app);
        expect(t.pairs.total).toBe(2);
        await app.evaluate(() => editHistory.undo());
        expect(await sequences(app)).toEqual(['ACGT']);
        expect((await topology(app)).pairs.total).toBe(0);
    });
});

test.describe('edit.interconnectDuplex3p and edit.interconnectDuplex5p', () => {
    test('3\' ends are extended into a connecting duplex', async ({ app }) => {
        await app.evaluate(() => { edit.createStrand('AAAAAA'); edit.createStrand('CCCCCC'); });
        await app.evaluate(() => { const [a, b] = systems[0].strands; edit.interconnectDuplex3p(a, b, 'GGTT'); });
        expect((await sequences(app)).sort()).toEqual(['AAAAAA' + reverseComplement('GGTT'), 'CCCCCC' + 'GGTT']);
        const t = await expectHealthyTopology(app);
        expect(t.pairs.total).toBe(8);
    });

    test('5\' ends are extended into a connecting duplex', async ({ app }) => {
        await app.evaluate(() => { edit.createStrand('AAAAAA'); edit.createStrand('CCCCCC'); });
        await app.evaluate(() => { const [a, b] = systems[0].strands; edit.interconnectDuplex5p(a, b, 'GGTT'); });
        expect((await sequences(app)).sort()).toEqual([reverseComplement('GGTT') + 'CCCCCC', 'GGTT' + 'AAAAAA']);
        const t = await expectHealthyTopology(app);
        expect(t.pairs.total).toBe(8);
    });
});

test.describe('edit.move_to', () => {
    test('moves a group rigidly so its first element lands on the target', async ({ app }) => {
        await app.evaluate(() => { edit.createStrand('ACGT'); edit.createStrand('GGGG'); });
        const result = await app.evaluate(() => {
            const [a, b] = systems[0].strands;
            const moving = b.getMonomers();
            const before = moving.map(e => e.getPos());
            edit.move_to(a.end5, moving);
            return {
                distance: moving[0].getPos().distanceTo(a.end5.getPos()),
                rigid: moving.every((e, i) => Math.abs(e.getPos().distanceTo(moving[0].getPos()) - before[i].distanceTo(before[0])) < 1e-4),
            };
        });
        expect(result.distance).toBeCloseTo(0, 5);
        expect(result.rigid).toBe(true);
    });
});

test.describe('edit.discretizeMass and edit.discretizeDensity', () => {
    test('discretizeMass replaces particles by one sphere per occupied cell, at the cell\'s centre of mass', async ({ app }) => {
        await loadDuplex(app);
        const result = await app.evaluate(() => {
            const elems = [...elements.values()];
            const { elems: spheres, indx } = edit.discretizeMass(elems, 10);
            const offsets = spheres.map((s, i) => {
                const c = new THREE.Vector3();
                indx[i].forEach(j => c.add(elems[j].getPos()));
                return s.getPos().distanceTo(c.divideScalar(indx[i].length));
            });
            return {
                totalMass: spheres.reduce((sum, s) => sum + s.mass, 0),
                massMatchesCell: spheres.every((s, i) => s.mass === indx[i].length),
                everyParticleOnce: indx.flat().sort((a, b) => a - b).join() === elems.map((_, i) => i).join(),
                maxOffset: Math.max(...offsets),
            };
        });
        expect(result).toMatchObject({ totalMass: 22, massMatchesCell: true, everyParticleOnce: true });
        expect(result.maxOffset).toBeLessThan(1e-4);
    });

    // Known bug: never returns, even for 22 nucleotides (see the notes on the review of this function)
    test.fixme('discretizeDensity returns', async ({ app }) => {
        await loadDuplex(app);
        const n = await app.evaluate(() => edit.discretizeDensity([...elements.values()], 0.2, 10).elems.length);
        expect(n).toBeGreaterThan(0);
    });
});

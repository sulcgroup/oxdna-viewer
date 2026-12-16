// Structural edits through the edit API (ported from the original Mocha suite, test/test.edit.js)
const { test, expect } = require('./helpers');

const SEQ = 'ACTGCCTAAGCCTAAG';
const COMPLEMENT = { A: 'T', G: 'C', C: 'G', T: 'A' };
const COMPLEMENT_SEQ = Array.from(SEQ).map(c => COMPLEMENT[c]).reverse().join('');

// Lengths, sequences and whether each strand has proper ends, for every strand of the first system
async function strands(page) {
    return page.evaluate(() => systems[0].strands.map(s => ({
        length: s.getLength(),
        sequence: s.getSequence(),
        circular: s.isCircular(),
        properEnds: !!s.end3 && !!s.end5 && !s.end3.n3 && !s.end5.n5,
    })));
}

test.describe('Editing', () => {
    test('create strand', async ({ app }) => {
        await app.evaluate(seq => edit.createStrand(seq), SEQ);
        expect(await app.evaluate(() => systems.length)).toBe(1);
        expect(await app.evaluate(() => elements.size)).toBe(SEQ.length);
        expect(await strands(app)).toEqual([{ length: SEQ.length, sequence: SEQ, circular: false, properEnds: true }]);
    });

    test('create duplex', async ({ app }) => {
        await app.evaluate(seq => edit.createStrand(seq, true), SEQ);
        expect(await app.evaluate(() => systems.length)).toBe(1);
        expect(await app.evaluate(() => elements.size)).toBe(2 * SEQ.length);
        expect(await strands(app)).toEqual([
            { length: SEQ.length, sequence: SEQ, circular: false, properEnds: true },
            { length: SEQ.length, sequence: COMPLEMENT_SEQ, circular: false, properEnds: true },
        ]);
    });

    test('circular strands', async ({ app }) => {
        await app.evaluate(seq => edit.createStrand(seq), SEQ);
        expect((await strands(app))[0].circular).toBe(false);

        await test.step('ligating the ends makes the strand circular', async () => {
            await app.evaluate(() => { const s = systems[0].strands[0]; edit.ligate(s.end3, s.end5); });
            expect((await strands(app))[0].circular).toBe(true);
        });
        await test.step('nicking it opens it again', async () => {
            await app.evaluate(() => edit.nick(systems[0].strands[0].end5));
            expect(await strands(app)).toEqual([{ length: SEQ.length, sequence: expect.any(String), circular: false, properEnds: true }]);
        });
    });

    test('ligation', async ({ app }) => {
        await app.evaluate(seq => edit.createStrand(seq, true), SEQ);
        expect(await app.evaluate(() => systems[0].strands.length)).toBe(2);
        await app.evaluate(() => { const [a, b] = systems[0].strands; edit.ligate(a.end3, b.end5); });
        expect(await strands(app)).toEqual([
            { length: 2 * SEQ.length, sequence: SEQ + COMPLEMENT_SEQ, circular: false, properEnds: true },
        ]);
    });

    test('nicking', async ({ app }) => {
        await app.evaluate(seq => edit.createStrand(seq), SEQ);
        await app.evaluate(() => {
            const monomers = systems[0].strands[0].getMonomers();
            edit.nick(monomers[Math.round(monomers.length / 2) - 1]);
        });
        const half = Math.round(SEQ.length / 2);
        const result = await strands(app);
        expect(result.length).toBe(2);
        expect(result[1].sequence).toBe(SEQ.substr(half));
        expect(result[0].sequence).toBe(SEQ.substr(0, half));
        result.forEach(s => expect(s.properEnds).toBe(true));
    });

    test('deleting every element empties the scene', async ({ app }) => {
        await app.evaluate(seq => edit.createStrand(seq, true), SEQ);
        await app.evaluate(() => edit.deleteElements([...elements.values()]));
        expect(await app.evaluate(() => elements.size)).toBe(0);
    });
});

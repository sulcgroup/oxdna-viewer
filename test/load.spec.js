// Every supported way of loading a structure must create a system, fill the elements map and fill the instancing arrays
const { test, expect, loadFiles, waitForSystems, waitForConfiguration, expectFilledInstancing } = require('./helpers');

const R = 'test/resources/';
const TETRA = 'examples/2-free-form_design_example-tetrahedron/';

// Each strand's sequence and positions, read 5'->3'
async function strandsFiveToThree(page) {
    return page.evaluate(() => systems[0].strands.map(strand => {
        const monomers = [];
        for (let e = strand.end5; e; e = e.n3) monomers.push(e);
        return {
            sequence: monomers.map(e => e.type).join(''),
            positions: monomers.map(e => e.getPos().toArray().map(v => +v.toFixed(4))),
        };
    }));
}

test.describe('Loading structures', () => {
    test('DNA duplex, new topology format', async ({ app }) => {
        await loadFiles(app, R + 'DNA_duplex_newtop.top', R + 'DNA_duplex_newtop.dat');
        await waitForSystems(app, 1);
        await waitForConfiguration(app);
        expect(await app.evaluate(() => elements.size)).toBe(22);
        await expectFilledInstancing(app, 22);
        const strands = await strandsFiveToThree(app);
        expect(strands.map(s => s.sequence)).toEqual(['CTTTGCATATG', 'CATATGCAAAG']);
    });

    test('DNA duplex, old topology format', async ({ app }) => {
        await loadFiles(app, R + 'DNA_duplex_oldtop.top', R + 'DNA_duplex_oldtop.dat');
        await waitForSystems(app, 1);
        await waitForConfiguration(app);
        expect(await app.evaluate(() => elements.size)).toBe(22);
        await expectFilledInstancing(app, 22);
    });

    test('old and new topology formats give the same duplex', async ({ browser }) => {
        const read = async (top, dat) => {
            const page = await browser.newPage();
            await page.goto('index.html');
            await page.waitForFunction(() => typeof api !== 'undefined' && document.readyState === 'complete');
            await loadFiles(page, top, dat);
            await waitForSystems(page, 1);
            await waitForConfiguration(page);
            const strands = await strandsFiveToThree(page);
            await page.close();
            return strands;
        };
        const oldFormat = await read(R + 'DNA_duplex_oldtop.top', R + 'DNA_duplex_oldtop.dat');
        const newFormat = await read(R + 'DNA_duplex_newtop.top', R + 'DNA_duplex_newtop.dat');
        expect(oldFormat).toEqual(newFormat);
    });

    test('peptide with an ANM network', async ({ app }) => {
        await loadFiles(app, R + 'mper_gth1.top', R + 'mper_gth1.dat', R + 'mper_gth1.par');
        await waitForSystems(app, 1);
        await waitForConfiguration(app);
        expect(await app.evaluate(() => elements.size)).toBe(52);
        expect(await app.evaluate(() => [...elements.values()].every(e => e.isAminoAcid()))).toBe(true);
        await expectFilledInstancing(app, 52);
        expect(await app.evaluate(() => systems[0].strands[0].getSequence())).toBe('NEQELLELDKWASLWNWFNITNWLWYIKLFIMIVGYKRWIILGLNKIVRMYS');
        // The .par file becomes a network on the system
        expect(await app.evaluate(() => networks.length)).toBe(1);
    });

    test('DNA tetrahedron, old topology format', async ({ app }) => {
        await loadFiles(app, TETRA + 'tetra.top', TETRA + 'tetra.dat');
        await waitForSystems(app, 1);
        await waitForConfiguration(app);
        expect(await app.evaluate(() => elements.size)).toBe(240);
        await expectFilledInstancing(app, 240);
    });

    test('.oxview file', async ({ app }) => {
        await loadFiles(app, TETRA + 'tetra.oxview');
        await waitForSystems(app, 1);
        const count = await app.evaluate(() => elements.size);
        expect(count).toBeGreaterThan(0);
        await expectFilledInstancing(app, count);
    });

    test('topology and configuration loaded separately', async ({ app }) => {
        await loadFiles(app, TETRA + 'tetra.top');
        await app.waitForFunction(() => systems.length === 1);
        await loadFiles(app, TETRA + 'tetra.dat');
        await waitForSystems(app, 1);
        await waitForConfiguration(app);
        await expectFilledInstancing(app, 240);
    });
});

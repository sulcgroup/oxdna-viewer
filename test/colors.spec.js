// Selection and color toggles must update the instancing arrays and flag the GPU attributes for upload
const { test, expect, loadFiles, waitForSystems, waitForConfiguration } = require('./helpers');

const R = 'test/resources/';

async function loadDuplexAndPeptide(page) {
    await loadFiles(page, R + 'DNA_duplex_newtop.top', R + 'DNA_duplex_newtop.dat');
    await waitForSystems(page, 1);
    await waitForConfiguration(page);
    await loadFiles(page, R + 'mper_gth1.top', R + 'mper_gth1.dat');
    await waitForSystems(page, 2);
    await waitForConfiguration(page);
}

// Snapshot of every element's colors and scale, from the system arrays and from the GPU attributes
async function snapshot(page) {
    return page.evaluate(() => {
        const vec = (array, sid) => Array.from(array.slice(sid * 3, sid * 3 + 3));
        const out = {};
        elements.forEach((e, id) => {
            const sys = e.getSystem();
            out[id] = {
                bb: vec(sys.bbColors, e.sid), ns: vec(sys.nsColors, e.sid), scale: vec(sys.scales, e.sid),
                bbGpu: vec(sys.backbone.geometry.attributes.instanceColor.array, e.sid),
                nsGpu: vec(sys.nucleoside.geometry.attributes.instanceColor.array, e.sid),
            };
        });
        return out;
    });
}

// Upload counters of each system's color attributes; three.js re-uploads an attribute when its version changes
async function colorVersions(page) {
    return page.evaluate(() => systems.map(s => [s.backbone, s.nucleoside].map(m => m.geometry.attributes.instanceColor.version)));
}

// The color a selected element is drawn with, as the element classes compute it
async function selectedColor(page, rgb) {
    return page.evaluate(rgb => {
        const c = new THREE.Color(...rgb).lerp(selectionColor, 0.6).multiplyScalar(2);
        return [c.r, c.g, c.b];
    }, rgb);
}

const close = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-6);

test.describe('Selection colors', () => {
    test('selecting and deselecting nucleotides and amino acids updates the instancing arrays', async ({ app }) => {
        await loadDuplexAndPeptide(app);
        const before = await snapshot(app);
        const versionsBefore = await colorVersions(app);
        // Two nucleotides from the duplex and two amino acids from the peptide
        const picked = await app.evaluate(() => {
            const ids = [systems[0].strands[0].end5, systems[0].strands[1].end3,
                systems[1].strands[0].end5, systems[1].strands[0].end5.n3].map(e => e.id);
            api.selectElements(ids.map(id => elements.get(id)));
            return ids;
        });
        const selected = await snapshot(app);
        for (const id of Object.keys(before)) {
            const isPicked = picked.includes(Number(id));
            const b = before[id], s = selected[id];
            const isAminoAcid = await app.evaluate(id => elements.get(id).isAminoAcid(), Number(id));
            if (!isPicked) {
                expect(s, `unselected element ${id} must not change`).toEqual(b);
            } else if (isAminoAcid) {
                // Amino acids are drawn by the nucleoside mesh, which shows the selection; they are not enlarged
                expect(close(s.bb, await selectedColor(app, b.bb)), `backbone color of selected ${id}`).toBe(true);
                expect(close(s.ns, await selectedColor(app, b.ns)), `nucleoside color of selected ${id}`).toBe(true);
                expect(s.scale).toEqual(b.scale);
            } else {
                // Nucleotides show the selection on the backbone, which is enlarged
                expect(close(s.bb, await selectedColor(app, b.bb)), `backbone color of selected ${id}`).toBe(true);
                expect(s.ns).toEqual(b.ns);
                expect(s.scale).toEqual([1.2, 1.2, 1.2].map(Math.fround));
            }
            expect(s.bbGpu, `GPU backbone color of ${id}`).toEqual(s.bb);
            expect(s.nsGpu, `GPU nucleoside color of ${id}`).toEqual(s.ns);
        }
        const versionsSelected = await colorVersions(app);
        versionsSelected.flat().forEach((v, i) => expect(v).toBeGreaterThan(versionsBefore.flat()[i]));

        await app.evaluate(() => clearSelection());
        expect(await snapshot(app)).toEqual(before);
        expect(await app.evaluate(() => selectedBases.size)).toBe(0);
        const versionsCleared = await colorVersions(app);
        versionsCleared.flat().forEach((v, i) => expect(v).toBeGreaterThan(versionsSelected.flat()[i]));
    });

    test('toggling a selected element twice restores it', async ({ app }) => {
        await loadDuplexAndPeptide(app);
        const before = await snapshot(app);
        await app.evaluate(() => {
            const e = systems[0].strands[0].end5.n3;
            e.toggle(); updateView(e.getSystem());
            e.toggle(); updateView(e.getSystem());
        });
        expect(await snapshot(app)).toEqual(before);
    });
});

test.describe('Base colors toggle (#73)', () => {
    test('greyed base colors survive selection, for nucleotides and amino acids', async ({ app }) => {
        await loadDuplexAndPeptide(app);
        const original = await snapshot(app);
        const grey = await app.evaluate(() => [GREY.r, GREY.g, GREY.b]);

        await app.evaluate(() => api.toggleBaseColors());
        const greyed = await snapshot(app);
        for (const id of Object.keys(greyed)) {
            expect(close(greyed[id].ns, grey), `nucleoside color of ${id} after toggleBaseColors`).toBe(true);
            expect(greyed[id].nsGpu).toEqual(greyed[id].ns);
        }

        // Selecting then deselecting everything used to bring the amino acid colors back
        await app.evaluate(() => api.selectElements([...elements.values()]));
        await app.evaluate(() => clearSelection());
        expect(await snapshot(app)).toEqual(greyed);

        await app.evaluate(() => api.toggleBaseColors());
        expect(await snapshot(app)).toEqual(original);
    });
});

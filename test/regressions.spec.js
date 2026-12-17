// Regression tests for fixed GitHub issues. Each block names the issue it guards.
const fs = require('fs');
const { test, expect, loadFiles, waitForSystems, waitForConfiguration, waitForNote, notes, expectFilledInstancing, pairStats } = require('./helpers');

const R = 'test/resources/';
const TETRA = 'examples/2-free-form_design_example-tetrahedron/';
const SCAFFOLD = 'ACGTTGCAACGTTGCAGGGGCCCCAAAATTTTACGTACGTACGGATCCTAGGAATTCCGGAACGTTGCAACGTTGCAGGGGCCCCAAAATTTTAACCGG';

// Run the cadnano importer the way the import dialog does
async function importCadnano(page, path, lattice, sequence) {
    await page.evaluate(async ({ path, lattice, sequence }) => {
        document.getElementById('importFromSelect').value = 'cadnano';
        document.getElementById('importCadnanoLatticeSelect').value = lattice;
        document.getElementById('importCadnanoScaffoldSeq').value = sequence;
        const file = new File([await (await fetch(path)).blob()], path.split('/').pop());
        importFiles([file]);
    }, { path, lattice, sequence });
    await waitForSystems(page, 1);
}

// 5'->3' sequences of all strands, longest first
async function sequences(page) {
    return page.evaluate(() => systems[0].strands.map(strand => {
        let sequence = '';
        for (let e = strand.end5; e; e = e.n3) sequence += e.type;
        return sequence;
    }).sort((a, b) => b.length - a.length));
}

test.describe('Topology / configuration mismatch (#7)', () => {
    for (const [dat, count] of [['mismatch_too_long.dat', 245], ['mismatch_too_short.dat', 235]]) {
        test(`refuses a configuration with ${count} particles for a 240-particle topology`, async ({ app }) => {
            await loadFiles(app, R + 'mismatch.top', R + dat);
            await waitForNote(app, `${dat} has ${count} particles but the topology has 240`);
            await app.waitForFunction(() => systems.length === 0);
            expect(await app.evaluate(() => elements.size)).toBe(0);
        });
    }

    test('refuses a topology with fewer particles than its header declares', async ({ app }) => {
        await loadFiles(app, R + 'mismatch_truncated.top', TETRA + 'tetra.dat');
        await waitForNote(app, 'the header declares 240 particles, but the file lists 239');
        expect(await app.evaluate(() => [systems.length, elements.size])).toEqual([0, 0]);
    });

    test('a mismatched configuration dropped onto a loaded structure leaves it untouched', async ({ app }) => {
        await loadFiles(app, R + 'mismatch.top', TETRA + 'tetra.dat');
        await waitForSystems(app, 1);
        await waitForConfiguration(app);
        const positions = await app.evaluate(() => [...elements.values()].map(e => e.getPos().toArray()));
        await loadFiles(app, R + 'mismatch_too_long.dat');
        await waitForNote(app, 'mismatch_too_long.dat has 245 particles but the topology has 240');
        expect(await app.evaluate(() => systems.length)).toBe(1);
        expect(await app.evaluate(() => [...elements.values()].map(e => e.getPos().toArray()))).toEqual(positions);
        await expectFilledInstancing(app, 240);
    });

    test('a topology without a configuration asks for one', async ({ app }) => {
        await loadFiles(app, TETRA + 'tetra.top');
        await waitForNote(app, 'Topology loaded! Please drop a configuration to display.');
    });

    test('a topology loaded with its configuration does not ask for one', async ({ app }) => {
        await loadFiles(app, TETRA + 'tetra.top', TETRA + 'tetra.dat');
        await waitForSystems(app, 1);
        await waitForConfiguration(app);
        expect(await notes(app)).not.toContainEqual(expect.stringContaining('Please drop a configuration'));
    });
});

test.describe('Reversed strand polarity in .oxview files (#87)', () => {
    test('warns about a file written by the old tacoxDNA', async ({ app }) => {
        await loadFiles(app, R + 'backward_tacoxdna.oxview');
        await waitForNote(app, 'The strands in this file run in the wrong direction');
    });

    test('does not warn about a file written by oxView', async ({ app }) => {
        await loadFiles(app, TETRA + 'tetra.oxview');
        await waitForSystems(app, 1);
        expect(await app.evaluate(() => systems[0].hasReversedPolarity())).toBe(false);
        expect(await notes(app)).not.toContainEqual(expect.stringContaining('wrong direction'));
    });
});

test.describe('cadnano import (#123, #131)', () => {
    test('pairs are complementary across insertions and on every scaffold, with a random sequence', async ({ app }) => {
        await importCadnano(app, R + 'cadnano_two_scaffolds_insertions.json', 'sq', '');
        expect((await sequences(app)).map(s => s.length)).toEqual([98, 97, 50, 49, 48, 48]);
        expect(await pairStats(app)).toEqual({ paired: 390, mismatched: 0, nonReciprocal: 0 });
        expect(await notes(app)).not.toContainEqual(expect.stringContaining('wrong direction'));
    });

    test('the given scaffold sequence is used, and its staples are complementary', async ({ app }) => {
        await importCadnano(app, R + 'cadnano_two_scaffolds_insertions.json', 'sq', SCAFFOLD.toLowerCase());
        const [scaffold] = await sequences(app);
        expect(scaffold).toBe(SCAFFOLD.slice(0, scaffold.length));
        expect(await pairStats(app)).toEqual({ paired: 390, mismatched: 0, nonReciprocal: 0 });
    });

    test('an invalid scaffold sequence is refused', async ({ app }) => {
        await app.evaluate(() => {
            document.getElementById('importFromSelect').value = 'cadnano';
            document.getElementById('importCadnanoScaffoldSeq').value = 'ACGTXZ';
            importFiles([new File(['{}'], 'design.json')]);
        });
        await waitForNote(app, 'Scaffold sequence contains invalid characters: X, Z');
        expect(await app.evaluate(() => systems.length)).toBe(0);
    });
});

test.describe('Base-pair search (#132)', () => {
    test('the grid search finds the same pairs as a scan of every nucleotide', async ({ app }) => {
        await importCadnano(app, R + 'cadnano_two_scaffolds_insertions.json', 'sq', '');
        const result = await app.evaluate(() => {
            const nucleotides = [...elements.values()];
            // Reference: each nucleotide's partner from a full scan with the same pairing criteria
            const reference = nucleotides.map(e => e.findPair());
            nucleotides.forEach(e => e.pair = null);
            systems[0].checkedForBasepairs = false;
            findBasepairs();
            const differing = nucleotides.filter((e, i) => (e.pair ?? null) !== (reference[i] ?? null)).length;
            return { differing, paired: nucleotides.filter(e => e.pair).length };
        });
        expect(result).toEqual({ differing: 0, paired: 390 });
        expect(await pairStats(app)).toEqual({ paired: 390, mismatched: 0, nonReciprocal: 0 });
    });

    test('finds the pairs of a 48,000-nucleotide origami quickly', async ({ app }) => {
        // Only the search is tested, and drawing 48k nucleotides with software WebGL takes seconds per frame
        await app.evaluate(() => { renderer.render = () => {}; });
        await loadFiles(app, 'examples/icosahedron/7_icosahedron.json.top', 'examples/icosahedron/7_icosahedron.json.oxdna');
        await waitForSystems(app, 1);
        await waitForConfiguration(app);
        const { ms, stats } = await app.evaluate(() => {
            const t = performance.now();
            findBasepairs();
            const ms = performance.now() - t;
            let paired = 0, nonReciprocal = 0;
            elements.forEach(e => { if (e.pair) { paired++; if (e.pair.pair !== e) nonReciprocal++; } });
            return { ms, stats: { paired, nonReciprocal } };
        });
        expect(stats.paired).toBeGreaterThan(40000);
        expect(stats.nonReciprocal).toBe(0);
        // The old all-against-all search took over 30 s; the grid takes well under 1 s on a laptop
        expect(ms).toBeLessThan(5000);
    });
});

test.describe('Sequence search box', () => {
    test('pressing Enter in an empty search box warns instead of crashing', async ({ app }) => {
        await loadFiles(app, R + 'DNA_duplex_newtop.top', R + 'DNA_duplex_newtop.dat');
        await waitForSystems(app, 1);
        await waitForConfiguration(app);
        await app.evaluate(() => {
            const box = document.getElementById('sequence');
            box.value = '   ';
            box.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', key: 'Enter' }));
        });
        await waitForNote(app, 'Please type a sequence or ID into the box');
        // The console API must cope with empty terms too; an exception here fails the test
        await app.evaluate(() => api.findDomain(['', ' ']));
    });
});

test.describe('Orthographic camera (#40)', () => {
    test('zooming, the transform gizmo and switching back work', async ({ app }) => {
        await loadFiles(app, TETRA + 'tetra.top', TETRA + 'tetra.dat');
        await waitForSystems(app, 1);
        await waitForConfiguration(app);
        // Height of the view at the focus point, which switching cameras must keep
        const viewHeight = () => app.evaluate(() => camera instanceof THREE.OrthographicCamera ?
            (camera.top - camera.bottom) / camera.zoom :
            2 * Math.tan(camera.fov * Math.PI / 360) * camera.position.distanceTo(controls.target));
        const perspectiveHeight = await viewHeight();

        await app.evaluate(() => api.switchCamera());
        expect(await app.evaluate(() => camera instanceof THREE.OrthographicCamera)).toBe(true);
        expect(await app.evaluate(() => transformControls.camera === camera)).toBe(true);
        expect(await viewHeight()).toBeCloseTo(perspectiveHeight, 1);

        // The depth range is fitted to the structure. With the perspective camera's 0.1 to 999999, an orthographic
        // depth buffer can't separate overlapping spheres, and their overlaps jitter on a real GPU.
        const [near, far] = await app.evaluate(() => [camera.near, camera.far]);
        expect(far - near).toBeLessThan(1000);
        const depths = await app.evaluate(() => {
            const dir = camera.getWorldDirection(new THREE.Vector3());
            return [...elements.values()].map(e => e.getPos().sub(camera.position).dot(dir));
        });
        expect(Math.min(...depths)).toBeGreaterThan(near);
        expect(Math.max(...depths)).toBeLessThan(far);

        // The mouse wheel changes the orthographic zoom (moving an orthographic camera does nothing), and the
        // view is redrawn by the app's own update loop, although the camera hasn't moved
        const zoom = await app.evaluate(() => camera.zoom);
        const box = await app.locator('canvas').first().boundingBox();
        await app.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        // Count draws of the main scene only: hovering also renders the picking scene
        await app.evaluate(() => {
            window.__renders = 0;
            const original = renderer.render.bind(renderer);
            renderer.render = (s, c) => { if (s === scene) window.__renders++; return original(s, c); };
        });
        await app.mouse.wheel(0, -500);
        await app.waitForFunction(zoom => camera.zoom > zoom && window.__renders > 0, zoom);

        const orthographicHeight = await viewHeight();
        await app.evaluate(() => api.switchCamera());
        expect(await app.evaluate(() => camera instanceof THREE.PerspectiveCamera)).toBe(true);
        expect(await app.evaluate(() => [camera.near, camera.far])).toEqual([0.1, 999999]);
        expect(await app.evaluate(() => transformControls.camera === camera)).toBe(true);
        expect(await viewHeight()).toBeCloseTo(orthographicHeight, 1);
    });
});

test.describe('Large image export (#119)', () => {
    // Width and height from a PNG's IHDR chunk
    const pngSize = buffer => [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];

    for (const orthographic of [false, true]) {
        test(`saves an image at twice the canvas size (${orthographic ? 'orthographic' : 'perspective'})`, async ({ app }) => {
            await loadFiles(app, TETRA + 'tetra.top', TETRA + 'tetra.dat');
            await waitForSystems(app, 1);
            await waitForConfiguration(app);
            if (orthographic) await app.evaluate(() => api.switchCamera());
            const canvasSize = await app.evaluate(() => [canvas.width, canvas.height]);
            const [download] = await Promise.all([app.waitForEvent('download'), app.evaluate(() => view.saveCanvasImage(2))]);
            expect(download.suggestedFilename()).toBe('canvas.png');
            expect(pngSize(fs.readFileSync(await download.path()))).toEqual(canvasSize.map(v => Math.round(v * 2)));
            // The canvas and camera are left as they were
            expect(await app.evaluate(() => [canvas.width, canvas.height])).toEqual(canvasSize);
            expect(await app.evaluate(() => camera.view === null || !camera.view.enabled)).toBe(true);
        });
    }

    test('refuses a scaling factor larger than browsers can save', async ({ app }) => {
        let downloads = 0;
        app.on('download', () => downloads++);
        await app.evaluate(() => view.saveCanvasImage(40));
        await waitForNote(app, 'is larger than browsers can save');
        expect(downloads).toBe(0);
    });
});

// Files named in the page URL (?file=...). A trajectory is read a piece at a time with HTTP Range
// requests when the server answers them, like a dropped file, and downloaded whole when it doesn't.
// The test server (python -m http.server) may or may not answer Range requests, so the trajectory
// is served by a route that does one or the other. test/launcher.spec.js covers the launcher's server.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const TOP = 'test/resources/DNA_duplex_newtop.top';
const TRAJ = 'test/resources/DNA_duplex_trajectory.dat'; // 5 frames, frame i at t = i * 1000
const TRAJ_BYTES = fs.readFileSync(path.join(__dirname, '..', TRAJ));

// Serve the trajectory, answering Range requests if `ranges`; returns the Range header of each request.
// With `wholeFileAs200`, a range covering the whole file gets the whole file with status 200, as
// Python's http.server does from 3.16.
async function serveTrajectory(page, ranges, { wholeFileAs200 = false } = {}) {
    const requested = [];
    await page.route('**/' + path.basename(TRAJ), route => {
        const range = route.request().headers()['range'];
        requested.push(range);
        const m = /^bytes=(\d+)-(\d+)$/.exec(range || '');
        if (!ranges || !m) return route.fulfill({ status: 200, body: TRAJ_BYTES });
        const start = +m[1], end = Math.min(+m[2] + 1, TRAJ_BYTES.length);
        if (wholeFileAs200 && start === 0 && end === TRAJ_BYTES.length) return route.fulfill({ status: 200, body: TRAJ_BYTES });
        route.fulfill({
            status: 206,
            headers: { 'Content-Range': `bytes ${start}-${end - 1}/${TRAJ_BYTES.length}`, 'Accept-Ranges': 'bytes' },
            body: TRAJ_BYTES.subarray(start, end),
        });
    });
    return requested;
}

async function openWithFiles(page, ...files) {
    const errors = [];
    page.on('pageerror', e => errors.push(e.stack || e.message));
    await page.goto('index.html?' + files.map(f => 'file=' + encodeURIComponent(f)).join('&'));
    // the first frame is shown, and the whole trajectory is indexed
    await page.waitForFunction(() => systems.length === 1 && systems[0].reader && systems[0].reader.time !== undefined
        && systems[0].reader.lookupReader.position_lookup.length === 5);
    return errors;
}

// Show frame idx with the trajectory slider, and wait until it is on screen
async function showFrame(page, idx) {
    await page.evaluate(idx => systems[0].reader.retrieveByIdx(idx), idx);
    await page.waitForFunction(t => systems[0].reader.time === t, idx * 1000);
}

test('a trajectory from a server that answers Range requests is read in pieces, not downloaded', async ({ page }) => {
    const requested = await serveTrajectory(page, true);
    const errors = await openWithFiles(page, TOP, TRAJ);

    expect(await page.evaluate(() => {
        const f = systems[0].reader.datFile;
        return { blob: f instanceof Blob, name: f.name, size: f.size };
    })).toEqual({ blob: false, name: 'DNA_duplex_trajectory.dat', size: TRAJ_BYTES.length });
    expect(await page.evaluate(() => systems[0].reader.time)).toBe(0);

    for (const idx of [4, 2, 0]) await showFrame(page, idx);
    // Frames asked for while one is loading: the last one asked for is shown
    await page.evaluate(() => [1, 3, 2].forEach(i => systems[0].reader.retrieveByIdx(i)));
    await page.waitForFunction(() => systems[0].reader.time === 2000 && !systems[0].reader.lookupReader.busy());
    expect(await page.evaluate(() => systems[0].reader.time)).toBe(2000);

    expect(requested.length).toBeGreaterThan(1);
    expect(requested.filter(r => r === undefined), 'requests for the whole trajectory').toEqual([]);
    expect(errors).toEqual([]);
});

test('a server may answer a range covering the whole trajectory with the whole file', async ({ page }) => {
    const requested = await serveTrajectory(page, true, { wholeFileAs200: true });
    const errors = await openWithFiles(page, TOP, TRAJ);
    expect(await page.evaluate(() => systems[0].reader.datFile instanceof Blob)).toBe(false);
    // the indexing worker asks for one 50 MB chunk, which is the whole file and comes back as a 200
    expect(requested).toContain(`bytes=0-${TRAJ_BYTES.length - 1}`);
    for (const idx of [4, 2]) await showFrame(page, idx);
    expect(errors).toEqual([]);
});

test('a trajectory from a server that ignores Range requests is downloaded whole and still plays', async ({ page }) => {
    await serveTrajectory(page, false);
    const errors = await openWithFiles(page, TOP, TRAJ);

    expect(await page.evaluate(() => systems[0].reader.datFile instanceof File)).toBe(true);
    for (const idx of [3, 1]) await showFrame(page, idx);
    expect(errors).toEqual([]);
});

test('a compressed trajectory from a server that answers Range requests is read in pieces', async ({ page }) => {
    const zst = TRAJ.replace(/\.dat$/, '.zst');
    const bytes = fs.readFileSync(path.join(__dirname, '..', zst));
    const requested = [];
    await page.route('**/' + path.basename(zst), route => {
        const range = route.request().headers()['range'];
        requested.push(range);
        const [, start, last] = /^bytes=(\d+)-(\d+)$/.exec(range).map(Number);
        const end = Math.min(last + 1, bytes.length);
        route.fulfill({ status: 206, headers: { 'Content-Range': `bytes ${start}-${end - 1}/${bytes.length}` }, body: bytes.subarray(start, end) });
    });
    const errors = await openWithFiles(page, TOP, zst);
    expect(await page.evaluate(() => [systems[0].reader.compressed, systems[0].reader.datFile instanceof Blob])).toEqual([true, false]);
    for (const idx of [4, 1]) await showFrame(page, idx);
    expect(requested.length).toBeGreaterThan(1);
    expect(errors).toEqual([]);
});

test('a file that cannot be fetched is reported', async ({ page }) => {
    await page.goto('index.html?file=' + encodeURIComponent('test/resources/no_such_file.top'));
    await page.waitForFunction(() => [...document.querySelectorAll('*')].some(e => e.childElementCount === 0
        && (e.textContent || '').includes('Could not load no_such_file.top (HTTP 404)')));
});

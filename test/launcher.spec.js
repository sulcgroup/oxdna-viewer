// The oxview Python launcher (launcher/), run from the checkout: it serves the repository itself.
// launcher/tests covers the server on its own; this loads a structure through it in a browser.
const { test, expect } = require('@playwright/test');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const ROOT = path.resolve(__dirname, '..');
const PYTHON = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const TETRA = path.join(ROOT, 'examples/2-free-form_design_example-tetrahedron');

function startLauncher(files) {
    const child = spawn(PYTHON, [path.join(ROOT, 'launcher/oxview/cli.py'), '--foreground', '--browser', 'none', ...files], {
        env: { ...process.env, OXVIEW_CLOSE_GRACE: '1', OXVIEW_CONNECT_TIMEOUT: '30' },
    });
    const exited = new Promise(resolve => child.on('exit', code => resolve(code)));
    const url = new Promise((resolve, reject) => {
        readline.createInterface({ input: child.stdout }).once('line', resolve);
        child.on('error', reject);
        child.on('exit', code => reject(new Error(`launcher exited with ${code}`)));
    });
    return { child, url, exited };
}

test('a structure opened with the launcher loads, and the launcher stops when the page closes', async ({ browser }) => {
    // A name with a space, which has to be encoded in the URL
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oxview-'));
    const top = path.join(dir, 'tetra conf.top');
    fs.copyFileSync(path.join(TETRA, 'tetra.top'), top);
    const launcher = startLauncher([top, path.join(TETRA, 'tetra.dat')]);
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(await launcher.url);
        await page.waitForFunction(() => typeof systems !== 'undefined' && systems.length === 1
            && systems[0].reader && systems[0].reader.time !== undefined);
        expect(await page.evaluate(() => [elements.size, systems[0].strands.length])).toEqual([240, 4]);
        expect(errors).toEqual([]);

        await page.close();
        expect(await launcher.exited).toBe(0);
    } finally {
        launcher.child.kill();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a trajectory opened with the launcher is read in pieces with Range requests', async ({ browser }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oxview-'));
    const traj = path.join(dir, 'duplex traj.dat'); // 5 frames, frame i at t = i * 1000
    fs.copyFileSync(path.join(ROOT, 'test/resources/DNA_duplex_trajectory.dat'), traj);
    const launcher = startLauncher([path.join(ROOT, 'test/resources/DNA_duplex_newtop.top'), traj]);
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        const requested = [];
        page.on('request', r => { if (r.url().includes('/files/1/')) requested.push(r.headers()['range']); });
        await page.goto(await launcher.url);
        await page.waitForFunction(() => systems.length === 1 && systems[0].reader && systems[0].reader.time === 0
            && systems[0].reader.lookupReader.position_lookup.length === 5);
        expect(await page.evaluate(() => {
            const f = systems[0].reader.datFile;
            return { blob: f instanceof Blob, name: f.name, size: f.size };
        })).toEqual({ blob: false, name: 'duplex traj.dat', size: fs.statSync(traj).size });

        await page.evaluate(() => systems[0].reader.retrieveByIdx(4));
        await page.waitForFunction(() => systems[0].reader.time === 4000);
        expect(requested.filter(r => r === undefined), 'requests for the whole trajectory').toEqual([]);
        expect(errors).toEqual([]);
    } finally {
        launcher.child.kill();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

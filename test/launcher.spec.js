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

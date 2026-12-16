// Shared fixtures and page helpers for the Playwright tests.
// oxView keeps its state in page globals (systems, elements, api, ...), so tests drive the app
// through page.evaluate and check the model and the instancing arrays rather than pixels.
const base = require('@playwright/test');
const { expect } = base;

// `app` is a page with oxView loaded. Notifications are recorded, and any uncaught page error fails the test.
const test = base.test.extend({
    app: async ({ page }, use) => {
        const pageErrors = [];
        page.on('pageerror', e => pageErrors.push(e));
        await page.goto('index.html');
        await page.waitForFunction(() => typeof api !== 'undefined' && document.readyState === 'complete');
        await page.evaluate(() => {
            window.__notes = [];
            const original = window.notify;
            window.notify = (message, type) => {
                window.__notes.push({ message: String(message), type: type });
                return original(message, type);
            };
        });
        await use(page);
        expect(pageErrors.map(e => e.stack || e.message), 'uncaught errors in the page').toEqual([]);
    },
});

// Load files (paths relative to the repository root) as if they were dropped together on the page
async function loadFiles(page, ...paths) {
    await page.evaluate(async (paths) => {
        const files = await Promise.all(paths.map(async p => {
            const response = await fetch(p);
            if (!response.ok) throw new Error(`could not fetch ${p}`);
            return new File([await response.blob()], p.split('/').pop());
        }));
        await handleFiles(files);
    }, paths);
}

// Wait until a structure is fully loaded: the system exists and every element has been given a position
async function waitForSystems(page, count) {
    await page.waitForFunction(count => systems.length === count &&
        systems.every(s => s.strands.length > 0 && s.backbone !== undefined), count);
    await page.waitForFunction(() => elements.size > 0 && [...elements.values()].every(e => e.getSystem() && e.sid !== undefined));
}

// Wait until every system has read a frame of its configuration (the reader sets the frame's time once it is parsed)
async function waitForConfiguration(page) {
    await page.waitForFunction(() => systems.length > 0 && systems.every(s => s.reader && s.reader.time !== undefined));
}

// Wait for a notification whose text contains `text`, and return it
async function waitForNote(page, text) {
    const handle = await page.waitForFunction(text => window.__notes.find(n => n.message.includes(text)), text);
    return handle.jsonValue();
}

async function notes(page) {
    return page.evaluate(() => window.__notes.map(n => n.message));
}

// Summarise how well a system's instancing arrays (and the GPU attributes built from them) are filled
async function instancingSummary(page, systemIndex = 0) {
    return page.evaluate((systemIndex) => {
        const sys = systems[systemIndex];
        const vec = (array, sid, n = 3) => Array.from(array.slice(sid * n, sid * n + n));
        const same = (a, b) => a.every((v, i) => v === b[i]);
        // The system's arrays behind each mesh's instance attributes. Nucleotides are drawn by both meshes,
        // amino acids only by the nucleoside mesh (their backbone is scaled to 0).
        const meshes = [
            { mesh: sys.backbone, offsets: sys.bbOffsets, colors: sys.bbColors, scales: sys.scales },
            { mesh: sys.nucleoside, offsets: sys.nsOffsets, colors: sys.nsColors, scales: sys.nsScales },
        ];
        const monomers = sys.strands.flatMap(s => s.getMonomers());
        const result = {
            elements: monomers.length, instances: sys.INSTANCES,
            undrawn: 0, uncolored: 0, nonFinite: 0, atOrigin: 0, attributeMismatch: 0,
        };
        monomers.forEach(e => {
            const sid = e.sid;
            const drawn = meshes.filter(m => vec(m.scales, sid).every(v => v !== 0));
            if (drawn.length === 0) result.undrawn++;
            if (drawn.some(m => vec(m.colors, sid).every(v => v === 0))) result.uncolored++;
            const cm = vec(sys.cmOffsets, sid);
            if ([...cm, ...vec(sys.bbOffsets, sid), ...vec(sys.nsOffsets, sid)].some(v => !Number.isFinite(v))) result.nonFinite++;
            if (cm.every(v => v === 0)) result.atOrigin++;
            // What the GPU draws must be the same as the system's arrays
            const attr = (m, name) => vec(m.mesh.geometry.attributes[name].array, sid);
            if (meshes.some(m => !same(vec(m.offsets, sid), attr(m, 'instanceOffset')) ||
                !same(vec(m.colors, sid), attr(m, 'instanceColor')) || !same(vec(m.scales, sid), attr(m, 'instanceScale')))) {
                result.attributeMismatch++;
            }
        });
        return result;
    }, systemIndex);
}

// Expect every element of a system to be drawn: positioned, scaled, colored and mirrored in the GPU attributes
async function expectFilledInstancing(page, expectedElements, systemIndex = 0) {
    const s = await instancingSummary(page, systemIndex);
    expect(s.elements).toBe(expectedElements);
    expect(s.instances).toBeGreaterThanOrEqual(expectedElements);
    expect(s).toMatchObject({ undrawn: 0, uncolored: 0, nonFinite: 0, attributeMismatch: 0 });
    // A real configuration may put one particle at the origin, but not the whole structure
    expect(s.atOrigin).toBeLessThanOrEqual(1);
}

// Count base pairs, and those that break the pairing rules, over all nucleotides
async function pairStats(page) {
    return page.evaluate(() => {
        const complementary = (a, b) => ({ A: 'T', T: 'A', G: 'C', C: 'G', U: 'A' })[a] === b || (a === 'A' && b === 'U');
        let paired = 0, mismatched = 0, nonReciprocal = 0;
        elements.forEach(e => {
            if (!e.pair) return;
            paired++;
            if (!complementary(e.type, e.pair.type)) mismatched++;
            if (e.pair.pair !== e) nonReciprocal++;
        });
        return { paired, mismatched, nonReciprocal };
    });
}

module.exports = { test, expect, loadFiles, waitForSystems, waitForConfiguration, waitForNote, notes, instancingSummary, expectFilledInstancing, pairStats };

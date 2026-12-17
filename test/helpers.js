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
        // The arrays behind each mesh's instance attributes. Nucleotides are drawn by both meshes,
        // amino acids only by the nucleoside mesh (their backbone is scaled to 0).
        // Elements added by an edit keep their data in a temporary system (dummySys) until the scene is saved and reloaded.
        const meshesOf = s => [
            { mesh: s.backbone, offsets: s.bbOffsets, colors: s.bbColors, scales: s.scales },
            { mesh: s.nucleoside, offsets: s.nsOffsets, colors: s.nsColors, scales: s.nsScales },
        ];
        const monomers = sys.strands.flatMap(s => s.getMonomers());
        const result = {
            elements: monomers.length, instances: sys.INSTANCES,
            undrawn: 0, uncolored: 0, nonFinite: 0, atOrigin: 0, attributeMismatch: 0,
        };
        monomers.forEach(e => {
            const sid = e.sid;
            const data = e.dummySys || sys;
            const meshes = meshesOf(data);
            const drawn = meshes.filter(m => vec(m.scales, sid).every(v => v !== 0));
            if (drawn.length === 0) result.undrawn++;
            if (drawn.some(m => vec(m.colors, sid).every(v => v === 0))) result.uncolored++;
            const cm = vec(data.cmOffsets, sid);
            if ([...cm, ...vec(data.bbOffsets, sid), ...vec(data.nsOffsets, sid)].some(v => !Number.isFinite(v))) result.nonFinite++;
            if (cm.every(v => v === 0)) result.atOrigin++;
            // What the GPU draws must be the same as the arrays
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

// Describe every strand and base pair, checking the 5'/3' bookkeeping instead of trusting it:
// - sequence: read by walking from end5 along n3 (5'->3'); getSequence() must agree
// - consistent: end5 has no 5' neighbour, end3 no 3' neighbour (unless circular), every n3/n5 link is mutual,
//   every monomer points back at the strand and is in the elements map, and getLength() matches
// - polarity: mean sign of a3 . (n5 - e) over the strand's steps; oxView's own geometry gives +1, a reversed strand -1
// - pairs: reciprocal, complementary, and close enough and antiparallel enough to be a real pair
async function topology(page) {
    return page.evaluate(() => {
        const complementary = (a, b) => ({ A: 'TU', T: 'A', U: 'AG', G: 'CU', C: 'G' })[a]?.includes(b) ?? false;
        const result = { systems: [], pairs: { total: 0, nonReciprocal: 0, mismatched: 0, tooFar: 0 } };
        systems.forEach(sys => {
            const strands = sys.strands.map(strand => {
                const monomers = [];
                let consistent = !!strand.end5 && !!strand.end3;
                const circular = strand.isCircular();
                if (!circular && (strand.end5?.n5 || strand.end3?.n3)) consistent = false;
                for (let e = strand.end5; e; e = e.n3) {
                    monomers.push(e);
                    if (e.strand !== strand || elements.get(e.id) !== e) consistent = false;
                    if (e.n3 && e.n3.n5 !== e) consistent = false;
                    if (e.n5 && e.n5.n3 !== e) consistent = false;
                    if (e.n3 === strand.end5 || monomers.length > 1e6) break;
                }
                if (!circular && monomers[monomers.length - 1] !== strand.end3) consistent = false;
                const sequence = monomers.map(e => e.type).join('');
                if (strand.getSequence() !== sequence || strand.getLength() !== monomers.length) consistent = false;
                let steps = 0, agreement = 0;
                monomers.forEach(e => {
                    if (!e.n5 || !e.isNucleotide()) return;
                    agreement += Math.sign(e.n5.getPos().sub(e.getPos()).dot(e.getA3()));
                    steps++;
                });
                return { sequence, circular, consistent, polarity: steps ? +(agreement / steps).toFixed(2) : null };
            });
            result.systems.push(strands);
        });
        elements.forEach(e => {
            if (!e.isNucleotide() || !e.pair) return;
            result.pairs.total++;
            if (e.pair.pair !== e) result.pairs.nonReciprocal++;
            if (!complementary(e.type, e.pair.type)) result.pairs.mismatched++;
            const ns = x => x.getInstanceParameter3('nsOffsets');
            if (ns(e).distanceTo(ns(e.pair)) > Nucleotide.PAIR_CUTOFF || e.getA1().dot(e.pair.getA1()) > Nucleotide.PAIR_MAX_A1_DOT) result.pairs.tooFar++;
        });
        return result;
    });
}

module.exports = { topology, test, expect, loadFiles, waitForSystems, waitForConfiguration, waitForNote, notes, instancingSummary, expectFilledInstancing, pairStats };

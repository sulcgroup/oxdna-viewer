// Runs after oxView's own scripts when oxView is packaged with Neutralino (see build.sh).
// It opens the files named on the command line and saves oxView's downloads through a native
// save dialog, since the system web view doesn't save <a download> links itself.
(function () {
    Neutralino.init();

    // NL_ARGS[0] is the binary. Neutralino's own options (and ours) start with --.
    const args = NL_ARGS.slice(1);
    const selfTest = args.includes('--oxview-selftest');
    const paths = args.filter(a => !a.startsWith('--'));

    const baseName = path => path.split(/[\\/]/).pop();
    // In the self-test, report each step and any page error to the terminal
    const trace = message => { if (selfTest) Neutralino.debug.log(`oxview-selftest: ${message}`); };
    if (selfTest) {
        window.addEventListener('error', e => trace(`page error: ${e.message} (${e.filename}:${e.lineno})`));
        window.addEventListener('unhandledrejection', e => trace(`unhandled rejection: ${e.reason && (e.reason.message || e.reason.code) || e.reason}`));
    }

    async function openArgumentFiles() {
        const files = [];
        trace(`connected; opening ${JSON.stringify(paths)} from ${NL_CWD}`);
        for (const path of paths) {
            try {
                const absolute = await Neutralino.filesystem.getAbsolutePath(path);
                const data = await Neutralino.filesystem.readBinaryFile(absolute);
                files.push(new File([data], baseName(absolute)));
            } catch (e) {
                notify(`Could not open ${path}: ${e.message || e.code}`, 'alert');
            }
        }
        trace(`read ${files.map(f => `${f.name} (${f.size} bytes)`).join(', ')}`);
        if (files.length > 0) handleFiles(files);
    }

    // oxView downloads by clicking an <a download> link, often one that isn't in the document,
    // so catch both programmatic clicks and real ones.
    async function saveDownload(href, name) {
        const data = await (await fetch(href)).arrayBuffer();
        const suggested = await Neutralino.filesystem.getJoinedPath(NL_CWD, name);
        const target = selfTest
            ? await Neutralino.filesystem.getJoinedPath(NL_CWD, 'oxview-selftest-' + name)
            : await Neutralino.os.showSaveDialog(`Save ${name}`, { defaultPath: suggested });
        if (!target) return; // cancelled
        await Neutralino.filesystem.writeBinaryFile(target, data);
        notify(`Saved ${target}`);
        return target;
    }
    const nativeClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
        if (!this.hasAttribute('download')) return nativeClick.call(this);
        saveDownload(this.href, this.download || 'download').catch(e => notify(`Could not save: ${e.message || e.code}`, 'alert'));
    };
    document.addEventListener('click', event => {
        const link = event.target instanceof Element && event.target.closest('a[download]');
        if (!link) return;
        event.preventDefault();
        link.click();
    }, true);

    // --oxview-selftest: load the files, save one file without a dialog, report and exit
    async function runSelfTest() {
        const log = trace;
        try {
            const deadline = Date.now() + 60000;
            while (!(systems.length > 0 && elements.size > 0 && systems.every(s => s.reader && s.reader.time !== undefined))) {
                if (Date.now() > deadline) throw new Error('timed out loading');
                await new Promise(r => setTimeout(r, 50));
            }
            const gl = renderer.getContext();
            const info = gl.getExtension('WEBGL_debug_renderer_info');
            log(`loaded ${systems.length} system(s), ${elements.size} elements, ${Math.round(performance.now())} ms after page start`);
            log(`WebGL renderer: ${info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown'}`);
            const saved = await saveDownload(URL.createObjectURL(new Blob(['selftest'])), 'save.txt');
            log(`saved ${saved}`);
            await Neutralino.app.exit(0);
        } catch (e) {
            log(`FAILED ${e.message || e}`);
            await Neutralino.app.exit(1);
        }
    }

    Neutralino.events.on('ready', () => {
        openArgumentFiles().then(() => { if (selfTest) runSelfTest(); });
    });
})();

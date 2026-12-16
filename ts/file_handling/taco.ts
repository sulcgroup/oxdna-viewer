/// <reference path="../typescript_definitions/index.d.ts" />
// helper code for the TACOxDNA importer -----
// Only show options for the selected input format
function toggleInputOpts(value: string) {
    document.getElementById('importCadnanoOpts').hidden = value !== 'cadnano';
    document.getElementById('importRpolyOpts').hidden = value !== 'rpoly';
    document.getElementById('importTiamatOpts').hidden = value !== 'tiamat';
}
// Try to guess format from file ending
function guessInputFormat(files: File[]) {
    let from = document.getElementById('importFromSelect') as HTMLSelectElement;
    for (const f of files) {
        if (f.name.endsWith('.rpoly')) {
            from.value = 'rpoly'; break;
        } else if (f.name.endsWith('.json')) {
            from.value = 'cadnano'; break;
        } else if (f.name.endsWith('.dnajson')) {
            from.value = 'tiamat'; break;
        } else if (f.name.endsWith('.dna')) {
            Metro.infobox.create("<h3>It looks like you are trying to import a tiamat .dna file</h3>Please first open it in Tiamat and export it as .dnajson, which you can then import here.", "alert");
        }
    }
    toggleInputOpts(from.value);
}
// Read a scaffold sequence from a text input, tolerating pasted whitespace and lowercase.
// Returns an empty string for a random sequence, or null if the sequence is invalid.
function readScaffoldSequence(inputId: string): string | null {
    const sequence = (document.getElementById(inputId) as HTMLInputElement).value.replace(/\s+/g, "").toUpperCase();
    const invalid = sequence.match(/[^ACGTU]/g);
    if (invalid) {
        notify(`Scaffold sequence contains invalid characters: ${[...new Set(invalid)].join(", ")}`, "alert");
        return null;
    }
    return sequence;
}
// TacoxDNA importer
function importFiles(files: File[]) {
    let from = (document.getElementById("importFromSelect") as HTMLSelectElement).value;
    let to = 'oxview';
    let opts = {};

    if (from === "cadnano") {
        const sequence = readScaffoldSequence("importCadnanoScaffoldSeq");
        if (sequence === null) {
            return;
        }
        opts = {
            grid: (document.getElementById("importCadnanoLatticeSelect") as HTMLSelectElement).value,
            sequence: sequence,
            default_val: (document.getElementById("importCadnanoDefaultVal") as HTMLSelectElement).value
        };
    } else if (from === "rpoly") {
        const sequence = readScaffoldSequence("importRpolyScaffoldSeq");
        if (sequence === null) {
            return;
        }
        opts = {
            sequence: sequence
        };
    } else if (from === "tiamat") {
        opts = {
            tiamat_version: parseInt((document.getElementById("importTiamatVersion") as HTMLSelectElement).value),
            isDNA: (document.getElementById("importTiamatIsDNA") as HTMLSelectElement).value == "DNA",
            default_val: (document.getElementById("importTiamatDefaultVal") as HTMLSelectElement).value
        };
    }

    const progress = document.getElementById("importProgress");
    progress.hidden = false;

    const cancelButton = document.getElementById("importFileDialogCancel");

    document.body.style.cursor = "wait";

    console.log(`Converting ${[...files].map(f => f.name).join(',')} from ${from} to ${to}.`);
    let readFiles = new Map();
    for (const file of files) {
        const reader = new FileReader();
        reader.onload = function (evt) {
            readFiles.set(file, evt.target.result);
            console.log(`Finished reading ${readFiles.size} of ${files.length} files`);
            if (readFiles.size === files.length) {
                var worker = new Worker('./dist/file_handling/tacoxdna_worker.js');
                let finished = () => {
                    progress.hidden = true;
                    Metro.dialog.close('#importFileDialog');
                    document.body.style.cursor = "auto";
                }
                worker.onmessage = (e: MessageEvent) => {
                    const {result, logs}: {result: string, logs: string[]} = e.data;
                    // The converter silently falls back to a random sequence if the provided one is too short
                    logs.filter(msg => msg.includes("Provided scaffold sequence")).forEach(msg => {
                        notify(`${msg.replace(/^\w+: /, "").trim()} A random sequence was used instead.`, "warning");
                    });
                    parseOxViewString(result);
                    console.log('Conversion finished');
                    finished();
                };
                worker.onerror = (error) => {
                    console.log('Error in conversion');
                    notify(error.message, "alert");
                    finished();
                }
                cancelButton.onclick = () => {
                    worker.terminate();
                    console.log('Conversion aborted');
                    finished();
                }
                worker.postMessage([[...readFiles.values()], from, to, opts]);
            }
        };
        reader.readAsText(file);
    }
}
//-------------------------------

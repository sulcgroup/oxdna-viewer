/// <reference path="../typescript_definitions/index.d.ts" />

// oxDNA zstd-compressed trajectories (ObservableOutput with `compress = true`):
//   [8-byte OXD file header][zstd frame conf 0][zstd frame conf 1]...
// Header: 'O' 'X' 'D' 0x01 (magic + compatibility byte), version, zstd level, 2 reserved bytes.
// Each zstd frame is independently decompressable and holds exactly one plaintext configuration.
const OXD_HEADER_SIZE = 8;
const OXD_SUPPORTED_VERSION = 0x01;

type OxdHeader = {
    version: number;
    level: number;
};

// A file on a server that answers HTTP Range requests (see readFilesFromURLPath). It is read a
// piece at a time, like a dropped file, instead of downloaded whole. Plain data, so it can be
// posted to the indexing worker.
type RemoteFile = {
    name: string;
    size: number;
    type: string;
    url: string;
};

// A file oxView can read: dropped, downloaded, or left on a server
type ByteSource = File | RemoteFile;

// Bytes [start, end) of a file, clamped to its size like Blob.slice. An ArrayBuffer rather than a
// Blob: Chrome caps the memory held by Blobs, and a trajectory's chunks could fill it before they
// are garbage collected.
async function readRange(file: Blob | RemoteFile, start: number, end: number): Promise<ArrayBuffer> {
    if (file instanceof Blob) return file.slice(start, end).arrayBuffer();
    end = Math.min(end, file.size);
    if (end <= start) return new ArrayBuffer(0);
    const response = await fetch(file.url, { headers: { Range: `bytes=${start}-${end - 1}` } });
    // A range covering the whole file may be answered with the whole file (200), as Python's
    // http.server does from 3.16
    const wholeFile = start === 0 && end === file.size;
    if (response.status === 206 || (response.status === 200 && wholeFile)) return response.arrayBuffer();
    response.body?.cancel();
    throw new Error(`the server did not return bytes ${start}-${end - 1} of ${file.name} (HTTP ${response.status})`);
}

// Returns the parsed header if the file starts with the OXD magic, otherwise null.
async function readOxdHeader(file: Blob | RemoteFile): Promise<OxdHeader | null> {
    const bytes = new Uint8Array(await readRange(file, 0, OXD_HEADER_SIZE));
    if (
        bytes.length < OXD_HEADER_SIZE ||
        bytes[0] !== 0x4f || // 'O'
        bytes[1] !== 0x58 || // 'X'
        bytes[2] !== 0x44 || // 'D'
        bytes[3] !== 0x01    // compatibility byte
    ) {
        return null;
    }
    return { version: bytes[4], level: bytes[5] };
}

// Decompress a single zstd frame (one configuration) into text.
function decompressOxdFrame(frame: ArrayBuffer): string {
    const zstdLib = (window as any).fzstd;
    if (!zstdLib || typeof zstdLib.decompress !== "function") {
        throw new Error("zstd decompressor (fzstd) is not loaded");
    }
    const decompressed: Uint8Array = zstdLib.decompress(new Uint8Array(frame));
    return new TextDecoder().decode(decompressed);
}

// Rename this to oxDNA_reader.ts???
class FileChunker{
    file: ByteSource;
    current_chunk : number;
    chunk_size : number;
    constructor(file: ByteSource, chunk_size: number){
        this.file = file;
        this.chunk_size = chunk_size;
        this.current_chunk = -1;
    }
    getNextChunk(): Promise<ArrayBuffer> {
        if(!this.isLast())
            this.current_chunk++;
        return this.getChunk();
    }

    getOffset(){
        return this.current_chunk*this.chunk_size;
    }

    getPrevChunk(): Promise<ArrayBuffer> {
        this.current_chunk--;
        if(this.current_chunk <= 0) this.current_chunk = 0;
        return this.getChunk();
    }

    isLast(){
        if(this.current_chunk * this.chunk_size + this.chunk_size > this.file.size)
            return true;
        return false;
    }
    getChunkAtPos(start: number, size: number): Promise<ArrayBuffer> {
        return readRange(this.file, start, start + size);
    }

    getEstimatedState(position_lookup){ 
        // reads the current position lookup array to 
        // guestimate conf count, and how much confs are left in the file
        let l = position_lookup.length;
        let size = position_lookup[l-1][1]; 
        let confs_in_file = Math.round(this.file.size / size); 
        return [confs_in_file, l];
    }

    private getChunk(): Promise<ArrayBuffer> {
        return this.getChunkAtPos(this.current_chunk * this.chunk_size, this.chunk_size);
    }
}

// Reads one configuration at a time from a trajectory, at the offsets found by the indexing worker
class LookupReader {
    chunker : FileChunker;
    position_lookup = []; // store offset and size
    idx = -1;
    callback : Function;
    size: number;
    promise: Promise<unknown> // settles once the first configuration has been read
    compressed: boolean; // index entries point at OXD zstd frames rather than plaintext
    private loading = false;
    private pendingIdx: number | null = null; // configuration requested while loading
    private firstRead: { resolve: (value: unknown) => void, reject: (reason: unknown) => void };

    constructor(chunker: FileChunker, callback: Function, compressed: boolean) {
        this.chunker = chunker;
        this.callback = callback;
        this.compressed = compressed;
        this.promise = new Promise((resolve, reject) => { this.firstRead = { resolve, reject }; });
    }

    addIndex(offset,size,time){
        this.position_lookup.push(
            [offset,size,time]
        );
    }
    
    indexNotLoaded(idx:number){
        let l = this.position_lookup.length;
        return l == 0 || idx >= l;
    }

    // True while a configuration is being read, from disk or from a server
    busy(): boolean {
        return this.loading;
    }

    async getConf(idx:number){
        if (idx >= this.position_lookup.length) return;
        // One read at a time; a request made meanwhile (say, from dragging the slider) is
        // loaded next, replacing any earlier one that is still waiting
        if (this.loading) {
            this.pendingIdx = idx;
            return;
        }
        const [offset, size] = this.position_lookup[idx];
        let text: string;
        this.loading = true;
        try {
            const bytes = await this.chunker.getChunkAtPos(offset, size);
            text = this.compressed ? decompressOxdFrame(bytes) : new TextDecoder().decode(bytes);
        } catch (e) {
            notify(`Failed to read configuration ${idx}: ${e.message}`, "alert");
            this.firstRead.reject(e);
            return;
        } finally {
            this.loading = false;
        }
        this.size = size;
        this.idx = idx;
        // we need to pass down idx to sync with the DatReader
        this.callback(idx, text.split(/[\n]+/g), size);
        this.firstRead.resolve("success");
        this.loadPending();
    }

    private loadPending() {
        if (this.pendingIdx === null) return;
        const idx = this.pendingIdx;
        this.pendingIdx = null;
        this.getConf(idx);
    }
}

class TrajectoryReader {
    system : System;
    chunker : FileChunker;
    datFile: ByteSource;
    indexingWorker: Worker;
    firstConf = true;
    lookupReader : LookupReader;
    idx = 0;

    // ------------------------------------------------------------------
    // Frame index compatibility accessors
    // ------------------------------------------------------------------
    // Canonical state is `idx`. These getters exist so older codepaths and
    // aux overlay loaders can read the current frame without duplicating state.
    get currentFrame(): number { return this.idx; }   // legacy alias
    get frame(): number { return this.idx; }          // legacy alias

    offset = 0;
    time:number;
    firstRead:boolean=true;
    trajectorySlider :HTMLInputElement;
    indexProgressControls :HTMLDivElement;
    indexProgress :HTMLProgressElement;
    trajControls:HTMLElement;

    compressed: boolean;

    constructor(datFile: ByteSource, system: System, compressed: boolean = false, indexes?:[]){
        this.system = system;
        this.datFile = datFile;
        this.compressed = compressed;
        this.chunker = new FileChunker(datFile, 1024 * 1024 * 50);// we read in chunks of 50 MB
        this.trajectorySlider = <HTMLInputElement>document.getElementById("trajectorySlider");
        this.indexProgressControls = <HTMLDivElement>document.getElementById("trajIndexingProgressControls");
        this.indexProgress=<HTMLProgressElement>document.getElementById("trajIndexingProgress");
        this.trajControls = document.getElementById("trajControls");
        this.lookupReader = new LookupReader(this.chunker, (idx, lines)=>{
                this.idx = idx;
                //try display the retrieved conf
                this.parseConf(lines);
                this.trajectorySlider.setAttribute("value",this.idx.toString());
                // // Apply any frame-synced overlays (e.g., Stress (MPa))
                // (this.system as any)?._applyStressFrame?.(this.idx);
                if(myChart){
                    // hacky way to propagate the line annotation
                    myChart["annotation"].elements['hline'].options.value = this.lookupReader.position_lookup[this.idx][2];
                    myChart.update();
                }
            }, compressed);

        if (indexes) {// use index file
            this.lookupReader.position_lookup=indexes;
            // enable traj control
            this.trajControls.hidden = false;
            //enable video creation during indexing
            let videoControls = <HTMLButtonElement>document.getElementById("videoCreateButton");
            videoControls.disabled = false;
            this.trajectorySlider.setAttribute("max" ,
                (this.lookupReader.position_lookup.length-1).toString()
            );
            let timedisp = document.getElementById("trajTimestep");
            timedisp.hidden = false;
            // set focus to trajectory
            document.getElementById('trajControlsLink').click();
            (<HTMLButtonElement>document.getElementById("hyperSelectorBtnId")).disabled = false;
        }
        else {
            this.indexTrajectory();
        }
    }

    nextConfig(){
        this.idx++; // idx is also set by the callback of the reader
        if(this.idx==this.lookupReader.position_lookup.length)
            document.dispatchEvent(new Event('finalConfig'));
        if(!this.lookupReader.indexNotLoaded(this.idx))
            this.lookupReader.getConf( this.idx );
        //    this.indexingReader.get_next_conf();
        else
            this.idx--;        
    }

    indexTrajectory(){
        const worker = new Worker('./dist/file_handling/read_worker.js');
        this.indexingWorker = worker;
        worker.postMessage({ file: this.datFile, compressed: this.compressed });
        worker.onmessage = (e: MessageEvent) => {
            if ("error" in e.data) {
                notify(`Failed to index ${this.datFile.name}: ${e.data.error}`, "alert");
                worker.terminate();
                return;
            }
            let [indices, last, state] = e.data;
            this.lookupReader.position_lookup=indices;

            if (this.firstRead){
                this.firstRead = false;
                this.lookupReader.getConf(0); // load up first conf
                this.indexProgressControls.hidden=false;
                this.trajControls.hidden = false;
                // set focus to trajectory controls
                document.getElementById('trajControlsLink').click();
            }
            //update progress bar
            this.indexProgress.value=Math.round((state[1]/state[0]) * 100);

            if(last){
            //finish up indexing
                notify("Finished indexing!");
                //dirty hack to handle single conf case
                if(indices.length==1){
                    this.trajectorySlider.hidden=true;
                    this.indexProgressControls.hidden=true;
                    this.trajControls.hidden = true;
                    document.getElementById('fileSectionLink').click();
                    return;
                }
                // and index file saving 
                (<HTMLElement>document.getElementById('downloadIndex')).hidden=false;
                // hide progress bar 
                (<HTMLElement>document.getElementById('trajIndexingProgress')).hidden=true;
                (<HTMLElement>document.getElementById('trajIndexingProgressLabel')).hidden=true;
                //enable orderparameter selector 
                (<HTMLButtonElement>document.getElementById("hyperSelectorBtnId")).disabled = false;

            }
            //update slider
            this.trajectorySlider.setAttribute("max" ,
                    (this.lookupReader.position_lookup.length-1).toString()
            );
        };

    }
    downloadIndexFile(){
         makeTextFile("trajectory.idx", JSON.stringify(this.lookupReader.position_lookup));
    }
    retrieveByIdx(idx){
        //used by the slider to set the conf; if a conf is still loading, this one is loaded next
        this.idx=idx;
        this.lookupReader.getConf(idx);
        this.trajectorySlider.setAttribute("value",this.idx.toString());
        if(myChart){
            // hacky way to propagate the line annotation
            myChart["annotation"].elements['hline'].options.value = this.lookupReader.position_lookup[idx][2];
            myChart.update();
        }
    }

    previousConfig(){
        this.idx--; // ! idx is also set by the callback of the reader
        if (this.idx < 0 ) {
            notify("Can't step past the initial conf!");
            this.idx = 0;
        }
        this.trajectorySlider.setAttribute("value",this.idx.toString());
        this.lookupReader.getConf(this.idx);
    }

    // TODO: Make the frame rate choosable by a HTML element
    // TODO: Make it listen for the 'nextConfigLoaded' event and fire the next conf when either the
    // timeout is config is ready or the timeout is reached, whichever is second.
    playFlag = false;
    intervalId = null;
    playTrajectory(){
        this.playFlag = !this.playFlag;

        if (this.playFlag )
        {
            this.intervalId = setInterval(()=>{
                if(this.idx==this.lookupReader.position_lookup.length-1)
                {
                    this.playFlag = false;
                    clearInterval(this.intervalId);
                    return;
                }
                this.nextConfig();
            }, 100);
        }
        else{
            clearInterval(this.intervalId);
            this.playFlag = false;
        }
       
    }


    parseConf(lines: string[]){
        let system = this.system;
        let numNuc = system.systemLength();  // NEVER call system.systemLength() inside a for loop, it walks the whole system.

        // Each call receives exactly one configuration, so its particle count must match the topology.
        // A trailing empty line is not a particle. oxServe (lines2ele) returns the whole scene into the last system, so it can be longer.
        const numLines = lines.length - 3 - (lines[lines.length - 1].trim() === "" ? 1 : 0);
        if (numLines < numNuc || (numLines > numNuc && !system.lines2ele)) {
            notify(`${this.datFile.name} has ${numLines} particles but the topology has ${numNuc}. The .dat and .top files are incompatible.`, "alert");
            // A system that never had positions is unusable, so take it out of the scene rather than leave it half-loaded
            if (!system.hasConfiguration) {
                this.indexingWorker?.terminate();
                this.trajControls.hidden = true;
                this.indexProgressControls.hidden = true;
                removeSystem(system);
            }
            return
        }

        // Parse time and update time displays
        const time = parseInt(lines[0].split(/\s+/)[2]);
        this.time = time;

        // -------------------------------
        // Publish current frame/time globally (forces + overlays rely on this)
        // -------------------------------
        // current frame is exposed via TrajectoryReader.idx (and legacy getter aliases)

        // global "step" signals (used by time-dependent forces)
        (window as any).currentFrameIndex = this.idx;
        (window as any).currentSimTime = time;

        // If you have frame-synced overlays (e.g., Stress (MPa)), update them here too
        (this.system as any)?._applyStressFrame?.(this.idx);
        confNum += 1
        console.log(confNum, "t =", time);
        
        let timedisp = document.getElementById("trajTimestep");
        timedisp.innerHTML = `t = ${time.toLocaleString()}`;

        // Parse box and increase box size if larger than current box
        if( box === undefined)
            box = new THREE.Vector3(0,0,0);
        let newBox = new THREE.Vector3(parseFloat(lines[1].split(/\s+/)[2]), parseFloat(lines[1].split(/\s+/)[3]), parseFloat(lines[1].split(/\s+/)[4]))
        box.x = Math.max(box.x, newBox.x);
        box.y = Math.max(box.y, newBox.y);
        box.z = Math.max(box.z, newBox.z);
        redrawBox();

        // discard the header so that line number matches particle number
        lines = lines.slice(3);
        
        let currentNucleotide: BasicElement,
            l: string[];

        //for each line in the current configuration, read the line and calculate positions
        for (let i = 0; i < numNuc; i++) {
            if (lines[i] == "" || lines[i].slice(0, 1) == 't') {
                notify("WARNING: provided configuration is shorter than topology. Assuming you know what you're doing.", 'warning')
                break
            };

            // consume a new line from the file
            l = lines[i].split(/\s+/);

            // get the nucleotide associated with the line
            if (system.lines2ele) { currentNucleotide = system.lines2ele.get(i) } // ugly hack to get oxServe to work
            else { currentNucleotide = elements.get(i+system.globalStartId); }

            currentNucleotide.calcPositionsFromConfLine(l);
        }

        system.hasConfiguration = true;

        // Update instancing arrays, run inboxing, re-calculate forces
        system.callAllUpdates();
        tmpSystems.forEach(s => s.callAllUpdates())
        centerAndPBC(system.getMonomers(), newBox);
        // Force files tend to read faster than configuration files, so there's a race condition.
        if (forceHandler.forces.length > 0) {
            forceHandler.redrawTraps();

            // Repulsive spheres/ellipsoids/Kepler-Poinsot live under "spheres", not "traps"
            if (typeof (forceHandler as any).redrawSpheres === "function") (forceHandler as any).redrawSpheres();

            // If you have any force-drawn boxes/planes, keep them in sync too
            if (typeof (forceHandler as any).redrawBoxes === "function") (forceHandler as any).redrawBoxes();
            if (typeof (forceHandler as any).redrawPlanes === "function") (forceHandler as any).redrawPlanes();
        }

        // Signal that config has been loaded. This is used by the trajectory video loader.
        document.dispatchEvent(new Event('nextConfigLoaded'));
    }
}

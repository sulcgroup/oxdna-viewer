importScripts('./io.js');

const INDEX_CHUNK_SIZE = 1024 * 1024 * 50;

let offset = 0;
let cur_offset = 0;
let indices = [];
let count = 0;
let firstRead = 0;

onmessage = function(e) {
    const { file, compressed }: { file: File, compressed: boolean } = e.data;
    if (compressed) {
        indexCompressed(file).catch(err => postMessage({ error: err.message }, undefined));
    } else {
        indexPlaintext(file);
    }
}

// Index a plaintext trajectory by the positions of the 't' starting each configuration header
function indexPlaintext(file: File) {
    const chunker = new FileChunker(file, INDEX_CHUNK_SIZE);
    const index = () =>{
        chunker.getNextChunk().arrayBuffer().then(value =>{
            let buff = new Uint8Array(value);
            let val = 116; // t
            let i = -1;
            // we know that the 1st offset is 0 as file starts with t
            if(firstRead) i = 0;

            //populate the index array by the positions of t
            while ((i = buff.indexOf(val, i+1)) != -1){
                cur_offset =  chunker.getOffset()+ i;
                if (offset != cur_offset)
                    indices.push([offset, cur_offset - offset, count++]);
                offset = cur_offset;
            }
            //handle the last chunk
            if(chunker.isLast()){
                let size = chunker.file.size - offset;
                if (size) indices.push([offset, size,  count++]);
            }

            if(indices.length>0)
            //handle the index transfer
            postMessage([indices,
                         chunker.isLast(),
                         chunker.getEstimatedState(indices)],
                         undefined);
            //loop
            if(!chunker.isLast()) index();
        },reason=>{
            console.log(reason);
        });
    };
    //start indexing loop
    index();
}

// Index an OXD zstd-compressed trajectory by walking zstd frame and block headers.
// Each index entry is [frame offset, frame size, conf number]. Only header bytes are parsed;
// the file is read in INDEX_CHUNK_SIZE windows so memory use is bounded regardless of file size.
async function indexCompressed(file: File) {
    const chunker = new FileChunker(file, INDEX_CHUNK_SIZE);
    const ZSTD_FRAME_MAGIC = 0xFD2FB528;
    const ZSTD_MAX_FRAME_HEADER = 18; // magic(4) + descriptor(1) + window(1) + dict id(4) + content size(8)

    let buf = new Uint8Array(0);
    let bufStart = 0;
    // Make sure bytes [pos, pos+n) are in the buffer, loading a new chunk starting at pos if not
    const ensure = async (pos: number, n: number) => {
        if (pos >= bufStart && pos + n <= bufStart + buf.length) return;
        bufStart = pos;
        buf = new Uint8Array(await chunker.getChunkAtPos(pos, Math.max(INDEX_CHUNK_SIZE, n)).arrayBuffer());
        if (buf.length < n) throw new Error(`unexpected end of file at byte ${pos}, the trajectory may be truncated`);
    };
    const byteAt = (pos: number) => buf[pos - bufStart];

    // Returns the total compressed size of the zstd frame starting at frameStart
    const frameSize = async (frameStart: number): Promise<number> => {
        await ensure(frameStart, Math.min(ZSTD_MAX_FRAME_HEADER, file.size - frameStart));
        const magic = (byteAt(frameStart) | (byteAt(frameStart + 1) << 8) | (byteAt(frameStart + 2) << 16) | (byteAt(frameStart + 3) << 24)) >>> 0;
        if (magic !== ZSTD_FRAME_MAGIC) {
            throw new Error(`expected a zstd frame at byte ${frameStart}, the file may be corrupted`);
        }
        const descriptor = byteAt(frameStart + 4);
        const contentSizeFlag = (descriptor >> 6) & 0x3;
        const singleSegment = (descriptor >> 5) & 0x1;
        const hasChecksum = (descriptor >> 2) & 0x1;
        const dictIdFlag = descriptor & 0x3;

        let pos = frameStart + 5;
        if (!singleSegment) pos += 1;                    // window descriptor
        pos += [0, 1, 2, 4][dictIdFlag];                 // dictionary id
        if (singleSegment && contentSizeFlag === 0) pos += 1;
        else pos += [0, 2, 4, 8][contentSizeFlag];       // frame content size

        // Walk the 3-byte block headers, skipping block payloads
        let lastBlock = false;
        while (!lastBlock) {
            await ensure(pos, 3);
            const blockHeader = byteAt(pos) | (byteAt(pos + 1) << 8) | (byteAt(pos + 2) << 16);
            lastBlock = (blockHeader & 0x1) === 1;
            const blockType = (blockHeader >> 1) & 0x3;
            const blockSize = blockHeader >> 3;
            pos += 3;
            if (blockType === 0 || blockType === 2) pos += blockSize; // raw or compressed block
            else if (blockType === 1) pos += 1;                       // RLE block
            else throw new Error(`reserved zstd block type at byte ${pos - 3}, the file may be corrupted`);
        }
        if (hasChecksum) pos += 4;
        return pos - frameStart;
    };

    const compressedIndices = [];
    let pos = OXD_HEADER_SIZE; // the first frame starts right after the file header
    let lastPost = pos;
    while (pos < file.size) {
        const size = await frameSize(pos);
        if (pos + size > file.size) {
            throw new Error(`configuration ${compressedIndices.length} extends past the end of the file, the trajectory may be truncated`);
        }
        compressedIndices.push([pos, size, compressedIndices.length]);
        pos += size;
        const last = pos >= file.size;
        // report progress about once per chunk, like the plaintext indexer
        if (last || pos - lastPost >= INDEX_CHUNK_SIZE) {
            postMessage([compressedIndices, last, chunker.getEstimatedState(compressedIndices)], undefined);
            lastPost = pos;
        }
    }
    if (compressedIndices.length === 0) {
        throw new Error("no configurations found in compressed trajectory");
    }
}

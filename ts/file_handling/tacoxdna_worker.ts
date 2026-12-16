importScripts('../../ts/lib/three.js');
var tacoxdna; // Make typescript happy
importScripts('../../ts/lib/tacoxdna.js');

onmessage = function(e) {
    const [files, from, to, opts] = e.data;
    // Collect the converter's log messages so the main thread can surface relevant ones
    const logs: string[] = [];
    tacoxdna.Logger.logFunction = (msg: string) => {
        console.log(msg);
        logs.push(msg);
    };
    const result = tacoxdna.convertFromTo(files, from, to, opts);
    postMessage({result, logs}, undefined);
}

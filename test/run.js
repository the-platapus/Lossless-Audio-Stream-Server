'use strict';
// Runs every test. `node test/run.js --be-path` runs them again with the big-endian PCM code
// forced on, so it is checked on little-endian machines too (the result must not change).
const os = require('os');
const lib = require('./lib');

const bePath = process.argv.includes('--be-path');
if (bePath) {
    const PCM = require('../pcm');
    Object.assign(PCM, PCM.makePcm(false));
}

console.log(`Node ${process.version} on ${process.platform}-${process.arch}, ${os.endianness()} CPU, PCM path: ${require('../pcm').littleEndian ? 'little-endian (direct)' : 'big-endian (byte by byte)'}`);
require('./pcm.test');
require('./client.test');
require('./alac.test');
require('./cast.test');
require('./capture.test');
require('./settings.test');
require('./airplay.test');

lib.run().then(failed => {
    lib.cleanup();
    process.exit(failed ? 1 : 0);
});

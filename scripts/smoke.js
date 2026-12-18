'use strict';
// Starts the server (a built executable, or any command that runs it), checks that it serves
// its pages, Synced Mode client and AirPlay status, then stops it.
//   node scripts/smoke.js dist/the-platapus-audio-streamer-linux-x64
//   node scripts/smoke.js docker run --rm --network host ... /dist/the-platapus-audio-streamer-linux-armv7
// Uses port 6199 unless PORT is set.
const { spawn } = require('child_process');
const http = require('http');

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) {
    console.error('usage: node scripts/smoke.js <command> [args...]');
    process.exit(2);
}
const port = Number(process.env.PORT) || 6199;
const timeoutS = Number(process.env.SMOKE_TIMEOUT_S) || 60;

const child = spawn(cmd, args, { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
child.stdout.on('data', d => { output += d; });
child.stderr.on('data', d => { output += d; });
let exited = null;
child.on('exit', code => { exited = code; });

function get(p) {
    return new Promise(resolve => {
        const req = http.get({ host: '127.0.0.1', port, path: p, timeout: 3000 }, res => {
            let body = '';
            res.on('data', d => { body += d; });
            res.on('end', () => resolve({ status: res.statusCode, body }));
        });
        req.on('error', () => resolve(null));
        req.on('timeout', () => { req.destroy(); resolve(null); });
    });
}

function stop(code, message) {
    console.log(message);
    if (code) console.log(`--- server output ---\n${output}`);
    child.kill();
    setTimeout(() => process.exit(code), 500);
}

(async () => {
    const until = Date.now() + timeoutS * 1000;
    while (Date.now() < until) {
        if (exited !== null) return stop(1, `✘ the server exited (code ${exited}) before answering`);
        const page = await get('/');
        if (page && page.status === 200) {
            const checks = [
                ['/', page, b => /<html/i.test(b)],
                ['/sync-client.js', await get('/sync-client.js'), b => b.includes('function readLE(')],
                ['/airplay/status', await get('/airplay/status'), b => typeof JSON.parse(b) === 'object'],
            ];
            for (const [p, r, ok] of checks) {
                let good = false;
                try { good = !!r && r.status === 200 && ok(r.body); } catch (e) { good = false; }
                if (!good) return stop(1, `✘ ${p} answered ${r ? r.status : 'nothing'}`);
                console.log(`✔ ${p}`);
            }
            const ran = (output.match(/Server running at: [^\s,]+/) || [])[0];
            return stop(0, `✔ smoke test passed${ran ? ` (${ran})` : ''}`);
        }
        await new Promise(r => setTimeout(r, 500));
    }
    stop(1, `✘ no answer on port ${port} within ${timeoutS} s`);
})();

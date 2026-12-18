'use strict';
// Builds the single-file executables with pkg (the maintained @yao-pkg/pkg) into dist/.
//   node scripts/build.js                 all of them
//   node scripts/build.js linux-arm64 ... just these
// Bytecode is skipped (the JavaScript is stored as is), so every target builds on any machine
// without running the target's Node.js.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const pkgJson = require('../package.json');

// Node 24 where pkg has a base binary for it; 32-bit ARM stops at Node 22, the last version
// with official armv7 builds. "linuxstatic" runs on any Linux, glibc or musl, old or new.
const TARGETS = {
    'linux-x64': 'node24-linuxstatic-x64',
    'linux-arm64': 'node24-linuxstatic-arm64',
    'linux-armv7': 'node22-linuxstatic-armv7',
    'macos-x64': 'node24-macos-x64',
    'macos-arm64': 'node24-macos-arm64',
    'win-x64': 'node24-win-x64',
    'win-arm64': 'node24-win-arm64',
};

const root = path.join(__dirname, '..');
// A dev dependency's command, run with this Node (some packages don't export package.json,
// so read it from node_modules directly).
function bin(pkgName, cmd) {
    const dir = path.join(root, 'node_modules', ...pkgName.split('/'));
    const { bin: b } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return path.join(dir, typeof b === 'string' ? b : b[cmd]);
}

function outputName(key) {
    return `${pkgJson.name}-${key}${key.startsWith('win') ? '.exe' : ''}`;
}

// Windows: the icon and name shown in Explorer go on pkg's base Node.js binary *before* the
// app is packed onto it. Editing the finished .exe moves pkg's payload and breaks it.
async function windowsBase(target) {
    const [, nodeRange, platform, arch] = target.match(/^(node\d+)-(win)-(\w+)$/);
    const { need } = require(path.join(root, 'node_modules', '@yao-pkg', 'pkg-fetch'));
    const base = await need({ nodeRange, platform, arch });
    const out = path.join(root, 'dist', `.base-${target}.exe`);
    const v = pkgJson.version.split('.').concat(['0', '0', '0']).slice(0, 4).join('.');
    execFileSync(process.execPath, [bin('resedit-cli', 'resedit'), base, out, '--ignore-signed',
        '--icon', `1,${path.join(root, 'favicon.ico')}`,
        '--product-name', 'Lossless Audio Stream Server',
        '--file-description', 'Lossless Audio Stream Server',
        '--original-filename', `${pkgJson.name}.exe`,
        '--file-version', v, '--product-version', v], { cwd: root, stdio: 'inherit' });
    return out;
}

async function build(key) {
    const target = TARGETS[key];
    if (!target) throw new Error(`Unknown target "${key}". Known: ${Object.keys(TARGETS).join(', ')}`);
    const out = path.join(root, 'dist', outputName(key));
    console.log(`\n== ${key} (${target}) -> ${path.relative(root, out)}`);
    const env = { ...process.env };
    if (key.startsWith('win')) env.PKG_NODE_PATH = await windowsBase(target);
    execFileSync(process.execPath, [bin('@yao-pkg/pkg', 'pkg'), '.', '--targets', target, '--output', out,
        '--no-bytecode', '--public-packages', '*', '--public'], { cwd: root, stdio: 'inherit', env });
    if (env.PKG_NODE_PATH) fs.unlinkSync(env.PKG_NODE_PATH);
    return out;
}

if (require.main === module) {
    const keys = process.argv.slice(2);
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    (async () => {
        for (const key of keys.length ? keys : Object.keys(TARGETS)) await build(key);
    })().catch(err => {
        console.error(err && err.message ? err.message : err);
        process.exit(1);
    });
}

module.exports = { TARGETS, outputName, build };

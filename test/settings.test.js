'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { test } = require('./lib');

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

function all(re, text) {
    const found = [];
    let m;
    while ((m = re.exec(text))) found.push(m);
    return found;
}

// Each route the server has, with the form fields (req.body.x) its handler reads.
function serverRoutes() {
    const source = read('server.js');
    const routes = {};
    for (const m of all(/app\.(get|post)\(\s*["'`]([^"'`]+)["'`]([\s\S]*?)\r?\n}\);/g, source)) {
        routes[`${m[1].toUpperCase()} ${m[2]}`] = new Set(all(/req\.body\.(\w+)/g, m[3]).map(f => f[1]));
    }
    return routes;
}

test('settings: every form posts to a route the server has, with the fields it reads', () => {
    const routes = serverRoutes();
    const forms = all(/<form\b[^>]*method="POST"[^>]*action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/gi, read('public/settings.html'));
    assert.ok(forms.length >= 3, 'found the Settings forms');
    for (const [, action, body] of forms) {
        const reads = routes[`POST ${action}`];
        assert.ok(reads, `the server has no POST ${action}`);
        const fields = new Set(all(/\bname="(\w+)"/g, body).map(f => f[1]));
        for (const field of reads) assert.ok(fields.has(field), `POST ${action} reads "${field}", which the form doesn't send`);
    }
});

test('settings: every address the page loads exists', () => {
    const routes = serverRoutes();
    const loads = all(/xhr\.open\(\s*"GET",\s*"([^"]+)"/g, read('public/settings.html')).map(m => m[1]);
    assert.ok(loads.length >= 2, 'found the requests');
    for (const url of loads) assert.ok(routes[`GET ${url}`], `the server has no GET ${url}`);
});

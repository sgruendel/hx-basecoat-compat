import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../hx-basecoat-compat.js', import.meta.url), 'utf8');

// Runs the extension as a classic script against stub htmx and Basecoat globals.
function load(basecoat) {
    const extensions = new Map();
    const warnings = [];
    const window = { basecoat };
    vm.runInNewContext(source, {
        window,
        console: { warn: (...args) => warnings.push(args.join(' ')) },
        htmx: { registerExtension: (name, extension) => extensions.set(name, extension) },
    });
    return { extension: extensions.get('basecoat-compat'), warnings, window };
}

// Mirrors Basecoat's lease contract: each call returns its own idempotent release function.
function fakeBasecoat() {
    const basecoat = {
        active: 0,
        acquired: 0,
        deferMutations() {
            basecoat.acquired++;
            basecoat.active++;
            let held = true;
            return () => {
                if (!held) return;
                held = false;
                basecoat.active--;
            };
        },
    };
    return basecoat;
}

const swap = (extension, ctx) => extension.htmx_before_swap(null, { ctx, tasks: [] });
const finish = (extension, ctx) => extension.htmx_finally_swap(null, { ctx });

test('registers the swap hooks as basecoat-compat', () => {
    const { extension } = load(fakeBasecoat());
    assert.equal(typeof extension.htmx_before_swap, 'function');
    assert.equal(typeof extension.htmx_finally_swap, 'function');
});

test('holds one lease per swap context until the swap finishes', () => {
    const basecoat = fakeBasecoat();
    const { extension } = load(basecoat);
    const ctx = {};

    swap(extension, ctx);
    swap(extension, ctx);
    assert.equal(basecoat.acquired, 1);
    assert.equal(basecoat.active, 1);

    finish(extension, ctx);
    assert.equal(basecoat.active, 0);
});

test('releases overlapping swaps independently', () => {
    const basecoat = fakeBasecoat();
    const { extension } = load(basecoat);
    const first = {};
    const second = {};

    swap(extension, first);
    swap(extension, second);
    finish(extension, first);
    assert.equal(basecoat.active, 1);
    finish(extension, second);
    assert.equal(basecoat.active, 0);
});

test('ignores repeated or unmatched finally hooks', () => {
    const basecoat = fakeBasecoat();
    const { extension } = load(basecoat);
    const ctx = {};
    const other = {};

    finish(extension, ctx);
    swap(extension, ctx);
    swap(extension, other);
    finish(extension, ctx);
    finish(extension, ctx);
    assert.equal(basecoat.active, 1);
    finish(extension, other);
    assert.equal(basecoat.active, 0);
});

test('uses Basecoat when it loads after the extension', () => {
    const { extension, window } = load(undefined);
    const basecoat = fakeBasecoat();
    window.basecoat = basecoat;
    const ctx = {};

    swap(extension, ctx);
    assert.equal(basecoat.active, 1);
    finish(extension, ctx);
    assert.equal(basecoat.active, 0);
});

test('warns once and swaps normally without basecoat.deferMutations()', () => {
    const { extension, warnings } = load({});
    const ctx = {};

    swap(extension, ctx);
    swap(extension, {});
    finish(extension, ctx);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /deferMutations\(\) is unavailable/);
});

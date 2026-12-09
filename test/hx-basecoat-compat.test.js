import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../hx-basecoat-compat.js', import.meta.url), 'utf8');

// Runs the extension as a classic script against stub htmx and Basecoat globals.
function load(basecoat) {
    const extensions = new Map();
    const warnings = [];
    const processed = [];
    const window = { basecoat };
    const document = { activeElement: null };
    vm.runInNewContext(source, {
        window,
        document,
        console: { warn: (...args) => warnings.push(args.join(' ')) },
        htmx: {
            registerExtension: (name, extension) => extensions.set(name, extension),
            process: (element) => processed.push(element),
        },
    });
    return { extension: extensions.get('basecoat-compat'), warnings, window, document, processed };
}

// Minimal element: a Basecoat component root if `component` is set, with an optional focused descendant.
function node({ component = false, connected = true, focused = null } = {}) {
    const element = {
        isConnected: connected,
        replacedWith: null,
        matches: (selector) => component && selector === '[data-basecoat-component]',
        contains: (other) => other !== null && (other === element || other === focused),
        cloneNode: (deep) => ({ cloneOf: element, deep }),
        replaceWith(other) {
            element.replacedWith = other;
            element.isConnected = false;
        },
    };
    return element;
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
const morph = (extension, oldNode, newNode) => extension.htmx_before_morph_node(oldNode, { oldNode, newNode });
const settle = (extension) => extension.htmx_before_settle(null, {});

test('registers the swap and morph hooks as basecoat-compat', () => {
    const { extension } = load(fakeBasecoat());
    assert.equal(typeof extension.htmx_before_swap, 'function');
    assert.equal(typeof extension.htmx_before_morph_node, 'function');
    assert.equal(typeof extension.htmx_before_settle, 'function');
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

test('replaces morphed component roots once the swap task has run', () => {
    const basecoat = fakeBasecoat();
    const { extension, processed } = load(basecoat);
    const ctx = {};
    const oldNode = node({ component: true });
    const newNode = node();

    swap(extension, ctx);
    assert.equal(morph(extension, oldNode, newNode), false);
    assert.equal(oldNode.replacedWith, null);

    settle(extension);
    assert.deepEqual(oldNode.replacedWith, { cloneOf: newNode, deep: true });
    assert.deepEqual(processed, [oldNode.replacedWith]);
    assert.equal(basecoat.active, 1);

    finish(extension, ctx);
    assert.equal(basecoat.active, 0);
});

test('morphs elements that are not component roots normally', () => {
    const { extension, processed } = load(fakeBasecoat());
    const oldNode = node();

    assert.equal(morph(extension, oldNode, node()), undefined);
    assert.equal(morph(extension, { nodeType: 3 }, { nodeType: 3 }), undefined);
    settle(extension);
    assert.equal(oldNode.replacedWith, null);
    assert.deepEqual(processed, []);
});

test('keeps a component that contains the focused element', () => {
    const { extension, document, processed } = load(fakeBasecoat());
    const input = {};
    const oldNode = node({ component: true, focused: input });
    document.activeElement = input;

    assert.equal(morph(extension, oldNode, node()), false);
    settle(extension);
    assert.equal(oldNode.replacedWith, null);
    assert.equal(oldNode.isConnected, true);
    assert.deepEqual(processed, []);
});

test('does not re-insert a component that the morph removed', () => {
    const { extension, processed } = load(fakeBasecoat());
    const oldNode = node({ component: true });

    morph(extension, oldNode, node());
    oldNode.isConnected = false;
    settle(extension);
    assert.equal(oldNode.replacedWith, null);
    assert.deepEqual(processed, []);
});

test('replaces each component only in the swap task that morphed it', () => {
    const { extension, processed } = load(fakeBasecoat());
    const first = node({ component: true });
    const second = node({ component: true });

    morph(extension, first, node());
    settle(extension);
    morph(extension, second, node());
    settle(extension);
    settle(extension);
    assert.equal(processed.length, 2);
    assert.notEqual(first.replacedWith, null);
    assert.notEqual(second.replacedWith, null);
});

test('drops the replacements of a morph that failed before settling', () => {
    const basecoat = fakeBasecoat();
    const { extension, processed } = load(basecoat);
    const ctx = {};
    const oldNode = node({ component: true });

    swap(extension, ctx);
    morph(extension, oldNode, node());
    finish(extension, ctx);
    settle(extension);
    assert.equal(oldNode.replacedWith, null);
    assert.deepEqual(processed, []);
    assert.equal(basecoat.active, 0);
});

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
            // Like htmx: does nothing for a disconnected element, and with force cleans up the element first.
            process(element, force) {
                if (!element.isConnected) return;
                processed.push({ element, force: !!force, ignored: element.attributes.has('hx-ignore') });
            },
        },
    });
    return { extension: extensions.get('basecoat-compat'), warnings, window, document, processed };
}

// Minimal element. `component` makes it a Basecoat component root, `matching` lists the other selectors it matches,
// and `descendants` are searched by querySelector.
function node({ component = false, matching = [], focused = null, descendants = [] } = {}) {
    const element = {
        isConnected: true,
        attributes: new Map(),
        insertedBefore: [],
        matches: (selector) =>
            selector
                .split(',')
                .some((part) => (part === '[data-basecoat-component]' && component) || matching.includes(part)),
        contains: (other) => other != null && (other === element || other === focused),
        querySelector: (selector) => descendants.find((descendant) => descendant.matches(selector)) ?? null,
        cloneNode: (deep) => Object.assign(node(), { isConnected: false, cloneOf: element, deep }),
        setAttribute: (name, value) => element.attributes.set(name, value),
        before(other) {
            other.isConnected = element.isConnected;
            element.insertedBefore.push(other);
        },
        remove() {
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
const settle = (extension, target = null) => extension.htmx_before_settle(target, {});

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

test('rescans after the last overlapping swap releases its lease if a morph settled', () => {
    const basecoat = fakeBasecoat();
    const scans = [];
    basecoat.initAll = () => scans.push(basecoat.active);
    const { extension } = load(basecoat);
    const first = {};
    const second = {};

    swap(extension, first);
    swap(extension, second);
    extension.htmx_after_settle(null, { task: { swapSpec: { style: 'innerMorph' } } });
    finish(extension, first);
    assert.deepEqual(scans, []);
    finish(extension, second);
    assert.deepEqual(scans, [0]);

    swap(extension, first);
    extension.htmx_after_settle(null, { task: { swapSpec: { style: 'innerHTML' } } });
    finish(extension, first);
    assert.deepEqual(scans, [0]);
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

test('inserts a copy of a morphed component root and removes the old root after the morph', () => {
    const basecoat = fakeBasecoat();
    const { extension, processed } = load(basecoat);
    const ctx = {};
    const oldNode = node({ component: true });
    const newNode = node();

    swap(extension, ctx);
    assert.equal(morph(extension, oldNode, newNode), false);
    const [replacement] = oldNode.insertedBefore;
    assert.equal(replacement.cloneOf, newNode);
    assert.equal(replacement.deep, true);
    assert.equal(replacement.isConnected, true);
    assert.equal(oldNode.isConnected, true);
    assert.deepEqual(processed, []);

    settle(extension);
    assert.equal(oldNode.isConnected, false);
    // Cleaned up through htmx without being initialized again. htmx processes the replacement with the swapped content.
    assert.deepEqual(processed, [{ element: oldNode, force: true, ignored: true }]);
    assert.equal(replacement.isConnected, true);
    assert.equal(basecoat.active, 1);

    finish(extension, ctx);
    assert.equal(basecoat.active, 0);
});

test('processes the replacement of an outerMorph target', () => {
    const { extension, processed } = load(fakeBasecoat());
    const target = node({ component: true });

    morph(extension, target, node());
    const [replacement] = target.insertedBefore;
    settle(extension, target);
    assert.equal(target.isConnected, false);
    assert.deepEqual(processed, [
        { element: target, force: true, ignored: true },
        { element: replacement, force: false, ignored: false },
    ]);
});

test('morphs elements that are not component roots normally', () => {
    const { extension, processed } = load(fakeBasecoat());
    const oldNode = node();

    assert.equal(morph(extension, oldNode, node()), undefined);
    assert.equal(morph(extension, { nodeType: 3 }, { nodeType: 3 }), undefined);
    settle(extension);
    assert.deepEqual(oldNode.insertedBefore, []);
    assert.equal(oldNode.isConnected, true);
    assert.deepEqual(processed, []);
});

test('keeps a component that contains the focused element when the morph runs', () => {
    const { extension, document, processed } = load(fakeBasecoat());
    const input = {};
    const oldNode = node({ component: true, focused: input });

    document.activeElement = input;
    assert.equal(morph(extension, oldNode, node()), false);
    settle(extension);
    assert.deepEqual(oldNode.insertedBefore, []);
    assert.equal(oldNode.isConnected, true);
    assert.deepEqual(processed, []);
});

test('keeps a component that uses hx-morph-skip or hx-morph-skip-children', () => {
    const { extension, processed } = load(fakeBasecoat());
    const components = [
        node({ component: true, matching: ['[hx-morph-skip-children]'] }),
        node({ component: true, descendants: [node({ matching: ['[hx-morph-skip]'] })] }),
        node({ component: true, descendants: [node({ matching: ['[hx-morph-skip-children]'] })] }),
    ];

    for (const component of components) assert.equal(morph(extension, component, node()), false);
    settle(extension);
    for (const component of components) {
        assert.deepEqual(component.insertedBefore, []);
        assert.equal(component.isConnected, true);
    }
    assert.deepEqual(processed, []);
});

test('leaves a component alone that the morph removed', () => {
    const { extension, processed } = load(fakeBasecoat());
    const oldNode = node({ component: true });

    morph(extension, oldNode, node());
    oldNode.isConnected = false;
    settle(extension);
    assert.deepEqual(processed, []);
});

test('handles each component in the swap task that morphed it', () => {
    const { extension, processed } = load(fakeBasecoat());
    const first = node({ component: true });
    const second = node({ component: true });

    morph(extension, first, node());
    settle(extension);
    assert.equal(first.isConnected, false);
    assert.equal(processed.length, 1);

    morph(extension, second, node());
    settle(extension);
    settle(extension);
    assert.equal(second.isConnected, false);
    assert.equal(processed.length, 2);
});

test('removes the copies of a morph that failed before settling', () => {
    const basecoat = fakeBasecoat();
    const { extension, processed } = load(basecoat);
    const ctx = {};
    const oldNode = node({ component: true });

    swap(extension, ctx);
    morph(extension, oldNode, node());
    const [replacement] = oldNode.insertedBefore;
    finish(extension, ctx);
    assert.equal(replacement.isConnected, false);
    assert.equal(oldNode.isConnected, true);

    settle(extension);
    assert.equal(oldNode.isConnected, true);
    assert.deepEqual(processed, []);
    assert.equal(basecoat.active, 0);
});

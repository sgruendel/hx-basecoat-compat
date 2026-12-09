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
        queueMicrotask,
        CSS: { escape: (value) => value },
        console: { warn: (...args) => warnings.push(args.join(' ')) },
        htmx: {
            config: { morphSkip: '[hx-morph-skip]', morphSkipChildren: '[hx-morph-skip-children]' },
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

// Minimal element. `component` makes it a Basecoat component root of that name, `matching` lists the other selectors
// it matches. `descendants` are returned by querySelectorAll, and looked up by id by querySelector.
function node({ component = null, matching = [], id = '', connected = true, focused = null, descendants = [] } = {}) {
    const element = {
        id,
        tagName: 'DIV',
        isConnected: connected,
        attributes: new Map(component ? [['data-basecoat-component', component]] : []),
        insertedBefore: [],
        replacedWith: null,
        matches: (selector) =>
            selector
                .split(',')
                .some((part) => (part === '[data-basecoat-component]' && component) || matching.includes(part)),
        contains: (other) =>
            other != null && (other === element || other === focused || descendants.some((d) => d.contains(other))),
        querySelectorAll: (selector) => descendants.filter((d) => d.matches(selector)),
        querySelector: (selector) => descendants.find((d) => selector === `[id="${d.id}"]`) ?? null,
        getAttribute: (name) => element.attributes.get(name) ?? null,
        cloneNode: (deep) => Object.assign(node({ connected: false, descendants }), { cloneOf: element, deep }),
        setAttribute: (name, value) => element.attributes.set(name, value),
        before(other) {
            other.isConnected = element.isConnected;
            element.insertedBefore.push(other);
        },
        replaceWith(other) {
            element.replacedWith = other;
            element.isConnected = false;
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
const settle = (extension, target = null, newContent = [], task = null) =>
    extension.htmx_before_settle(target, { task, newContent });

test('registers the swap and morph hooks as basecoat-compat', () => {
    const { extension } = load(fakeBasecoat());
    assert.equal(typeof extension.htmx_before_swap, 'function');
    assert.equal(typeof extension.htmx_before_morph_node, 'function');
    assert.equal(typeof extension.htmx_before_morph_attr, 'function');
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

test('inserts a copy of a morphed component root and removes the old root after the morph', () => {
    const basecoat = fakeBasecoat();
    const { extension, processed } = load(basecoat);
    const ctx = {};
    const oldNode = node({ component: 'combobox' });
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

test('takes a replaced root out of the swapped content', () => {
    const { extension } = load(fakeBasecoat());
    const other = node();
    const oldNode = node({ component: 'combobox' });

    morph(extension, oldNode, node());
    const [replacement] = oldNode.insertedBefore;
    const newContent = [other, replacement, oldNode];
    settle(extension, null, newContent);
    assert.deepEqual(newContent, [other, replacement]);
});

test('replaces an outerMorph target after htmx has sent the settle events to it', async () => {
    const { extension, processed } = load(fakeBasecoat());
    const target = node({ component: 'combobox' });
    const task = { target, swapSpec: { style: 'outerMorph', scroll: 'bottom', show: 'top' } };

    morph(extension, target, node());
    const [replacement] = target.insertedBefore;
    let scrolledIntoView = null;
    replacement.scrollHeight = 300;
    replacement.scrollIntoView = (alignToTop) => (scrolledIntoView = alignToTop);
    const newContent = [target];
    settle(extension, target, newContent, task);
    assert.deepEqual(newContent, [replacement]);
    assert.equal(task.target, replacement);
    assert.equal(target.isConnected, true);
    assert.deepEqual(processed, []);

    await Promise.resolve();
    assert.equal(target.isConnected, false);
    assert.deepEqual(processed, [{ element: target, force: true, ignored: true }]);
    assert.equal(replacement.scrollTop, 300);
    assert.equal(scrolledIntoView, true);
});

test('leaves scroll and show modifiers with their own target to htmx', async () => {
    const { extension } = load(fakeBasecoat());
    const target = node({ component: 'combobox' });
    const task = {
        target,
        swapSpec: { style: 'outerMorph', scroll: 'bottom', scrollTarget: '#list', show: 'top', showTarget: 'window' },
    };

    morph(extension, target, node());
    const [replacement] = target.insertedBefore;
    replacement.scrollIntoView = () => assert.fail('scrolled into view');
    settle(extension, target, [target], task);
    await Promise.resolve();
    assert.equal(replacement.scrollTop, undefined);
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
    const oldNode = node({ component: 'combobox', focused: input });
    const ctx = {};

    // The focus is checked when the morph runs, not when the swap starts, so swap delays don't matter.
    swap(extension, ctx);
    document.activeElement = input;
    assert.equal(morph(extension, oldNode, node()), false);
    settle(extension);
    assert.deepEqual(oldNode.insertedBefore, []);
    assert.equal(oldNode.isConnected, true);
    assert.deepEqual(processed, []);
    finish(extension, ctx);
});

test('leaves a component alone that the morph removed', () => {
    const { extension, processed } = load(fakeBasecoat());
    const oldNode = node({ component: 'combobox' });

    morph(extension, oldNode, node());
    oldNode.isConnected = false;
    oldNode.insertedBefore[0].isConnected = false;
    settle(extension);
    assert.deepEqual(processed, []);
});

test('handles each component in the swap task that morphed it', () => {
    const { extension, processed } = load(fakeBasecoat());
    const first = node({ component: 'combobox' });
    const second = node({ component: 'combobox' });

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
    const oldNode = node({ component: 'combobox' });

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

test('lets htmx update only the attributes of a root with hx-morph-skip-children', () => {
    const { extension } = load(fakeBasecoat());
    const oldNode = node({ component: 'combobox', matching: ['[hx-morph-skip-children]'] });

    assert.equal(morph(extension, oldNode, node()), undefined);
    assert.deepEqual(oldNode.insertedBefore, []);
});

test("keeps Basecoat's markers when htmx updates a component root's attributes", () => {
    const { extension } = load(fakeBasecoat());
    const root = node({ component: 'combobox' });
    const attr = (element, attrName, newValue) => extension.htmx_before_morph_attr(element, { attrName, newValue });

    assert.equal(attr(root, 'data-basecoat-component', null), false);
    assert.equal(attr(root, 'data-combobox-initialized', null), false);
    assert.equal(attr(root, 'data-select-initialized', null), undefined);
    assert.equal(attr(root, 'class', null), undefined);
    assert.equal(attr(root, 'data-combobox-initialized', 'false'), undefined);
    assert.equal(attr(node(), 'data-basecoat-component', null), undefined);
});

test('moves elements excluded from morphing into the replacement', () => {
    const { extension } = load(fakeBasecoat());
    const skipped = node({ id: 'map', matching: ['[hx-morph-skip]'] });
    const inner = node({ id: 'inner', matching: ['[hx-morph-skip]'] });
    const skippedChildren = node({ id: 'list', matching: ['[hx-morph-skip-children]'] });
    const outer = node({ matching: ['[hx-morph-skip]'], id: 'outer', descendants: [inner] });
    const oldNode = node({ component: 'tabs', descendants: [skipped, skippedChildren, outer, inner] });
    const counterparts = ['map', 'list', 'outer'].map((id) => node({ id, connected: false }));
    const newNode = node({ descendants: counterparts });

    assert.equal(morph(extension, oldNode, newNode), false);
    const [replacement] = oldNode.insertedBefore;
    assert.ok(replacement);
    assert.ok(counterparts.every((counterpart) => counterpart.replacedWith === null));

    settle(extension);
    assert.deepEqual(
        counterparts.map((counterpart) => counterpart.replacedWith),
        [skipped, skippedChildren, outer],
    );
    assert.equal(oldNode.isConnected, false);
});

test('leaves a component unchanged if an excluded element has no counterpart', () => {
    const { extension } = load(fakeBasecoat());
    const withoutId = node({ component: 'tabs', descendants: [node({ matching: ['[hx-morph-skip]'] })] });
    const missing = node({ component: 'tabs', descendants: [node({ id: 'map', matching: ['[hx-morph-skip]'] })] });

    assert.equal(morph(extension, withoutId, node()), false);
    assert.equal(morph(extension, missing, node()), false);
    settle(extension);
    assert.deepEqual(withoutId.insertedBefore, []);
    assert.deepEqual(missing.insertedBefore, []);
    assert.equal(withoutId.isConnected, true);
    assert.equal(missing.isConnected, true);
});

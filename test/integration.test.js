import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

// Runs the extension with the installed htmx and Basecoat core in jsdom. These tests cover htmx behavior the extension
// relies on but htmx does not document, so a htmx release that changes it fails here instead of in the browser.
const scripts = [
    '../node_modules/htmx.org/dist/htmx.js',
    '../node_modules/basecoat-css/dist/js/basecoat.js',
    '../hx-basecoat-compat.js',
].map((path) => readFileSync(new URL(path, import.meta.url), 'utf8'));

const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

// Loads a page whose `.widget` elements are a Basecoat component. pages maps paths to the HTML that fetch returns.
async function load(t, body, pages = {}) {
    const { window } = new JSDOM(`<!DOCTYPE html><html><head></head><body>${body}</body></html>`, {
        runScripts: 'outside-only',
        pretendToBeVisual: true,
        url: 'http://localhost/',
    });
    t.after(() => window.close());

    // jsdom gaps that htmx 4 runs into.
    window.CSS ??= { escape: (value) => value };
    const evaluate = window.XPathExpression.prototype.evaluate;
    window.XPathExpression.prototype.evaluate = function (node, type = 0, result = null) {
        return evaluate.call(this, node, type, result);
    };
    const requests = [];
    window.fetch = async (url) => {
        const path = new URL(url, window.location.href).pathname;
        requests.push(path);
        return new Response(pages[path] ?? '', { headers: { 'Content-Type': 'text/html' } });
    };

    for (const script of scripts) window.eval(script);

    const destroyed = [];
    let instances = 0;
    window.basecoat.register('widget', '.widget', (element) => {
        const instance = ++instances;
        element.insertAdjacentHTML('beforeend', `<span class="generated">${instance}</span>`);
        element.setAttribute('data-widget-initialized', 'true');
        element._destroy = () => destroyed.push(instance);
    });
    window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
    await wait();

    const { document, htmx } = window;
    // The instance an element was initialized as, or null if it is not an initialized component.
    const instance = (element) => {
        const generated = element.querySelectorAll(':scope > .generated');
        const initialized =
            element.dataset.basecoatComponent === 'widget' &&
            element.hasAttribute('data-widget-initialized') &&
            generated.length === 1;
        return initialized ? Number(generated[0].textContent) : null;
    };
    const swap = async (target, swap, text) => {
        await htmx.swap({ sourceElement: document.querySelector(target), target, swap, text });
        await wait();
    };
    return { window, document, htmx, destroyed, requests, instance, swap };
}

test('outerMorph on a container replaces and re-initializes the components in it', async (t) => {
    const { document, destroyed, instance, swap } = await load(
        t,
        `<div id="conditions">
            <div class="widget" id="first"><input name="a"></div>
            <div class="widget"><input name="b"></div>
        </div>`,
    );
    const first = document.getElementById('first');
    assert.equal(instance(first), 1);

    await swap(
        '#conditions',
        'outerMorph',
        `<div id="conditions">
            <div class="widget" id="first"><input name="a2"></div>
            <div class="widget"><input name="b2"></div>
        </div>`,
    );

    const widgets = [...document.querySelectorAll('.widget')];
    assert.equal(widgets.length, 2);
    assert.notEqual(document.getElementById('first'), first);
    assert.deepEqual(
        widgets.map((widget) => widget.querySelector('input').name),
        ['a2', 'b2'],
    );
    assert.deepEqual(widgets.map(instance), [3, 4]);
    assert.deepEqual(destroyed.sort(), [1, 2]);
});

test('innerMorph leaves a component with the focus unchanged', async (t) => {
    const { document, destroyed, instance, swap } = await load(
        t,
        `<div id="conditions">
            <div class="widget"><input name="a"></div>
            <div class="widget" id="focused"><input name="b"></div>
        </div>`,
    );
    const focused = document.getElementById('focused');
    focused.querySelector('input').focus();

    await swap(
        '#conditions',
        'innerMorph',
        `<div class="widget"><input name="a2"></div><div class="widget" id="focused"><input name="b2"></div>`,
    );

    const widgets = [...document.querySelectorAll('.widget')];
    assert.equal(widgets[1], focused);
    assert.equal(document.activeElement, focused.querySelector('input'));
    assert.equal(focused.querySelector('input').name, 'b');
    assert.deepEqual(widgets.map(instance), [3, 2]);
    assert.deepEqual(destroyed, [1]);
});

test('a focused popover keeps preserved inputs and their original order', async (t) => {
    const { window, document, swap } = await load(t, '<main></main>');
    window.eval(readFileSync(new URL('../node_modules/basecoat-css/dist/js/popover.js', import.meta.url), 'utf8'));
    const popover = (inputs) => `<div class="popover" id="editor">
        <button aria-expanded="false">Edit</button>
        <div data-popover aria-hidden="true">${inputs}<span>End</span></div>
    </div>`;
    const title = '<input id="title" hx-preserve>';
    const note = '<input id="note" hx-preserve>';
    await swap('main', 'innerHTML', popover(title + note));
    const button = document.querySelector('button');
    button.click();
    const inputs = [...document.querySelectorAll('input')];
    inputs[1].value = 'draft';

    await swap('main', 'innerMorph', popover(note + title));

    assert.equal(document.activeElement, button);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    const content = document.querySelector('[data-popover]');
    assert.equal(content.children[0], inputs[0]);
    assert.equal(content.children[1], inputs[1]);
    assert.equal(content.children[1].value, 'draft');
});

test('keeps preserved controls when the component skips its children', async (t) => {
    const html = '<div class="widget" hx-morph-skip-children><input id="note" hx-preserve></div>';
    const { document, instance, swap } = await load(t, `<main>${html}</main>`);
    const note = document.getElementById('note');

    await swap('main', 'outerMorph', `<main>${html}</main>`);

    assert.equal(instance(document.querySelector('.widget')), 1);
    assert.equal(document.getElementById('note'), note);
});

test('keeps hx-preserve elements inside a replaced component', async (t) => {
    const { document, instance, swap } = await load(
        t,
        `<div id="container"><div class="widget"><input id="note" hx-preserve></div></div>`,
    );
    const note = document.getElementById('note');
    note.value = 'typed';

    await swap('#container', 'innerMorph', `<div class="widget"><input id="note" hx-preserve></div>`);

    const widget = document.querySelector('.widget');
    assert.equal(document.getElementById('note'), note);
    assert.equal(note.parentElement, widget);
    assert.equal(note.value, 'typed');
    assert.equal(instance(widget), 2);
});

test('cleans up htmx in the old component and processes the replacement', async (t) => {
    const { window, document, requests, swap } = await load(
        t,
        `<div id="container">
            <div class="widget"><button hx-get="/old" hx-trigger="click from:document" hx-swap="none">old</button></div>
        </div>`,
    );
    const old = document.querySelector('button');
    const cleanedUp = [];
    document.addEventListener('htmx:after:cleanup', (event) => cleanedUp.push(event.target));

    await swap(
        '#container',
        'innerMorph',
        `<div class="widget"><button hx-get="/new" hx-trigger="click from:document" hx-swap="none">new</button></div>`,
    );
    document.dispatchEvent(new window.MouseEvent('click'));
    await wait();

    assert.ok(cleanedUp.includes(old));
    assert.equal(old.isConnected, false);
    assert.deepEqual(requests, ['/new']);
});

test('outerMorph on a component root replaces and processes it', async (t) => {
    const { window, document, destroyed, requests, instance, swap } = await load(
        t,
        `<div class="widget" id="root" hx-get="/old" hx-trigger="click from:document" hx-swap="none">old</div>`,
    );
    const root = document.getElementById('root');

    await swap(
        '#root',
        'outerMorph',
        `<div class="widget" id="root" hx-get="/new" hx-trigger="click from:document" hx-swap="none">new</div>`,
    );
    document.dispatchEvent(new window.MouseEvent('click'));
    await wait();

    assert.notEqual(document.getElementById('root'), root);
    assert.equal(instance(document.getElementById('root')), 2);
    assert.deepEqual(destroyed, [1]);
    assert.deepEqual(requests, ['/new']);
});

test('boosted navigation and history restore keep components initialized', async (t) => {
    const body = (path, link) =>
        `<div class="widget" id="menu"><a href="${link}" hx-boost="true">${path}</a></div><main>${path}</main>`;
    const page = (path, link) => `<!DOCTYPE html><html><head></head><body>${body(path, link)}</body></html>`;
    const { window, document, instance } = await load(t, body('/', '/two'), {
        '/': page('/', '/two'),
        '/two': page('/two', '/'),
    });
    const menu = () => document.getElementById('menu');

    menu().querySelector('a').click();
    await wait(60);
    assert.equal(document.querySelector('main').textContent, '/two');
    assert.equal(instance(menu()), 2);

    window.history.back();
    await wait(60);
    assert.equal(document.querySelector('main').textContent, '/');
    assert.equal(instance(menu()), 3);
});

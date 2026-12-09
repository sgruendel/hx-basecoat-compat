//==========================================================
// hx-basecoat-compat.js
//
// Basecoat UI compatibility extension for htmx 4.
//
// htmx settling restores the response's attributes after a delay, removing the markers Basecoat adds when it
// initializes new components (https://github.com/bigskysoftware/htmx/issues/4167). This extension defers Basecoat's
// automatic component initialization and cleanup until a swap has settled, using basecoat.deferMutations().
//
// Morph swaps keep matching elements and rewrite their attributes and children, which removes the markers and the
// markup that initialized components generated, without Basecoat ever seeing the component as added. So initialized
// component roots are replaced instead of morphed: when the morph reaches one, a copy of its new markup is inserted
// before it, and the morph skips the old root. Being in the document, the copy receives the elements htmx restores for
// hx-preserve, and htmx processes it with the rest of the swapped content. The old root is cleaned up and removed once
// the morph has run. Basecoat then destroys the old instance and initializes the new element when the deferral lease
// is released.
//
// Everything is decided when the morph runs, after any swap delay: a component that contains the focused element is
// left unchanged, so the focus, the caret and any open list survive, and htmx has already applied hx-morph-skip.
//
// Extension hooks, unlike event listeners, still run when the swap removed the source element, so every lease is
// released. htmx runs htmx:finally:swap even when the swap is cancelled or fails.
//
// Load after htmx, either as a classic script or as an ES module side-effect import. Basecoat may load before or
// after it: window.basecoat is looked up when a swap starts.
//==========================================================
(() => {
    const leases = new WeakMap();
    // Component roots the running morph skipped. htmx:before:morph:node does not receive the swap context, but a morph
    // runs synchronously within its swap task, right before that task's htmx:before:settle.
    let skipped = [];
    let warned = false;

    function deferMutations() {
        const basecoat = window.basecoat;
        if (typeof basecoat?.deferMutations === 'function') return basecoat.deferMutations();
        if (!warned) {
            warned = true;
            console.warn('hx-basecoat-compat: window.basecoat.deferMutations() is unavailable; swaps are not deferred');
        }
        return null;
    }

    // htmx has no public cleanup: process(element, true) cleans up the element's htmx state first, and hx-ignore stops
    // it from initializing the element again.
    function remove(element) {
        element.setAttribute('hx-ignore', '');
        htmx.process(element, true);
        element.remove();
    }

    htmx.registerExtension('basecoat-compat', {
        htmx_before_swap(_element, { ctx }) {
            if (leases.has(ctx)) return;
            const release = deferMutations();
            if (release) leases.set(ctx, release);
        },
        htmx_before_morph_node(oldNode, { newNode }) {
            if (!oldNode.matches?.('[data-basecoat-component]')) return;
            if (!oldNode.contains(document.activeElement)) {
                // Inserting before the old node leaves the morph's position in the old children unchanged.
                const replacement = newNode.cloneNode(true);
                oldNode.before(replacement);
                skipped.push([oldNode, replacement]);
            }
            return false;
        },
        htmx_before_settle(target, { newContent }) {
            const pending = skipped;
            skipped = [];
            for (const [oldNode, replacement] of pending) {
                // htmx adds htmx-added to the swapped content and processes it after settling, in this array. Put the
                // replacement there instead of the old root, unless the replacement is already in it.
                const index = newContent?.indexOf(oldNode) ?? -1;
                if (index >= 0) {
                    if (newContent.includes(replacement)) newContent.splice(index, 1);
                    else newContent[index] = replacement;
                }
                if (oldNode !== target) {
                    if (oldNode.isConnected) remove(oldNode);
                    continue;
                }
                // An outerMorph target that is a component root: htmx sends the settle events to the target, so keep it
                // connected until they have been sent, and they still reach its ancestors.
                queueMicrotask(() => {
                    if (oldNode.isConnected) remove(oldNode);
                });
            }
        },
        htmx_finally_swap(_element, { ctx }) {
            // A morph that threw never reached htmx:before:settle. The old roots it skipped are unchanged and still
            // initialized, so remove their copies instead.
            const pending = skipped;
            skipped = [];
            for (const [, replacement] of pending) replacement.remove();
            const release = leases.get(ctx);
            leases.delete(ctx);
            release?.();
        },
    });
})();

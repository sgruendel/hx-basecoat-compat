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
// markup that initialized components generated, without Basecoat ever seeing the component as added. So morphs skip
// initialized component roots, and each one is replaced with its new markup as soon as its swap task has run.
// Basecoat then destroys the old instance and initializes the new element when the deferral lease is released. A
// component that contains the focused element is left unchanged, so the focus, the caret and any open list survive.
//
// Extension hooks, unlike event listeners, still run when the swap removed the source element, so every lease is
// released. htmx runs htmx:finally:swap even when the swap is cancelled or fails.
//
// Load after htmx, either as a classic script or as an ES module side-effect import. Basecoat may load before or
// after it: window.basecoat is looked up when a swap starts.
//==========================================================
(() => {
    const leases = new WeakMap();
    // [oldNode, newNode] pairs from the morph that is running. htmx:before:morph:node does not receive the swap
    // context, but a morph runs synchronously within its swap task, right before that task's htmx:before:settle.
    let replacements = [];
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

    htmx.registerExtension('basecoat-compat', {
        htmx_before_swap(_element, { ctx }) {
            if (leases.has(ctx)) return;
            const release = deferMutations();
            if (release) leases.set(ctx, release);
        },
        htmx_before_morph_node(oldNode, { newNode }) {
            if (!oldNode.matches?.('[data-basecoat-component]')) return;
            if (!oldNode.contains(document.activeElement)) replacements.push([oldNode, newNode.cloneNode(true)]);
            return false;
        },
        htmx_before_settle() {
            const pending = replacements;
            replacements = [];
            for (const [oldNode, newNode] of pending) {
                // The morph may have removed the component after all, for example together with an ancestor.
                if (!oldNode.isConnected) continue;
                oldNode.replaceWith(newNode);
                htmx.process(newNode);
            }
        },
        htmx_finally_swap(_element, { ctx }) {
            // A morph that threw never reached htmx:before:settle. Its skipped components are unchanged and still
            // initialized, so drop their replacements.
            replacements = [];
            const release = leases.get(ctx);
            leases.delete(ctx);
            release?.();
        },
    });
})();

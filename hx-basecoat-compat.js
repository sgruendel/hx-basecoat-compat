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
// markup that initialized components generated, without Basecoat ever seeing the component as added. So when a morph
// reaches an initialized component root, a copy of its new markup is inserted before it, and the morph skips the old
// root, which is removed once the morph has run. Basecoat then destroys the old instance and initializes the new
// element when the deferral lease is released. A component that contains the focused element, or uses hx-morph-skip
// or hx-morph-skip-children, is left unchanged.
//
// Extension hooks, unlike event listeners, still run when the swap removed the source element, so every lease is
// released. htmx runs htmx:finally:swap even when the swap is cancelled or fails.
//
// Load after htmx, either as a classic script or as an ES module side-effect import. Basecoat may load before or
// after it: window.basecoat is looked up when a swap starts.
//==========================================================
(() => {
    const leases = new WeakMap();
    // [oldNode, replacement] pairs from the running morph. htmx:before:morph:node does not receive the swap context, but
    // a morph runs synchronously within its swap task, right before that task's htmx:before:settle.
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

    function keepUnchanged(element) {
        const excluded = '[hx-morph-skip],[hx-morph-skip-children]';
        return (
            element.contains(document.activeElement) || element.matches(excluded) || !!element.querySelector(excluded)
        );
    }

    // htmx extracts preserved elements before the morph. A skipped component never receives the placeholders
    // htmx uses to put them back. Key by the response nodes so overlapping swaps keep independent positions.
    const positions = new WeakMap();

    function rememberPreserved(task) {
        const style = task.swapSpec.style;
        if (style !== 'innerMorph' && style !== 'outerMorph') return;
        const prefix = htmx.config.prefix;
        const selector = prefix ? `[hx-preserve],[${prefix}preserve]` : '[hx-preserve]';
        for (const placeholder of task.fragment.querySelectorAll(selector)) {
            const element = document.getElementById(placeholder.id);
            const parent = element?.parentElement;
            if (!parent?.closest('[data-basecoat-component]')) continue;
            positions.set(placeholder, { element, parent, index: [...parent.childNodes].indexOf(element) });
        }
    }

    function restorePreserved(oldNode, newNode) {
        const missing = [];
        for (const placeholder of newNode.querySelectorAll('[id]')) {
            const position = positions.get(placeholder);
            if (position && oldNode.contains(position.parent)) missing.push(position);
        }
        // The response can reorder adjacent preserved siblings. Restore in the original DOM order.
        missing.sort((a, b) => a.index - b.index);
        for (const { element, parent, index } of missing) {
            parent.insertBefore(element, parent.childNodes[index] ?? null);
        }
    }

    htmx.registerExtension('basecoat-compat', {
        htmx_before_swap(_element, { ctx, tasks }) {
            if (leases.has(ctx)) return;
            for (const task of tasks) rememberPreserved(task);
            const release = deferMutations();
            if (release) leases.set(ctx, release);
        },
        htmx_before_morph_node(oldNode, { newNode }) {
            if (!oldNode.matches?.('[data-basecoat-component]')) return;
            if (!keepUnchanged(oldNode)) {
                // Inserted before the old node, the copy leaves the morph's position unchanged, and is in the document
                // when htmx restores hx-preserve elements.
                const replacement = newNode.cloneNode(true);
                oldNode.before(replacement);
                skipped.push([oldNode, replacement]);
            } else {
                restorePreserved(oldNode, newNode);
            }
            return false;
        },
        htmx_before_settle(target) {
            for (const [oldNode, replacement] of skipped.splice(0)) {
                if (!oldNode.isConnected) continue;
                // htmx has no public cleanup: process(element, true) cleans up the element's htmx state first, and
                // hx-ignore stops it from initializing the element again.
                oldNode.setAttribute('hx-ignore', '');
                htmx.process(oldNode, true);
                oldNode.remove();
                // htmx processes the swapped content after settling, which contains the replacement, except when the
                // old root was the swap target itself.
                if (oldNode === target) htmx.process(replacement);
            }
        },
        htmx_finally_swap(_element, { ctx }) {
            // A morph that threw never reached htmx:before:settle: keep the old roots, which it left unchanged.
            for (const [, replacement] of skipped.splice(0)) replacement.remove();
            const release = leases.get(ctx);
            leases.delete(ctx);
            release?.();
        },
    });
})();

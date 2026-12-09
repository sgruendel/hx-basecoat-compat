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
// Everything is decided when the morph runs, after any swap delay, and respects htmx's morph exclusions:
// - A component that contains the focused element is left unchanged, so the focus, the caret and any open list
//   survive.
// - htmx itself leaves a component root with hx-morph-skip unchanged. One with hx-morph-skip-children is left to
//   htmx, which updates only its attributes: Basecoat's markers are kept.
// - Elements with hx-morph-skip or hx-morph-skip-children inside a component are moved into its copy, in place of
//   the new elements with the same id. A component with such an element that has no counterpart is left unchanged.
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
    const componentRoot = '[data-basecoat-component]';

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

    // Pairs each outermost element in oldNode that htmx's morph would leave alone with its counterpart in replacement,
    // by id. Returns null if one of them has no counterpart.
    function pairExcluded(oldNode, replacement) {
        const selector = [htmx.config.morphSkip, htmx.config.morphSkipChildren].filter(Boolean).join(',');
        if (!selector) return [];
        const pairs = [];
        for (const element of oldNode.querySelectorAll(selector)) {
            if (pairs.some(([outer]) => outer.contains(element))) continue;
            const counterpart = element.id && replacement.querySelector(`[id="${CSS.escape(element.id)}"]`);
            if (!counterpart || counterpart.tagName !== element.tagName) return null;
            pairs.push([element, counterpart]);
        }
        return pairs;
    }

    // htmx applies scroll and show modifiers to the swap target. For a replaced outerMorph target, apply those that
    // used the target itself to its replacement as well.
    function scrollLikeHtmx(swapSpec, element) {
        if (typeof swapSpec !== 'object' || !swapSpec) return;
        if (!swapSpec.scrollTarget) {
            if (swapSpec.scroll === 'top') element.scrollTop = 0;
            else if (swapSpec.scroll === 'bottom') element.scrollTop = element.scrollHeight;
        }
        if (!swapSpec.showTarget && (swapSpec.show === 'top' || swapSpec.show === 'bottom')) {
            element.scrollIntoView?.(swapSpec.show === 'top');
        }
    }

    htmx.registerExtension('basecoat-compat', {
        htmx_before_swap(_element, { ctx }) {
            if (leases.has(ctx)) return;
            const release = deferMutations();
            if (release) leases.set(ctx, release);
        },
        htmx_before_morph_node(oldNode, { newNode }) {
            if (!oldNode.matches?.(componentRoot)) return;
            // htmx has already left a root with hx-morph-skip alone. Let it update the attributes of one with
            // hx-morph-skip-children, keeping the markers (htmx_before_morph_attr).
            const skipChildren = htmx.config.morphSkipChildren;
            if (skipChildren && oldNode.matches(skipChildren)) return;
            if (oldNode.contains(document.activeElement)) return false;
            const replacement = newNode.cloneNode(true);
            const excluded = pairExcluded(oldNode, replacement);
            if (!excluded) return false;
            // Inserting before the old node leaves the morph's position in the old children unchanged.
            oldNode.before(replacement);
            skipped.push({ oldNode, replacement, excluded });
            return false;
        },
        htmx_before_morph_attr(element, { attrName, newValue }) {
            if (newValue !== null || !element.matches?.(componentRoot)) return;
            const name = element.getAttribute('data-basecoat-component');
            if (attrName === 'data-basecoat-component' || attrName === `data-${name}-initialized`) return false;
        },
        htmx_before_settle(target, { task, newContent }) {
            const pending = skipped;
            skipped = [];
            for (const { oldNode, replacement, excluded } of pending) {
                // The morph may have removed the component after all, for example together with an ancestor.
                if (!oldNode.isConnected) continue;
                for (const [element, counterpart] of excluded) counterpart.replaceWith(element);
                // htmx adds htmx-added to the swapped content and processes it after settling, in this array. Put the
                // replacement there instead of the old root, unless the replacement is already in it.
                const index = newContent?.indexOf(oldNode) ?? -1;
                if (index >= 0) {
                    if (newContent.includes(replacement)) newContent.splice(index, 1);
                    else newContent[index] = replacement;
                }
                if (oldNode !== target) {
                    remove(oldNode);
                    continue;
                }
                // An outerMorph target that is a component root. htmx sends the settle events to the target and then
                // applies scroll and show modifiers to it, so keep it connected until then: the events still reach its
                // ancestors. The task's target is what htmx sends the remaining swap events to, if the target was
                // also the source element.
                if (task) task.target = replacement;
                queueMicrotask(() => {
                    if (oldNode.isConnected) remove(oldNode);
                    scrollLikeHtmx(task?.swapSpec, replacement);
                });
            }
        },
        htmx_finally_swap(_element, { ctx }) {
            // A morph that threw never reached htmx:before:settle. The old roots it skipped are unchanged and still
            // initialized, so remove their copies instead.
            const pending = skipped;
            skipped = [];
            for (const { replacement } of pending) replacement.remove();
            const release = leases.get(ctx);
            leases.delete(ctx);
            release?.();
        },
    });
})();

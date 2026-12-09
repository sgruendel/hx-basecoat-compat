# hx-basecoat-compat

[![CI](https://github.com/sgruendel/hx-basecoat-compat/actions/workflows/ci.yaml/badge.svg)](https://github.com/sgruendel/hx-basecoat-compat/actions/workflows/ci.yaml)
[![npm version](https://img.shields.io/npm/v/hx-basecoat-compat.svg)](https://www.npmjs.com/package/hx-basecoat-compat)

[htmx 4](https://four.htmx.org/) extension that lets [Basecoat UI](https://basecoatui.com/) components survive htmx
settling and morph swaps.

## The problem

For `innerHTML` and `outerHTML` swaps, htmx inserts the new content, waits for a settle delay, and then restores the
response's attributes on elements whose IDs match the previous DOM. Basecoat's `MutationObserver` initializes new
components during that delay, so the restore removes the markers Basecoat added, such as
`data-select-initialized` and `data-basecoat-component`
([htmx#4167](https://github.com/bigskysoftware/htmx/issues/4167)). The component may still open, but later
initialization and cleanup go wrong.

This extension holds a `basecoat.deferMutations()` lease from `htmx:before:swap` until `htmx:finally:swap`. Basecoat
keeps observing the DOM meanwhile and initializes new components, and cleans up removed ones, once the swap has
settled. Like [hx-alpine-compat](https://four.htmx.org/extensions/hx-alpine-compat), it uses extension hooks rather
than event listeners, so the lease is also released when the swap removed the element that triggered it, or when the
swap is cancelled or fails.

### Morph swaps

Morph swaps (`innerMorph`, `outerMorph`) keep each old element that matches the response and update its attributes and
children instead. For an initialized component, that removes Basecoat's markers and resets the markup its script
generated, such as a multiselect combobox's chips. Basecoat doesn't re-initialize the component, because its root stays
in the DOM and is never added again.

So the extension replaces initialized component roots, the elements with `data-basecoat-component`, with their new
markup from the response instead of morphing them. This includes an `outerMorph` target that is a component root.
Elements with `hx-preserve` inside a component are kept, and htmx cleans up the old element and processes the new one.
When the swap has settled, Basecoat destroys the old instance and initializes the new element. A morph still updates
everything around and between components, and components nested in a replaced component are replaced with it.

A component that contains the focused element when the morph runs, after any `swap` delay, is left unchanged, so it
keeps the focus, the caret and any open list. It doesn't receive the server's changes to it in that swap.

htmx's morph exclusions are kept:

- A component root with `hx-morph-skip` is left unchanged by htmx.
- A component root with `hx-morph-skip-children` is left to htmx, which updates only its attributes. Basecoat's markers
  are kept.
- Elements with `hx-morph-skip` or `hx-morph-skip-children` inside a component are moved into its replacement, in place
  of the new elements with the same `id`. Give them an `id` that the response repeats: a component with such an element
  that has no counterpart is left unchanged.

## Requirements

- [htmx](https://four.htmx.org/) 4
- [basecoat-css](https://www.npmjs.com/package/basecoat-css) 1.4.1 or later, which provides `basecoat.deferMutations()`

Without `basecoat.deferMutations()`, the extension logs one warning and leaves swaps unchanged.

## Install

```bash
npm install hx-basecoat-compat htmx.org@next basecoat-css
```

htmx 4 is published under npm's `next` tag, so a plain `npm install htmx.org` still installs htmx 2.

## Usage

Load the extension after htmx. Basecoat may load before or after it.

With a bundler:

```js
import 'htmx.org';
import 'basecoat-css/all';
import 'hx-basecoat-compat';
```

With script tags:

```html
<script src="https://cdn.jsdelivr.net/npm/htmx.org@4/dist/htmx.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/basecoat-css@1/dist/js/all.min.js" defer></script>
<script src="https://cdn.jsdelivr.net/npm/hx-basecoat-compat@1/hx-basecoat-compat.js"></script>
```

htmx 4 extensions apply to the whole page once loaded. If you restrict extensions with `htmx.config.extensions`, add
`basecoat-compat` to the list.

## Limitations

The extension fixes _when_ new components initialize, and replaces components that a morph would update in place. It
does not cover:

- **Retained component roots.** A swap that keeps an initialized component's root element but replaces or morphs its
  children leaves the component bound to the removed or reset controls. That's an `innerHTML`, `innerMorph` or
  `outerSync` swap whose target is the component root itself, or a boosted `body` swap. Target an element around the
  component instead, use `outerHTML` or `outerMorph` on the root, or reinitialize the component explicitly, for
  example with `basecoat.initAll({ force: true })` after the swap, or `basecoat.refresh(element)`.
- **Manual initialization.** `basecoat.init()`, `initAll()` and `refresh()` are not deferred. Don't call them for
  swapped content before the swap has settled.

## License

[MIT](LICENSE)

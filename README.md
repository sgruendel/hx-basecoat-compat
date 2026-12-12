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

So when a morph reaches an initialized component root, an element with `data-basecoat-component`, the extension
replaces it with its new markup from the response. Elements with `hx-preserve` inside it are kept, and htmx cleans up
the old element and processes the new one. When the swap has settled, Basecoat destroys the old instance and initializes
the new element. A morph still updates everything around and between components, and components nested in a replaced
component are replaced with it.

When a morph turns an existing element into a component (for example, a loading placeholder becomes `.tabs`),
Basecoat's observer can miss the change because the root stayed in place. After all overlapping swaps finish,
the extension calls `basecoat.initAll()` once to scan the document for uninitialized components. This explicit scan
also runs if your application holds a separate mutation deferral lease.

The extension leaves a component unchanged, so it doesn't receive the server's changes in that swap, if the component:

- contains the focused element when the morph runs. It keeps the focus, the caret and any open list.
- has `hx-morph-skip` or `hx-morph-skip-children` on its root or on an element inside it.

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
  `outerSync` swap whose target is the component root itself. Target an element around the component instead, use
  `outerHTML` on the root, or reinitialize the component explicitly with `basecoat.refresh(element)` after the swap.
  Boosted navigation and history restore replace every child of `body`, so they're affected only if `body` itself is a
  component root.
- **`outerMorph` on a component root.** If the swap target is itself a component root, it's replaced too, but htmx
  sends the rest of the swap's events, such as `htmx:after:settle`, to `document` instead of the target, and ignores
  `scroll` and `show` modifiers. Use `outerHTML` to swap a single component.
- **Manual initialization.** `basecoat.init()`, `initAll()` and `refresh()` are not deferred. Don't call them for
  swapped content before the swap has settled.

## Development

`npm test` runs the unit tests and the integration tests, which run the extension with the installed htmx and Basecoat
core in jsdom. The extension relies on htmx behavior that htmx doesn't document, so CI also runs the tests weekly
against the latest htmx 4 and Basecoat 1 releases.

## License

[MIT](LICENSE)

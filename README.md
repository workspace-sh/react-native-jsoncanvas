# @workspace.sh/react-native-jsoncanvas

A React Native renderer for [JSON Canvas](https://jsoncanvas.org/) — the open file format for infinite-canvas notes, originally from Obsidian.

Drop a `.canvas` file in and you get a panning, pinch-zooming canvas with text nodes (markdown), file nodes (images drawn, other files shown by name), grouped nodes, and connecting edges, drawn with Skia and Reanimated on iOS, macOS, and Android. The library exposes imperative controls for fit-to-viewport and recentre, plus built-in support for community conventions like Obsidian cssclasses and callouts.

It also renders on Linux through [GTKX](https://gtkx.dev), React for GTK4 and libadwaita: the same document model, drawn with Cairo, as the `./gtk` entry point. See [Linux](#linux-gtk4--libadwaita-via-gtkx).

## Install

```sh
npm install @workspace.sh/react-native-jsoncanvas
```

Peer dependencies for React Native (you provide these in your app; for Linux, see [Linux](#linux-gtk4--libadwaita-via-gtkx)):

- `react`
- `react-native`
- `@shopify/react-native-skia`
- `react-native-gesture-handler`
- `react-native-reanimated`
- `react-native-worklets`

## Usage

```tsx
import {useRef} from 'react';
import {CanvasView} from '@workspace.sh/react-native-jsoncanvas';

type Controls = {
  fitToViewport: (leftInset?: number) => void;
  recenter: (leftInset?: number) => void;
  getLastAction: () => 'fit' | 'recenter' | 'manual';
};

export function MyCanvasScreen({canvasJson}: {canvasJson: string}) {
  const controls = useRef<Controls | null>(null);

  return (
    <CanvasView
      content={canvasJson}
      onReady={c => {
        controls.current = c;
      }}
    />
  );
}
```

Call `controls.current?.fitToViewport()` or `controls.current?.recenter()` from any button to drive the camera.

## Platforms & gestures

The same `<CanvasView />` works across iOS, Android, and macOS, and
Linux has its own `<CanvasView />` with the same camera behaviour.
**You don't need to wire up any platform-specific gesture handling** —
the library ships every gesture it supports as a default.

| Gesture                       | iOS | Android | macOS | Linux |
|-------------------------------|-----|---------|-------|-------|
| Pinch to zoom                 | ✓   | ✓       | ✓ (trackpad pinch) | ✓ (touchpad or touch pinch) |
| Pan / drag                    | ✓   | ✓       | ✓ (click-and-drag) | ✓ (click-and-drag) |
| Two-finger trackpad pan       | —   | —       | ✓ | ✓ (scroll) |
| Ctrl + scroll to zoom         | —   | —       | — | ✓ (about the pointer) |
| Double-tap to zoom-to-node    | ✓   | ✓       | ✓ (trackpad two-finger double-tap, a.k.a. Smart Zoom) | — |
| Inertial fling                | ✓   | ✓       | — (macOS pan is direct, no inertia) | — |
| Long-press a card             | ✓ (`onNodeLongPress`) | ✓ (`onNodeLongPress`) | — (right-click: `onNodeContextMenu`) | — |
| Tap a card while only reading | ✓ (`onNodePress`) | ✓ (`onNodePress`) | ✓ (click: `onNodePress`) | — |

### iOS / Android (Expo or bare RN)

Install the library and its peer deps; that's it. All gestures run
through `react-native-gesture-handler` + `react-native-reanimated`. No
native module setup, no Xcode / Android Studio edits.

```sh
npm install @workspace.sh/react-native-jsoncanvas \
  @shopify/react-native-skia \
  react-native-gesture-handler \
  react-native-reanimated \
  react-native-worklets
```

Expo: works in any SDK that supports the peer-dep range. Use
`expo install` if you prefer Expo's version-pinning. No native config
needed in `app.json`.

### A card's menu

A long-press on a card calls `onNodeLongPress(node, press)`, with where the
card is drawn (`press.frame`). The actions are the host's; what shows them
is the platform's:

- **iOS:** the system's context menu, with `CanvasNodePreview` lifted from
  `press.frame` (Workspace uses `react-native-ios-context-menu`).
- **Android:** `CanvasNodeMenu`, from its own entry point, is Material 3's
  dropdown menu (Jetpack Compose, through
  [Expo UI](https://docs.expo.dev/versions/latest/sdk/ui/)) anchored to the
  card: below it, or above it with no room below, lined up with its leading
  edge, and the card outlined while the menu is open. It needs `@expo/ui`
  (an optional peer, so the package root doesn't); icons are Material
  Symbols' vector drawables, from `@expo/material-symbols`. Elsewhere it
  draws nothing.

```tsx
import {CanvasNodeMenu} from '@workspace.sh/react-native-jsoncanvas/menu';

const [pressed, setPressed] = useState<{node: CanvasNode; press: NodeLongPress} | null>(null);

<CanvasView content={json} onNodeLongPress={(node, press) => setPressed({node, press})} />
{/* Mounted per press here; one kept-mounted instance works too: each new
    `press` opens it afresh and is dismissed once. */}
{pressed && (
  <CanvasNodeMenu
    node={pressed.node}
    press={pressed.press}
    items={[{key: 'copy', title: 'Copy text', icon: require('@expo/material-symbols/content_copy.xml')}]}
    onSelect={key => run(key, pressed.node)}
    onDismiss={() => setPressed(null)}
  />
)}
```

Render it beside the `CanvasView`, in the same coordinates. The example app
(`example/expo-app/nodeMenu.tsx`) offers what Workspace does: copy, share
and open.

### Editing (iOS and macOS)

`editable` lets a canvas be changed. There's no mode to enter: moving around
works as before, and a card is changed by tapping it first. On iOS:

| | Nothing selected | A card selected |
|---|---|---|
| Drag | Moves around the canvas | On the card, moves it; on a corner, resizes it; from a dot beside it, draws a line; elsewhere, moves around |
| Tap a card | Selects it | The same card: writes in it. Another: selects that one |
| Tap empty canvas | — | Deselects |
| Long-press empty canvas | A new text card there | The same |
| Tap or long-press a line | Selects it | The same |

On the Mac, with a mouse or a trackpad and a keyboard:

| | |
|---|---|
| Press on a card, or a line | Selects it |
| Drag a card | Moves it, selected or not; from the selected one's corners and dots, as on iOS |
| Drag empty canvas, scroll, pinch | Moves around and zooms, as without `editable` |
| Double-click a text card | Writes in it, where it is |
| Double-click another card | `onNodeOpen`: open its file, or name the group |
| Double-click empty canvas | A new text card there |
| Right-click | Selects what's there; `onNodeContextMenu`, `onLineContextMenu` or `onCanvasContextMenu` shows the host's menu |
| Delete | Deletes what's selected |
| Return, Escape | Writes in the selected card; finishes writing, or deselects |
| Arrows | Move the selected card by 1, with Shift by 10 |
| ⌘D | Duplicates |

```tsx
const canvas = useRef<CanvasEditor>(null);

<CanvasView
  content={json}
  documentId={path}
  editable={canWrite}
  onChange={save}                    // the whole .canvas file
  onEditingChange={setEditing}       // what's selected, and what can be undone
  onReady={controls => { canvas.current = controls.editor; }}
/>
```

A line let go on a card joins the two. Let go on empty canvas, it makes a new
text card there, joined and ready to type in; so does tapping the dot. Let go
over its own card, it makes nothing. A card being moved lines up with the ones
near it, with a guide drawn while it does.

One view can go from canvas to canvas: give each its own `documentId`, and an
`onChange` of its own. What was being written in the last one is handed to the
`onChange` that one had.

`editor` is what a host's own buttons call: `add`, `write`, `duplicate`,
`remove`, `change` (a card into another kind), `name` (a group), `color`,
`bringToFront`, `sendToBack`, `changeLine` (its arrows, its label), `undo` and
`redo`. A card or a line is selected, never both: `onEditingChange` says which. `renderTextEditor` puts the host's own editor in a card; one that can read out what it shows puts that in `reader`, and is checked against as the writing ends.

Fields the format doesn't name are kept, and a new card left empty goes away.
A card changed elsewhere while it's being written in keeps both texts. A host
that merges two people's versions itself can put one's text in a card of its
own, whose id is the first card's followed by `-` and eight hexadecimal digits:
the writing then goes on in whichever of them has its words, and the editor goes
to that card. It stays the same editor: its caret, selection and keyboard stay.
The changes are pure functions in `src/core/editing.ts`, with no React, for
any renderer to use.

### Pictures in files

A relative `file` or `background` is found from `basePath`, the folder the
canvas is in. A host that finds its files another way gives `picturePath`
instead, which is asked where each picture is:

```tsx
<CanvasView content={json} picturePath={file => places.get(file)} />
```

It answers with a path or a `file://` URI; with null when there's no picture
to show, and the card says its file's name; or with undefined while it isn't
known yet, and nothing is said of it. Give a new function when an answer
changes, and the canvas is drawn again. `CanvasNodePreview` takes the same.

### Pictures on the web

A card or a group's background can name its picture by a web address. It's
loaded only when `remoteImages` says it may be. Until then the card says "Load
Image" and the site it's from, and a tap on it asks:

```tsx
<CanvasView
  content={json}
  remoteImages={{
    mayLoad: url => allowed.has(new URL(url).host),
    // `at`: the card, in the view's coordinates. `all`: every such picture in the canvas.
    ask: async (url, at, all) => askReader(url, at, all),
  }}
/>
```

Give a new `mayLoad` when an answer changes, and the canvas is drawn again.
Without `ask` the card says the image isn't loaded; without `remoteImages`,
none is. `CanvasNodePreview` takes the same. `webPictures(document)` lists the
addresses. The GTK view draws no pictures, so it loads none.

### macOS (`react-native-macos`)

RNGH on macOS can't see trackpad multi-finger gestures
([RNGH-macos limitation](https://github.com/software-mansion/react-native-gesture-handler)),
so the library ships a small Swift `RCTEventEmitter` module
(`WorkspaceJsonCanvasGesture`) that hooks the raw AppKit event stream
(`NSEvent.smartMagnify`, `NSEvent.scrollWheel`) and forwards events to
the renderer. **It's autolinked via `react-native-jsoncanvas.podspec` —
the only thing you do as a consumer is run `pod install`.**

```sh
cd macos && pod install
```

After that, the canvas gets two-finger pan and Smart Zoom for free.
There is no JS-side opt-in, no `<GestureHandlerRootView>` requirement
beyond what RNGH already needs, and no platform flag to flip.

#### Escape hatch: bring-your-own scroll bridge

If your app already ships its own scroll-wheel native module (Workspace
does — its bridge is scoped to a specific `NSView` so the sidebar
doesn't double-trigger), `CanvasView` will prefer it. The convention is:

- Register a `RCTEventEmitter` named `ScrollWheelBridge`.
- Emit `onScrollWheel` events with `{ deltaX: number, deltaY: number }`.

When present, the library's own scroll-wheel monitor stays installed but
the renderer listens to your bridge instead. You don't need to disable
anything; it's a runtime preference.

### Linux (GTK4 + libadwaita, via [GTKX](https://gtkx.dev))

GTK can't host React Native or Skia, so Linux has its own renderer under
the `./gtk` entry point: the same core document model, drawn with Cairo
on a `GtkDrawingArea`.

```tsx
import {CanvasView} from '@workspace.sh/react-native-jsoncanvas/gtk';

<CanvasView source={canvasJson} label="Board" />;
```

- **Gestures:** scroll pans, Ctrl+scroll zooms about the pointer, drag
  pans, pinch zooms. Recentre and fit buttons sit in the bottom trailing
  corner, and the last of the two is re-applied when the view resizes or
  `sidebarShown` changes.
- **Camera:** `initialCamera` restores a saved view; `onCameraChange`
  reports where a gesture or a button left it, once per gesture.
- **Colour scheme:** pass `colorScheme` (`'light'` or `'dark'`) as you
  would to the React Native `CanvasView`, or leave it out and the canvas
  follows libadwaita's `Adw.StyleManager`, live.
- **Draws:** text, file, link and group nodes as coloured cards, text as
  Markdown laid out by Pango, files and links by their name or URL; the
  pictures `picturePath` says where to find; edges with their end styles;
  their labels; the minimap. Not yet: pictures on the web and Canvas Candy.
- **Editing:** pass `editable`, with `documentId` and `onChange`, and give
  what it hands out back as `source`. A press selects a card and a drag
  from it moves it, its corners resize it, a double-click writes in it, or
  makes one on empty canvas. Enter, Delete, Ctrl+D, the arrows and Escape
  do what they say; `ref` has the same and undo and redo. The text is
  written in the editor `renderTextEditor` returns. Only the changed cards'
  lines differ in the text handed out. A canvas that isn't `editable` is
  never changed and `onChange` is never called.
- **Lines:** drag from a dot beside the selected card to another card, or to
  nothing for a new one there; a click on a dot puts a joined card beside it.
  A press on a line selects it, Delete takes it away, and the editor's
  `changeLine` sets its label and arrows.
- **Arranging:** a moved card lines up with the cards in sight, with guides
  drawn; the editor's `color`, `bringToFront` and `sendToBack` do the rest.
- **Menus and opening:** `onMenu` says a menu was asked for (the right
  button, a finger held down, Menu or Shift+F10), on which card or line and where;
  the app shows its own. `onActivate` is a double-click or Enter on a file,
  a link or a group. Where the canvas is only viewed it's one click or Enter
  on any card, text cards too. Menus work there as well.

Peers: `@gtkx/react` and `@gtkx/cairo` (optional, so non-GTK installs
don't fetch them), plus the app's GTKX-generated `@gtkx/gi` and
`@gtkx/jsx` bindings with `Adw-1` bound. Nothing in this repo typechecks
or tests the GTK code, because the bindings are generated in the app;
the app that consumes it does both.

If you link a checkout of this repo rather than installing it, its own
`node_modules` (React included) sits nearer the source than your app's.
Point those peers back at the app: in Vite,
`resolve.dedupe: ['react', '@gtkx/react', '@gtkx/cairo', '@gtkx/gi', '@gtkx/jsx']`,
and the matching `paths` in `tsconfig.json`.

## What's inside

The library exposes three layers:

- **Core** — pure-TS JSON Canvas parser, serialiser, spatial index, and stateful document model. No React, no rendering.
- **Renderer** — Skia-based React Native components (`CanvasView`, `SkiaCanvasLayer`, node and edge renderers) with built-in pan / pinch / double-tap gestures.
- **GTK renderer** (`./gtk`) — Cairo drawing and a GTKX `CanvasView` for GTK4 and libadwaita apps on Linux, on the same core.

The renderer is consumed through `CanvasView`. The core surface (`parseCanvas`, `createCanvasState`, etc.) is exported alongside if you need to inspect or mutate documents independently.

### Markdown in text nodes

In the React Native renderer, text-node bodies are parsed with unified /
remark (`markdown/parseToSegments.ts`) and drawn through Skia's paragraph
API (`paragraphBuilder.ts`), not as native React text components. Going
through Skia is intentional: it bypasses a `react-native-macos` rendering
limitation where native `Text` stops drawing beyond ~1500px from the parent
view's origin, which would otherwise punch holes in any sufficiently large
canvas. (The GTK renderer doesn't draw markdown yet; see [Linux](#linux-gtk4--libadwaita-via-gtkx).)

**Drawn:**

- Inline: bold, italic, code spans, strikethrough, and link text (styled,
  not tappable)
- Blocks: paragraphs, headings, ordered and unordered lists, code blocks
  (monospace, no syntax highlighting), blockquotes, and the text content of
  HTML
- YAML frontmatter is parsed and stripped: the Canvas Candy extension layer
  reads its `cssclasses`, and it is not drawn as content

**Not drawn yet:**

- Tables and images are dropped
- Nested list items are dropped; only the top level of a list draws
- Task-list items draw as plain bullets, without a checkbox

Closing the gap with a markdown document is tracked in
[#88](https://github.com/workspace-sh/react-native-jsoncanvas/issues/88).

## Development

```sh
npm install
npm test          # jest — runs src/**/__tests__
npm run typecheck # tsc --noEmit
npm run lint      # eslint src
```

Tests use a separate `tsconfig.test.json` so the library's main `tsconfig.json` stays free of `jest` / `node` types.

None of these reach `src/gtk/`: GTKX generates its bindings inside the app
that uses them, so the GTK renderer is typechecked and tested by its
consumer (Workspace's Linux client). See `AGENTS.md`.

### Example apps

Example harnesses live under `example/` and follow the org's standard layout
(mirrors `react-native-source-editor/example/*`):

- **`example/expo-app/`** — Expo SDK 58 host serving iOS + Android. Uses Expo
  CNG, owned by `expo prebuild` — never run `pod install` (iOS) or hand-edit
  `android/` here manually.
- **`example/macos-app/`** — `react-native-macos` 0.81 host. Tracked in #21.

Each example imports the library through Metro's `extraNodeModules` mapping
back to repo root. Edits to `src/` hot-reload via Metro's watcher.

All commands run from the repo root. Scripts follow
`<form-factor>:<platform>:<mode>` — Metro and dep-install are
platform-agnostic (Metro is just a JS bundler), so they collapse to
the form-factor level; build/run is platform-specific.

```sh
# Shared across iOS and Android (one expo-app, one Metro bundle)
npm run mobile:install                  # npm install for example/expo-app
npm run mobile:start                    # Metro only (after a build exists)
npm run mobile:clear                    # watchman + Metro --reset-cache

# iOS
npm run mobile:ios:dev                  # concurrently: mobile:clear + mobile:ios:run
npm run mobile:ios:run                  # Xcode build + sim launch
npm run mobile:ios:run:device           # tethered iOS device
npm run mobile:ios:run:device:release   # release on tethered device
npm run mobile:ios:prebuild             # regenerate ios/ from app.json (CNG)
npm run mobile:ios:clean                # delete ios/ — pair with :prebuild

# Android (same surface)
npm run mobile:android:dev
npm run mobile:android:run
npm run mobile:android:run:device
npm run mobile:android:prebuild
npm run mobile:android:clean
```

### Playground app (macOS)

A bare-RN + `react-native-macos` harness lives at `example/macos-app/`.
Sibling to the Expo playground; same `CanvasView` + Fit / Recenter shape
and same `hesprs-demo` fixture, but in a vanilla macOS window rather
than Expo.

The native `macos/` scaffold ships with the repo (lifted from the
known-good [`enriched-markdown-macos-harness`](https://github.com/workspace-sh/enriched-markdown-macos-harness)
template — see `example/macos-app/README.md` for the why). No
`react-native-macos-init` step required.

From the repo root:

```sh
# Shared across all desktop platforms (only macos today)
npm run desktop:install         # npm install for example/macos-app (--legacy-peer-deps)
npm run desktop:start           # Metro only on port 8083
npm run desktop:clear           # watchman + Metro --reset-cache

# macOS
npm run desktop:macos:dev       # concurrently: desktop:clear + desktop:macos:run
npm run desktop:macos:run       # xcodebuild + launch (Metro must be running)
npm run desktop:macos:pods      # pod install inside macos/
npm run desktop:macos:clean     # rm macos/build + macos/Pods (cold rebuild)
```

The full first-time setup, in order:

```sh
npm run desktop:install         # postinstall: symlink react-native into example/macos-app
npm run desktop:macos:pods      # generate Pods/ from the Podfile
npm run desktop:macos:dev       # Metro + xcodebuild + launch
```

Port `8083` matches Workspace's `desktop:*` convention, leaving `8082`
free for the Expo playground when both are running. React-version
isolation is handled in `example/macos-app/metro.config.js` —
`react-native-macos@0.81` pins `react@19.1.4` exact, the Expo playground
uses `react@19.2.0`, and Metro forces this app's local copy to win every
resolution.


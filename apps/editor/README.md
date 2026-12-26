# Internal layer editor

A separately built real-map source editor on `@ivanov-gv/map-core`, like the public app. Every build bundles the exact
pinned core; a release refuses any other core root. It changes nothing by itself: edits stay in the browser until
exported as a v3 changeset for the data-owned importer. Before download, the data client validates the changeset's
stable references and reviewed fingerprints against the pinned contract.

## Build inputs

Every Editor build — `build`, `dev`, `lan`, the CI artifact, the dev Pages site, automated tests and the browser suite —
uses the exact core, data and contracts versions pinned in `package.json`. `make -C apps/editor build-release` uses
those pins and refuses another core root.

Run `make -C apps/editor dev` and open the printed local URL. The standalone artifact is `dist/editor`; it is never
included in `dist/web`. Pages serves it at [/editor/](https://ivanov-gv.github.io/cg-map/editor/), which is the simplest
place to install it from. It has no access control, and its data is already public.

The build assembles the pinned canonical editor bundle, version 6, through data-owned tooling. The editor requires
exactly its 12 canonical files and verifies the manifest, byte sizes, SHA-256 and object counts before enabling source
modes. Every object is known by its `entityId`, with an `entityPart` where one entity is stored in several pieces; the
position in a file is never an identity. Selecting an object reads full source geometry and properties, never simplified
tiles. Unknown properties and provenance are displayed unchanged. Source files are never written. Hashing needs a secure
context, so anything but `localhost` must use HTTPS.

The map fills the window. Layers, Tools and Changes open panels over it; on narrow windows they are in the bottom bar.
The Layers button is called after the active layer. Select an object to open the inspector, on the right or as a bottom
sheet. The map moves as far as the object needs to be seen beside it, without a change of zoom; of an object that is too
large for that, the tapped place stays in sight. Its heading and Cancel / Apply stay visible while the fields scroll.
Its × keeps the selection, typed values and geometry preview; a compact button reopens it. Opening another panel keeps
the edit too. The phone inspector follows the visual viewport so the active field and actions stay above the onscreen
keyboard.

## Source layout

`src/` is sorted by feature: `app.js` wires the editor at `src/` root, `app/` holds workspace panels and the list of
layers, `editing/` keeps draft, changeset and review state, `inspector/` owns the property panel, `geometry/` holds
shape math, `layers/<name>/` holds each layer with `layers/shared/` for the registry and shared layer UI, `data-client/`
loads the verified canonical bundle and its editing-rules view and knows how the tiles hold it, `source-data/` adapts
source records, `map-tools/` holds map interaction tools and the preview of applied edits, `offline/` keeps the local
copy while `sw.js` stays at `src/` root for service-worker scope, and `shared/` holds small DOM and hash helpers. Unit
tests go next to their source as `*.test.js`; browser cases that need only a component go next to it as
`*.browser.test.js` and use the harness in `tests/e2e/support` without starting `app.js`. Whole-app journeys live in
`e2e/`; tests that span sources stay in `tests/`; tool tests stay in `tools/`; `npm test` skips `*.browser.test.js`.
ESLint uses this app's `eslint.config.mjs` with the shared rules; `npm run lint` covers the source folders, tools,
tests, `e2e/`, both app configs and that config itself. In `src/`, lint rejects direct `data/` paths outside
`src/data-client/` and verifies data-client named imports against their exports. The two files that the build invents,
the editing rules and the archive name, have a JSON schema next to the client; a test holds each built file to its
schema or to its pinned contract. `make -C apps/editor test` builds first, because those tests read `dist/editor`.

## Layers

The picker has the eleven layers of the wiki's Editor page, in `src/layers/shared/editor-layers.js`. A layer is a task,
not a file: it lists the **object types** that can be picked on it, such as buildings and their entrances, and the
linked types that may change along, such as the municipalities on both sides of a border
([object-types.js](src/layers/shared/object-types.js) says which type an object of a file is). One file can serve
several layers: a bus stop is stored as a place and is edited on Stops, not on Places & points. One object can be on
several layers too, each for its own part of it: a hotel that is a whole building has its walls on Buildings, its number
on Addresses, and what it offers and its symbol on Places & points. Streets, turn restrictions, directions and stop
sequences have no shape of their own and are edited through the object that shows them.

| Layer                 | Picked on it                                             | Source files                        |
| --------------------- | -------------------------------------------------------- | ----------------------------------- |
| Buildings             | Buildings, entrances                                     | buildings                           |
| Addresses             | Whatever has a house number, and separate address points | buildings                           |
| Places & points       | Places except bus stops, buildings that are places       | places, buildings                   |
| Roads & paths         | Roads and bridge decks, and joints with their junction   | roads, bridges                      |
| Parks & green         | Green and protected areas, shade                         | green-areas                         |
| Water                 | Lakes, rivers, the sea                                   | surface                             |
| Relief                | Contours, summits, canyon edges                          | relief, canyon-rims                 |
| Settlements & borders | Towns and their areas, municipalities, the country       | settlements, administrative         |
| Stops                 | Bus stops                                                | places                              |
| Routes                | Lines as stop sequences                                  | transit-routes, with stops as guide |
| Railways              | Tracks, platforms, stations                              | railways                            |

Exactly one layer is active. Its objects have a green outline, applied changes of every layer are amber, the picked
object is red, and an object marked in the field is dashed red with a cross. Guides appear from zoom 15, or earlier on
layers edited zoomed out, and can reveal places below their public threshold. With Edit guides off in Tools, the map
looks as it will after a release, but for the picked object and marks made in the field, and only what it draws can be
picked.

A tap selects through map-core and the guides together ([map-picking.js](src/map-tools/map-picking.js)): what the map
draws of the active layer resolves to its exact source object, a road piece rather than its street, and a guide leads to
its own. A point or line under the tap wins over the area around it. Everything in the picked layer is selectable and
nothing outside it. When a tap still means several objects, a named chooser lets you pick one. Objects in view, in
Tools, lists what a tap could select on screen, with the guides shown or hidden, including co-located places. A bus line
has no shape to tap, so it is listed while it runs through the view, or everywhere if it has no stops yet; use Tab and
Enter or Space. Selecting from a list keeps an unapplied edit until Apply or Cancel. Collecting rendered hits covers the
whole view, so zoom in on dense layers.

Sketches, notes and deletion marks stay in the local draft and wait in Changes under From the field; choosing one opens
its layer, over satellite for a sketch, and Apply becomes Apply and resolve. An export carries the ones that still wait,
so what was collected on a phone can be finished at the desk. They never change a source.

## Editing

The build projects `bundleRules["6"]` from the pinned `@ivanov-gv/map-contracts` package onto the 12 files in the
canonical manifest as `data/editing-rules.json`. It names each file's editable kinds, geometries and facts, and marks
every fact that the pinned schema of the file requires, such as the name of a municipality, because the importer checks
those too. Apply checks these rules locally; the importer remains the final authority. One Apply is one undoable step,
with everything that has to follow: a moved building takes its entrances, addresses and label point along, and a moved
shore changes the land, the municipality and the country with the lake or the sea. Importing a changeset is the
exception to "only the active layer", because it names its own files and is kept as a shared step. After Apply the map
shows the result at once, Changes counts it, and a toast offers Undo.

A property whose rule lists its values is picked from a list, and so is a small range of whole numbers. A free one that
usually says the same things, such as floors, road numbers or the streets around, offers those with Other…
([usual-values.js](src/inspector/usual-values.js)). Names, contacts, house numbers, entrance numbers and heights are
typed. A test keeps every property in one of these groups.

Move, Edit corners and drawing are modes: the inspector shrinks to one bar with Done, and the original shape stays as a
thin dashed ghost until Apply. Whatever goes along with it, such as the roads of a moved junction, is shown in red where
it would be, and the bar says why Apply would refuse it. Moving is a relative drag or swipe that starts anywhere, so
nothing jumps to the contact point. In corner mode a small handle in the middle of a side adds a point. While drawing,
the bar shows the length of the side and the area; Shift keeps right angles, a click on the first corner closes a shape,
a double click ends a line. On a phone drawing uses a fixed cross: move the map under it, then Add. A second finger or
losing the window restores the position from before that gesture.

The magnet takes a dragged or drawn corner of an area, including a hole corner, to a corner of another object of its
file close by, otherwise onto its side, and a moved area with its closest corner. It keeps every new corner off corners
the shape already has, so a later point cannot fold it together. A double click is two taps close together on screen,
whatever each one snapped to, and the point the second tap added is dropped. On a phone a second Add without moving the
cross says so in the bar and adds nothing. A hole corner also stays off the outline the hole cuts. The points of roads
and waterways join others the same way. The `Magnet` button in the modes where it applies shows its state with
`aria-pressed` and is remembered in this browser. What an edit newly overlaps is outlined in blue and counted and named
in the bar and in the inspector; it is not refused, because some sources do overlap
([area-magnet.js](src/geometry/area-magnet.js), [area-overlap.js](src/geometry/area-overlap.js)).

The symbol of an area, such as a hotel, a school or a lake, has a ring of its own on every layer of that area except
Addresses. Move symbol drags it inside the outline; it goes along when the area itself is dragged. A building that is a
place and has no symbol yet offers Add symbol instead.

Deleting asks first at the desk. On a phone it only marks the object; the mark waits locally in Changes under From the
field and changes no source by itself.

Cancel discards the open edit. Escape interrupts a drag, then ends a move or corner mode, then closes the foremost
surface and returns focus to its opener. Apply, Cancel and Delete return keyboard focus to the status message. Switching
layers with an unapplied edit asks whether to apply it, discard it or keep editing. Keyboard shortcuts: `Ctrl+Z` undoes,
`Ctrl+Shift+Z` or `Ctrl+Y` redoes (`⌘` on macOS), outside text fields. Any unapplied edit blocks undo, redo, adding,
export, import and discarding.

If an edit leaves an address outside its footprint, the review panel names it and export stays disabled until it is
corrected.

Pending changes are saved in this browser's localStorage after every change, and a failed save is shown as an error. A
draft that cannot be resumed, because it was made on another version of a source or cannot be read, moves to its own
storage slot, where autosave cannot overwrite it, until you download or discard it. If it cannot even be moved there, it
stays in place and autosave stays off, with a visible error, until you do. Discarding asks first, then saves at once.
The Changes panel compares changed fields beside the change list on wide screens, and opens one change at a time on
narrow screens. Export opens a dialog for the author and reason; import and discard are under Secondary actions.

The map shows every applied edit as the next data release will, on every layer, in Browse and after a reload
([working-map.js](src/map-tools/working-map.js)). The released tiles hide the edited objects, and copies of map-core's
own layers draw them from the working sources; the symbols of places are built again by map-core. How the map looks
stays map-core's alone ([ADR 0051](../../docs/decisions/0051-map-core-defines-the-map-look.md)): the copies are made
from its installed style. [working-map.test.mjs](tests/working-map.test.mjs) builds a release from the same edits with
the pinned data tools and compares the two. An edit that is not applied yet is drawn by the guides alone.

### Larger datasets

`make -C apps/editor measure-datasets` repeats the features of buildings.geojson and roads.geojson and times the real
editor. Measured on 2026-11-07 on a 16-thread machine with software rendering, using the previous 25,213 + 17,881
features:

| Size of both files         | Startup | Open Buildings | Open Roads & paths | JavaScript heap |
| -------------------------- | ------- | -------------- | ------------------ | --------------- |
| Previous: 25,213 + 17,881  | 2.4 s   | 1.5 s          | 0.9 s              | 104 MB          |
| 2 times                    | 2.0 s   | 2.0 s          | 1.5 s              | 78 MB           |
| 4 times                    | 2.6 s   | 3.3 s          | 2.6 s              | 228 MB          |
| 8 times: 201,704 + 143,048 | 3.8 s   | 6.2 s          | 4.2 s              | 595 MB          |

Current sources have 44,228 building records and 26,287 road records; these figures were not remeasured after that
whole-city refresh. Opening a mode grows about linearly, and at 8 times takes long enough to notice but still works. The
heap figures are one reading at an arbitrary moment of garbage collection, so only their overall growth means anything.
This does not measure a phone, or edits and export at these sizes.

### Limits

- What map-core does not draw, such as a border, a town or a separate address point, shows an edit only by its guide.
- Below street scale an edited object can show more detail than a release would, because the tiles simplify shapes and
  leave out minor roads.
- Without a connection and without the downloaded map, Apply and Undo keep the map in the view and drop what was looked
  at before: hiding an edited object makes MapLibre read its tiles again. Download the map before working in the field.
- Only v3 changesets, which name objects by stable identity, can be imported. Drafts of the previous version are offered
  for download and not resumed.
- Zoom levels of towns and summits and stop turn points are recorded but not yet drawn by map-core. The rules allow no
  zoom level for places and stops.
- New bridges, canyon edges and protected areas cannot be drawn: the pinned importer asks how they were found and lets
  no new object say so. The existing ones can be edited.
- An object keeps its kind while its source states a fact that the new kind may not have, such as the river link of an
  area that should be a lake. The pinned importer refuses that change even with the fact taken out.
- A town stays while its streets would share their names with streets that have no town. Give those another town first.
- A border or coastline edit needs `make -C data check-topology` after it is applied. A coastline that the sea, the
  country, its border or a municipality cannot follow is refused; a few detailed stretches are.
- A rule that allows only one turn is shown on its junction and not edited there.
- A phone's own height may count from the ellipsoid, about 40 m above sea level here.
- Buildings without a number are dashed amber while Fill the gaps is on, not on the Buildings layer.

## Install on your devices

The editor is an offline-first app with no accounts. The server is needed only to install or update it: every file,
including the map and all sources, is then stored on the device. Pages has trusted HTTPS, so opening
[/editor/](https://ivanov-gv.github.io/cg-map/editor/) and using Install in Chrome needs no setup.

To run it from your own machine instead:

```sh
make -C apps/editor lan
```

This builds the editor and serves it on port 8443 to your LAN over HTTPS. Keep that port: the browser ties an installed
app to its address, so another address or port is a separate install with separate drafts. A fixed LAN address, reserved
on your router, avoids that. Set another port with `LAN_PORT=`.

Chrome allows service workers and install only on a secure origin, and refuses them over an untrusted certificate even
if you click through the warning. So each device trusts a private certificate authority once:

1. The first run creates it in `~/.config/lan-ca` (`LAN_CA_DIR` overrides that) and prints its fingerprint. It stays
   outside the repository so that other services on your LAN can use it too. Never share or commit `ca.key`.
2. On the laptop, import `ca.crt` as a trusted authority in Chrome, under Settings, Privacy and security, Security,
   Manage certificates. Or use `make -C apps/editor dev` on the machine itself: `localhost` needs no certificate, but it
   is a different address, so it has its own install and drafts.
3. On an Android phone, open `/lan-ca.crt` on the printed URL and accept the warning that one time. Install the
   downloaded file under Settings as a CA certificate, then compare the fingerprint under trusted credentials, and
   remove it if it differs: until then, that download is unverified.
4. Open the printed URL and use Install in Chrome.

These device steps have not been tried on a real phone yet.

The authority's name constraints cover only private addresses (including `fc00::/7` and `100.64.0.0/10`) and
`localhost`, `.local`, `.lan`, `.home`, `.home.arpa`, `.internal` and `.localdomain`. OpenSSL enforces them, as the
tests show, even against a certificate signed with the authority's own key. Other clients may not check them on an
authority you installed yourself, so treat `ca.key` as able to impersonate any site on a device that trusts it, and keep
it private and backed up. It is not encrypted, so that servers can start unattended. The list cannot change later
without trusting a new authority on every device.

Anyone on your LAN can read what this server serves while it runs: the reviewed sources and map, nothing else. It
accepts no writes.

### Offline and updates

The status in Layers says when the copy is saved. A notice on the map calls attention to storage warnings and updates.
Every file is checked against the release manifest before it is stored. A failed or tampered download is reported and
the current version keeps working. The map archive is stored apart, named by its content, so an update with the same map
does not download it again. An update that changes the map needs room for both archives for a moment.

With the server reachable, opening the editor finds a new build and offers Update and reload. It waits while an edit is
open or while applied edits could not be saved. Updating reloads every other editor window too, except one with unsaved
work, which says so and keeps running. A browser also activates a waiting version by itself once every window of the app
is closed, so reopening it can bring the new version without a click. Updating first waits for every window's map to
finish loading, up to 5 seconds: a map read that reaches the current version as the browser stops it would otherwise
hold the update for up to 5 minutes. If that still happens, for example because someone moves a map at that moment, the
editor says to close its windows. No applied edit is lost either way.

A draft resumes only on the same source files. If a new build changes any file you have pending changes in, the whole
draft is set aside for download, as raw draft data rather than a changeset, so export a changeset before updating.
Applying your own changeset and rebuilding always does this. Use one editor window at a time: windows share one saved
draft, and the last one to save wins.

`make -C apps/editor dev` installs the worker as well, so after a rebuild its origin keeps the previous build until you
click Update and reload.

Each device keeps its own drafts. To move work between devices or apply it, export a changeset on that device, then
import it on another or apply it on the machine with the repository.

## From export to reviewed sources

Export downloads a v3 changeset with base hashes, fingerprints and full before/after objects; each changed file can also
be downloaded as GeoJSON for inspection. Import resumes a changeset on the same snapshot, and is refused whole on any
mismatch.

The data project checks and applies a changeset with `applyPendingChangeset` in its `tools/pending-bundle.mjs`. It has
no command for that at the moment: #816 designs the new import. This app's tests give real edits of every layer to that
function, in the exact version that the app pins (`tests/importer.mjs`). They need Python with the packages of
`data/tools/requirements.txt`; `PYTHON` names another interpreter.

Local `make verify PKG=apps/editor` and `make -C apps/editor e2e` after runtime changes are optional for iterating; the
pre-push hook runs the checks selected by the pushed diff (no browser suites, `make check` on failure). GitHub's PR run
gates the merge. The browser suite covers both URL prefixes. Sources and their provenance stay with data; the bundle
contract lives in packages/contracts. This app has no editorial API.

The default preview uses a separate deterministic port/origin from the public app, preserving that app's service worker
and offline caches. The editor's own worker keeps its caches under an `editor-` prefix and never touches another app's.

# 0057: Editor layers hold object types

## Status

Accepted. Implements [#825](https://github.com/ivanov-gv/cg-map/issues/825),
[#826](https://github.com/ivanov-gv/cg-map/issues/826) and [#889](https://github.com/ivanov-gv/cg-map/issues/889).
Changes how [ADR 0038](0038-editor-layers-span-files.md) defines a layer and how it draws an applied change.

## Context

The canonical files store each fact once. Bus stops are places, entrances and address points are in the buildings file,
and one shoreline belongs to the land, the sea, a municipality and the country. ADR 0038 defined a layer by its files,
which no longer works: Stops and Places share a file, and Buildings and Addresses share another. One layer per file, the
first version on canonical data, lost the task-shaped layers of the wiki's Editor page.

ADR 0038 also drew every applied change in the map's own cartography, by drawing whole changed files. The canonical
files are too large for that on a phone, and since [ADR 0051](0051-map-core-defines-the-map-look.md) map-core alone
decides how the map looks. The first version on canonical data therefore marked an edit with guides only, so a moved
symbol stayed at its old place on the map until the next data release.

## Decision

- **Every object has a type**, such as building, entrance, place, stop, road, junction or municipality, derived from its
  file and facts in one module. Layers, names, forms and behaviors are keyed by type, never by file.
- **A layer lists types**: those that can be picked on it, those that only change along, and those that are only shown.
  The layers are those of the wiki's Editor page. A command or undo step may change only the types of its layer.
- **An object can be on several layers**, each for its own part. A hotel that is a whole building is one source object:
  its walls are edited on Buildings, its number on Addresses, and its details and symbol on Places & points.
- **A tap means one object**: what map-core draws of the layer, resolved to its exact source object, or what has a guide
  there. A point or line wins over the area around it. An area full of other things, such as a municipality, is picked
  by its line alone.
- **An applied change is drawn as the next release will show it.** The released tiles hide the edited objects, and
  copies of map-core's layers draw their working state; map-core's own functions build the symbols of places again. A
  test makes the next release from the same edits, with the pinned data tools, and compares it with the map.
- **That is a narrow exception to ADR 0051**, which leaves the Editor the preview of an edit in progress, but no layer
  that draws map content. The owner asked to see an applied edit as the map would look, and only map content can show
  that. ADR 0051 keeps the look in one place, and it stays there: the Editor adds copies of map-core's installed layers,
  the place layers that map-core gives for the edited places, and nothing else, for edited objects alone and until their
  release. A test fails for any other layer or look.
- **Guides only mark objects**, those with an applied change in amber, and can all be hidden. The selected object is
  marked in the same way: map-core's own highlight would show the released shape and not the edited one, so the Editor
  does not install it.
- **The Editor's rules view marks what the file schemas require.** The pinned rules leave out some facts that the
  importer then misses, and one of them refuses a whole changeset. The next Contracts release should state them itself.
- **Field items travel in the changeset** (contract version 3), so a phone can hand its sketches, notes and deletion
  marks to the desk. The importer applies none of them.

## Consequences

- A new kind of object needs a type and a layer, and works with every shared part after that.
- An edit can reach several files that share points, and is still one step, one undo and one changeset.
- An edit of what map-core does not draw, such as a border, a town or a separate address point, is visible by its amber
  guide alone, as the release will not show it either.
- Below street scale an edited object can show more detail than a release, whose tiles simplify shapes and leave out
  minor roads.
- A change of map-core's style reaches the preview with the next pin, without a change in the Editor.
- Drafts of the file-based layers cannot be resumed. They are offered for download.

# Point selection and route endpoints

Serves [US-04](../user-stories/user-stories.md), [US-05](../user-stories/user-stories.md), and
[US-06](../user-stories/user-stories.md): a person can judge a listing, understand the actual map object they selected,
and deliberately use that location as a From or To endpoint. The selection, detail, highlight, and endpoint behaviors
below support those outcomes; they do not add reverse geocoding or invented place data.

Click or tap a rendered canonical map entity, a directory result, a route endpoint, or a bus stop to open the details
card with From and To actions. Choosing an action copies its name and WGS84 coordinates into session state, draws A
(From) / B (To), opens the route card, and closes the place card. Closing the route card removes both endpoints. Closing
the place card or changing map layers does not remove chosen endpoints. With both endpoints selected, the
[route planner](routing.md) calculates the selected mode. Reloading clears the selection. A tap without a canonical hit
can still supply a transient “Map point” endpoint; it does not create or persist a catalog entity.

Route endpoints and bus stops win first; canonical address and entrance hits also take priority over Web-owned search
markers. Map-core's hit tester and `listingsAtHits()` resolve basemap and search-marker identities; Web applies its
selection priorities and selectable-entity policy to those listings. A listing hit selects its first active identity
without a chooser. A rendered building-number label selects its canonical building owner; map-core owns label visibility
and scale. Places are not clustered; a place below its [visibility level's](poi-visibility.md) zoom is reached through
the directory list. Web leaves incidental canonical hits unselectable: buildings and places are direct owners; bridges
are meaningful map objects; paths, tracks, service roads, green/water areas and streets need names; protected areas stay
meaningful without names; address points and entrances need recorded address facts. Road hits select their map-core
owner: ordinary roads use the linked street, while a bridge-deck hit uses the bridge. No reverse geocoder,
polygon-address inference, or map-layer-ID identity is used. See [building numbers](../../map-data/building-numbers.md)
for the canonical address data and placements.

The same card and actions work for directory results. Card content comes from the resolved entity's facts and links;
addresses follow their canonical street link, and source links preserve the stable entity ID. Bridge cards use distinct
street names linked from deck roads, joined with “ / ”, or “Bridge” when none are named; details retain the bridge
Entity ID. Bus-stop details use the dated ePodgorica snapshot. All selection works with the downloaded offline map;
From/To are independent of live bus availability. Coordinates come from a place or stop placement when one exists,
otherwise from the rendered hit.

The basemap archive is unchanged; Web consumes the pinned catalog and does not load a separate building-label index or
entrance overlay. Browser coverage exercises canonical entity hits, stops, directory selection, endpoint
replacement/clearing, and offline interaction. Module responsibilities are documented in the
[web component README](../../../apps/web/README.md).

## Card content

The first tap or click opens the card directly; there is no preview or second “More details” action. Its header shows
the category/type, the subject name and a short subtitle. From/To stay below the header. One source line names the
recorded source and published snapshot date, and adds “Hours are as recorded, not checked.” when hours are shown. OSM
cards use the release manifest's snapshot date; bus-stop cards use the dated ePodgorica snapshot.

Named sections carry only recorded facts. A POI gets **Location and contacts** (address, coordinates, phone, website and
source link), **Opening hours**, and **Nearby** with up to three other already loaded directory places within 500 m
(each shown as name · category · rounded distance). The source link carries the POI's canonical Entity ID. Hours keep
their weekday labels; an unsupported expression is shown exactly as recorded. Buildings, addresses, streets and other
map entities get their recorded type, stable ID, linked entity IDs and available address/contact facts. There is no
footprint-derived address association, entrance overlay, or point-in-polygon “inside this building” list. Missing facts
omit their row or section rather than claiming a value is absent in the world.

The topmost rendered marker selects its first active place; other selectable map hits resolve to their canonical owner.
Picking another subject replaces both the card and its highlight. Close or Escape clears the inspection highlight while
leaving the query, category and any planned endpoints unchanged. Card composition is shared with
[the interface](interface.md#selected-object-card-content); browser acceptance is in
[the place-card coverage](../../../apps/web/tests/e2e/interface.spec.mjs).

## Tap and zoom gestures

Map point selection waits 500 ms, matching the bundled MapLibre tap-drag recognition window. A second touch/mouse press
cancels the pending point action. Double-click/double-tap, panning, two-finger pinch, touch cancellation and map removal
cancel it too, so those gestures never open a card or select a point. Native double-tap zoom and one-finger
tap-then-drag zoom retain their default handlers; no touch defaults are prevented. Directory result buttons still open
details immediately. Mouse and native touch browser tests cover the distinction.

## Entity highlight

The shared map runtime highlights the canonical `entityId` resolved from the rendered hit, including geographic features
represented across multiple tiles. Web requests and clears that highlight through map-core; it does not filter Web-owned
layers by tile feature IDs or synthesize geometry. A selected directory place uses the same canonical identity. Closing
the card or choosing From/To clears the inspection highlight. Route endpoints keep their separate A/B markers, and bus
stops remain Web-owned transport interactions. Selection uses local data and works offline.

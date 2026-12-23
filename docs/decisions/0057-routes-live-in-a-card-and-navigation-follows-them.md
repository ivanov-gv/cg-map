# 0057: Routes live in a card, and navigation follows them

## Status

Accepted.

## Context

The owner asked in December 2026 for walking, bus and car routes, for a screen made only of the menu button, the left
dock, the search bar with results, two buttons at the bottom right (orientation and location) and cards pulled up from
the bottom, for routes drawn exactly as they are travelled, and for navigation like in a GPS navigator: a third-person
view with an arrow that follows the position and direction.

Before this change a route had its own floating panel, a bus leg was a dotted line between stops, and the
[Travel story](../ui-ux/user-stories/travel.md) left a camera that turns with the person to a separate decision.

## Decision

- A route is shown in a card with the same shell, steps, gestures and history as the place card. Planning and navigation
  are two contents of that one card. At most one card is visible; a place covers a route and does not close it.
- The orientation button is the only new control on the map. It turns the map north up, and while navigating it switches
  to the view that turns with the person and back.
- A bus leg is the part of the line's street path between the two stops. All stops of a pattern are placed on the path
  together, in order, and by the side of the street and the scheduled times where the path passes a stop more than once.
  A leg without a street path stays a dashed line and says so.
- Navigation follows the planned route and never replaces it by itself. A new route needs a press, because it sends the
  position to the external provider.
- Progress can move along the route only as far as the person moved, and the direction of travel decides between two
  sides of one street. The nearest point alone is not used, because routes use one street twice.
- The map tilts, turns and moves through the existing location follow, so there is still one position watcher and one
  owner of the camera. MapLibre's gestures stay unchanged ([ADR 0015](0015-maplibre-gestures-unchanged.md)); moving the
  map pauses the follow.
- An arrow needs a trustworthy direction: the device's own while it reports movement, or a movement larger than the
  uncertainty of the fix. Without one the position is a dot and the map faces along the route.
- Nothing about a journey is stored. A route in use stays in memory when the connection drops.

## Consequences

- One card shell serves places, planning and navigation, so a change to its steps or gestures affects all three.
- Tolerances for leaving the route, arriving and trusting a direction are chosen from typical phone accuracy and
  emulated drives. They need checks on real phones, on foot, in a car and on a bus.
- A browser gives no position in the background, so navigation works only with the app open. The screen is kept on where
  the browser allows it.
- Turn instructions come from the public routing provider. Its answers are validated, but its availability and wording
  data are outside our control.

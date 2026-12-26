# Interface: laconic, stable, map first

Status: approved on 3 November 2026 and implemented in the web source. The earlier illustrative draft established the
composition; the application uses real directory data, device positioning, optional layers, and verified offline
downloads. Selected-card content was restructured on 19 November 2026 (issue #249); on 20 November 2026 the Desktop card
became a bottom panel (issue #250) and then a fixed floating card (issue #282), while Mobile and Flip kept their
geometry. On 20 November 2026 the phone card gained Peek, Full and Fullscreen (issue #251) and its drag became a
continuous, top-edge-driven model (issue #265); Flip gained its own two-step card (issue #252), and the Desktop floating
card stayed unchanged. On 21 November 2026, issue #288 gave Flip a top-row query chip beside the active category chip,
issue #294 kept the Mobile chip visible through Peek and Full, hiding it only in Fullscreen with the header, the
foldable-phone rule (issue #290) made Mobile and Flip follow the screen live while keeping and mapping their state, and
issue #309 kept every place rendered during a query, so only results gain highlights. This does not claim deployment or
completion of Discover’s missing geographic data. Browser acceptance and physical-device evidence are recorded
separately below.

This document owns control layout, wording, and expansion behavior. [Discover](../user-stories/discover.md) owns the
geographic scene and honest location semantics; [Understand](../user-stories/understand.md) owns selected-object
details. [Plan](../user-stories/plan.md) covers journey preparation and route readiness;
[Travel](../user-stories/travel.md) covers live route-following and finishing. Preserve the capabilities in
[user stories](../user-stories/user-stories.md) while changing their presentation.

[Stable POI visibility](poi-visibility.md) retains these search controls and map focus. Its levels still decide ordinary
markers; an explicit query or a category other than **All** is the narrow #263 exception that also draws every in-view
result marker and rings it. A query only adds those marks: every place stays on the map unless a category other than
**All** hides it. This refines marker admission, not the dock or mobile composition.

## User outcomes served

These controls exist to help people find a known place (US-02), discover nearby options (US-03), inspect and set journey
endpoints without losing them (US-04–06), compare the bounded imagery sample (US-10), prepare for offline use and
recover from failure (US-11–12), and understand current-position state (US-13). The requirements below constrain how
those tasks are presented; they are not extra goals detached from the story baseline.

| Interface area                  | Story basis     | User purpose                                                                                             |
| ------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------- |
| Opening view and location       | US-01, US-13    | Orient on the map and understand whether the displayed position is usable.                               |
| Search, results, dock           | US-02–04        | Find and inspect a relevant listing without losing context.                                              |
| Layer and download controls     | US-06, US-09–12 | Keep journey state while inspecting a layer, checking transport, or preparing/recovering offline access. |
| Honest states and accessibility | US-11–13        | Understand limits and recover without misleading status or inaccessible controls.                        |

## Intention

**Let me read the map immediately, then reveal useful controls where I already expect them to be.**

A laconic UI earns its space through an action, information needed for that action, or essential geographic context.
Visual quiet comes from removing redundant controls and wording, grouping related actions, and keeping their positions
stable. A short interface still needs understandable symbols, accessible names, truthful state, and recoverable errors.

- Make the map the principal content. Keep results and optional controls closed on opening.
- Prefer a recognizable pictogram with a short label to a heading, explanatory sentence, and separate control.
- Reveal optional controls through one flat dock. Mobile search started with the dock closed uses a compact results
  bubble so the map stays usable; desktop search remains inside the dock. Avoid menus within menus.
- Keep controls still. Opening, filtering, loading, and empty results must not rearrange unrelated actions.
- Remove slogans, obvious instructions, duplicate headings, and routine status prose. Show explanation when it helps
  someone resolve a specific failure or understand a selected object.

## UI-01 Opening view

Show the map, one combined burger/search bar, icon-only orientation and location buttons, a metric scale, a small
"OpenStreetMap" credit below the scale bar, and full attribution in the left dock footer (per
[ADR 0016](../../decisions/0016-map-attribution-in-the-left-dock.md)). That footer starts with the app name and version,
then the short build commit when the build knows one, followed by the licence credits on the same line. The line never
wraps; when it cannot fit, including on a Flip cover screen, only the version part is shortened and the licence text and
links stay complete. Current behavior: the scale bar and its credit keep one position, the map's bottom-left corner, on
every device and in every card, search, dock and keyboard state. They are part of the map, so a card, search panel or
Left Dock drawn over that corner covers them; the orientation and Locate buttons rise above a Desktop card only when the
card reaches their column. Default geographic content remains governed by Discover; simplifying controls does not remove
roads, buildings, addresses, terrain, or scale-appropriate places.

The dock starts closed. Do not show a result list, expanded map key, location text banner, download promotion, About
block, tagline, floating route panel, or dedicated Country overview / Return to Podgorica buttons. Pan and zoom retain
access to country and local context. Search categories and results appear after opening the dock or using search.

## UI-02 One header, expanding dock

The burger and search form one shared header. When closed, that header floats over the map. When open, the left dock
extends behind and below it, and the header belongs to the dock.

At a fixed viewport, both states MUST have identical header coordinates, width, height, padding, border, corner radius,
icon positions, and text baseline. Do not move the header beside the dock, replace it with another input, or turn its
rounded shape into a different toolbar. Preserve query, category, focus, and text selection through expansion.

Keep the dock attached to the left edge rather than presenting a floating bubble or bottom sheet. The same rule applies
on phones; viewport changes may adapt dimensions, but opening alone must not change the outer header geometry. The
burger toggles the dock, with an accessible name and expanded state. Escape closes it and returns focus appropriately.

### Search bar states

The same three states apply on every device:

| State  | Bar                    | Results                                          |
| ------ | ---------------------- | ------------------------------------------------ |
| Empty  | Placeholder only, no × | Closed; the map is unobstructed.                 |
| Open   | Placeholder and ×      | Nearby list, nearest first, shown with no query. |
| Filled | Query and ×            | Results for the query and the active category.   |

The × keeps its box in the bar in every state. Where a state shows no ×, the button is hidden from sight and from the
accessibility tree, so the input's box never changes when it appears.

On Desktop and Mobile, × acts on state, not just on text. In Filled it clears the query and keeps the results open,
leaving the bar Open. In Open it closes the results and the place card and returns to the map, leaving the bar Empty.
With the dock open, the same sequence applies: Filled → Open keeps the dock and its results; Open → Empty closes the
dock and the card. Focus and query survive opening and closing the dock. Flip is the documented exception: Open shows no
×, and Filled × clears only the query; its Icon Button owns dock closing.

### Desktop search bar

On desktop (viewport ≥ 721 px), the search bar is 60 px tall. With no query and the dock closed, a row of floating
category chips appears under the bar; each chip floats with its own shadow, and the row scrolls horizontally when it
overflows. Focusing the field opens the joined Search panel even with no query: the row becomes categories above a
scrollable results list under the bar, as one card, and × appears at the right of the bar. Typing keeps the panel open
in Filled. The chips are the same row as the dock categories, not a second row: opening the dock keeps its horizontal
scroll position and active chip, and query and focus stay with the field. Pressing a chip filters the map's places and
reveals the results, exactly as a dock category does. While a Desktop place card is open, the joined panel keeps its
content height and is capped 16 px above the card: a short list stops higher, while a long list scrolls inside the cap.
At 1440×900 that cap ends at y 612, with the floating card starting at y 628.

When the dock is open, Escape closes it. When the dock is closed and there is a query, Escape clears the query and keeps
the search field focused, leaving the results Open. A second Escape closes those Open results, matching ×. Tab reaches
the menu button, the input, the clear button, and the category chips. The dock remains available via the burger for
layer and download controls.

On phones, activating search instead of the burger follows the compact-search behavior below. The shared header stays in
place in both modes; using search must not implicitly open the full dock.

### Mobile search bar

On phones (viewport ≤ 720 px), the search bar is 44 px tall — smaller than the 54 px base and the 60 px desktop bar. It
spans the screen width minus 12 px gutters on each side. The icon and font are smaller, and touch targets remain at
least 40 px. The categories row is hidden on the main screen to save space; it becomes available inside the open dock
and the search bubble. Focusing the field with the dock closed opens that bubble in Open, with × and a nearest-first
nearby list, without opening the full dock. The input uses `enterkeyhint="search"`; pressing the phone keyboard's Search
key blurs the field to hide the keyboard while leaving the query, results bubble or dock list, and place card unchanged.
Enter that confirms an IME candidate is not the Search key and leaves the field focused. Desktop Enter behavior is
unchanged.

### Flip search bar

On flip cover screens (viewport ≤ 400 px wide and ≤ 400 px tall), the search bar shrinks to the menu (hamburger) button
on the main screen — the bar's bounding box is at most the menu button width plus 16 px of padding. The search field and
categories are hidden to conserve space on the small display. When the user opens the dock, the search bar spans the
full width again (as on mobile), and the search field becomes visible and usable. The dock's results with no query make
the bar Open, but Flip shows no × in Open; typing makes it Filled and reveals ×. That × clears the query only, keeping
the dock and its results open. It never closes the dock or the place card: dock closing belongs to the header Icon
Button, whose three-state cycle is described below. The categories row follows the same dock-open behavior as on mobile.
With the dock closed, an existing query is represented by the top-row query chip described below.

Current behavior: an active query or category marks every in-view result exactly as on every device, both while the dock
is open and after its Close step hides the list. Closing the dock keeps the query and category; clearing the query alone
keeps an active category's marks, and removing the category then clears them.

### Active category chip (issue #268)

An active category (never **All**) shows a × inside one green pill in every category row: the desktop floating row, the
joined search panel, the dock and the phone bubble. The pill is 40 px high with a 20 px radius, 14 px left padding, 10
px right padding and a 6 px gap. The label and its × are separate native buttons with accessible names; the × is named
"Remove category _name_" and has a 40 px touch target inside that pill. The standalone map chip uses the same pill
design. The × returns to **All** without clearing the query and without losing the row's scroll position.

When the row is off screen, green chips stand in for it. On Mobile (≤ 720 px, excluding Flip) the active category chip
sits 8 px below the search bar, aligned with its left edge, while the dock and search are closed; a tap on its label
opens the Search Bubble with that category. It is hidden for **All**, while the bubble or dock is open (their own row
shows the chip), and under a Fullscreen place card, which hides the header too. A place card in Peek or Full leaves the
chip in place above the card, so the active filter stays visible after a map pick. Desktop adds no standalone chip: its
floating row already shows the active chip in its place.

On Flip the standalone chips form one row beside the Icon Button (issue #288). The row starts 8 px right of the 44 px
button, its 40 px pills are vertically centred with the button, and it ends 12 px from the right edge. The active
category chip occupies that row whenever a category other than **All** is selected. A separate query chip appears
whenever a query exists; with **All** active it sits directly right of the Icon Button. Both pills are 40 px high with a
20 px radius; the query label uses typographic quotes (“…”), clips with an ellipsis when long, and is named
`Search: <query>`. Its × is named `Clear search <query>` and clears only the query, keeping the category and refreshing
highlights. The category × returns to **All** and keeps the query. Tapping either label opens the dock's list screen
with the same filters. Both chips are hidden while the dock or search bubble is open and while any Flip place card is
open, including Peek.

### Full-screen dock on Mobile and Flip

On Mobile (viewport ≤ 720 px) and Flip (viewport ≤ 400×400 px), opening the dock makes it cover the entire layout
viewport — from top 0 to 100dvh, full width, with no map visible around it. The search bar row stays at the top, full
width with its gutters. The dock content ends above the keyboard because it uses the keyboard-aware visible viewport
variables (--visible-top, --visible-height). While the dock is open, the route card is hidden under it. On Mobile,
opening a place from the list switches to the search view with the card (`placeCardOpened` in interface.js calls
`setView('search')` when the dock is open). On Flip, choosing a place closes the dock and opens the card in Peek; the
Icon Button becomes × and returns to the same dock list. The menu button closes the dock on Mobile; on Flip the icon
button's Close state does it, as described below. The place card and route card keep their current behavior when the
dock is closed. Desktop keeps the side dock unchanged (narrower than the viewport, with the map visible beside it).

### Flip three-state icon button

On Flip, the menu icon button (#menu-toggle) cycles through three screens:

1. **☰ Menu** (dock closed): tap opens the full-screen dock showing the search field, categories, and results list.
2. **◇ Modes** (dock open, list screen shown): tap shows the modes menu — Satellite and Transport tiles side by side,
   the "Download for offline use" button, and the one-line version/licence footer. The search field stays in the header,
   and the categories row remains visible above the tiles. Everything fits without scrolling at 374×241, 340×250 and
   340×340.
3. **× Close** (modes screen shown): tap closes the dock and returns to the map. The next time the dock is opened, it
   shows the results list again.

On the list screen the modes footer (Satellite, Transport, Download and the attribution line) is never shown, whatever
the number of results; an empty result shows the normal "No places found" message in the list area. Keyboard and other
viewport changes must not reveal the footer there. Only ◇ Modes shows it, and that screen is unchanged.

Each screen has its own icon (☰ from `#i-menu`, ◇ from `#i-modes`, × from `#i-close` in the SVG sprite), an accessible
name ("Open menu" / "Show map modes" / "Close menu"), and `aria-expanded` on the dock reflecting whether it is open. The
old minimizable footer handle (#footer-toggle) has been removed and replaced by this cycle.

On the modes screen, focusing the search field or typing a query switches back to the list screen, showing filtered
results and updating the button icon to ◇ Modes.

The same Icon Button serves an open place card. While the card is visible it shows × and is named **Close details** in
Peek or **Back to summary** in Fullscreen. Browser Back and a tap on that Icon Button use one shared history step: from
Fullscreen both return to Peek, and from Peek both close the card and its red selection, returning to the dock list if
the card began there or to the bare map otherwise. The screen-reader close button remains in the card, focus returns to
the Icon Button or the originating list row, and the active-category chip stays hidden while any Flip card is open,
including Peek.

**Compact layout for real Flip screens** (issues #161, #268): the real Flip cover screen is about 340×250 CSS px
(shorter than the 340×340 used in earlier tests). At that height the layout is compacted so at least 3 result rows are
fully visible when the dock shows results: the search bar uses an 8 px top inset (instead of 20 px), inactive category
chips are 30 px high with tight padding while the active pill stays 40 px, and each result row is about 37 px (24 px
symbol, 13 px name, 10 px kind/distance with ellipsis). When the modes menu is shown, layer tiles are compact (icon and
label in one row, ~40 px high) and the Download button is ~40 px so Satellite, Transport, Download and the attribution
line all fit without scrolling. At 374×241 and 340×250 the footer keeps the app version and the full licence on one
line, dropping the short commit because the full text cannot fit. These sizes are tested at 374×241, 340×250 and
340×340.

### Fold and unfold (issue #290)

Current behavior: folding or unfolding between Mobile (for example 412×840) and Flip (340×250) changes the layout live,
in both directions and any number of times, without a reload. The camera, query, active category, visible result
highlights, selected object and open place card are kept. One device class from the shared media queries drives the
visible controls, dock screen, card step and history steps, so nothing from the outgoing layout stays on screen. A
viewport change does not move the camera and drops a pending result reveal; a later explicit selection resumes ordinary
result framing.

- The opening view maps to the other layout's opening view.
- Mobile search or dock maps to the Flip dock's list screen. Unfolding the Flip list **or** modes menu maps to the
  Mobile dock. The query, category, result order and highlights continue from the same state.
- Active category and query state continue in whichever layout shows them. With the dock closed and no card, Flip shows
  both top-row chips; unfolding shows Mobile's standalone category chip instead. A panel or card hides both Flip chips.
- A card stays open through the switch. Mobile Peek becomes Flip Peek, Mobile Full becomes Flip Peek, and Fullscreen
  survives in both directions as Fullscreen. Flip Peek becomes Mobile Peek, and Flip Fullscreen becomes Mobile
  Fullscreen, including when the Flip step was reached by a pull. On Flip the card owns the screen and its dock is only
  the return target; unfolding restores Mobile's results behind a card that came from search or dock, or its bare map
  behind a card picked from the map.

## UI-03 Results scroll; options stay at the bottom

The full dock has three areas: the shared header, a flexible scrolling area for categories/results, and a bottom area
for optional layers and the offline action. Everything is accessible together without nested menus. The burger opens
this full dock on desktop and phone; desktop search also uses it, and so does phone search started with the dock open.

Neither the Satellite nor Transport toggle moves the camera.

The bottom area's lower edge stays anchored to the dock bottom. Zero, one, or many matches, a loading state, and an
error must not move those options up or down. Results scroll independently when they exceed the available space. An
active download may need more room for progress/cancellation, but its lower edge remains anchored.

Retain all supported categories and directory/search semantics from the baseline. The category strip starts with an
**All** chip, which is pressed whenever no category is selected; every device uses that same state. Pressing the active
category again, or its ×, returns to **All** without clearing the query; the × keeps the row's scroll position. Choosing
a result opens that place's details in the floating card, clear of the dock, and the dock and results stay open. Moving
or closing the dock does not clear the query, select route endpoints, or start a route. While a chosen place's details
are open, the result list keeps its order. Choosing From or To closes the dock or search, because the route card
replaces them on the map. The category strip and the place card show no scrollbars; both still scroll.

### Desktop selected-object card

On Desktop (> 720 px) the card is a fixed floating sheet: 1000 × 252, with an 18 px corner radius and a 20 px gap above
the bottom edge. It uses #FFFFFC fill, a 1 px #E3E6DC border and a 0 -8 32 #243F37 shadow at 8%. Its height is clamped
to `min(252px, 45dvh)` so short windows keep the map reachable. Opening the dock moves the card but does not resize it:
with the dock closed it is centered on the screen (x 220 at 1440 px wide), and with the dock open it is centered in the
map area right of the dock (x 420 at 1440 px wide). Narrow windows keep 20 px side margins in the area being centered in
and shrink the width only when that area cannot fit 1000 px. A click on another map object swaps the card to that
object.

A visible plain 40 px ×, with no fill and a #243F37 stroke, stays pinned at relative (940, 20) while the content
scrolls. It closes the card, returns focus to the chosen row and leaves the results open. While the card is open, the
joined Search panel keeps its content height and is capped 16 px above the card: at 1440 × 900 a one-result panel ends
well above that cap, while a long list scrolls down to it. Locate stays 20 px from the bottom right and rises 16 px
above the card only when the card reaches its column, as with the dock open; the orientation button moves with it. The
scale bar and OSM credit stay fixed in the map's bottom-left corner in every search, dock and card state. The card,
panel or dock may cover that corner because those controls belong to the map; only the orientation and Locate buttons
move for the card. The card frame does not scroll, its inner layout does, and the page itself does not scroll.

Content uses three explicit columns of 280, 270 and 260 px at relative x 32, 352 and 662, all starting at y 28: identity
(eyebrow, name, subtitle, a 16 px gap, From/To buttons and the source line), Location and contacts or the building's
Addresses and Entrances, then Opening hours with NEARBY or Inside this building. Any other section uses the last column;
weekdays sit left and hours are right-aligned there. Each details column stacks independently rather than sharing rows.
At card widths 561–780 px the layout changes to identity | all sections; at 560 px and below it becomes one column.

### Selected-object card content

Mobile and Flip keep their own position, size and state machine (Flip's two steps are described above); Desktop uses the
floating card described above. Card content is shared by every device. The header carries the category/type eyebrow, the
subject name and an optional short subtitle. The From/To actions stay in place below the header, followed by one source
line with the recorded source, its snapshot date and, when hours are shown, the note that hours are as recorded rather
than checked. Named sections below hold only rows supported by the data:

- A POI uses **Location and contacts** (address, containing building, coordinates, phone, website and source link),
  **Opening hours**, and **Nearby** when other already loaded directory places lie within 500 m. Nearby lists up to
  three as name · category · distance rounded like a result row. Hours keep weekday labels or the recorded expression.
- A building uses **Addresses**, **Entrances (marked on the map)**, **Inside this building** and **Details**. Entrance
  rows lead with the labels shown on the map, and inside-place hours keep their weekday labels or raw expression.
- Other map objects use **Details** with the attributes appropriate to what was shown.

A section or row is omitted when its fact is absent; the card never substitutes “not recorded” text. Nearby is absent
when no other loaded place is within 500 m, and a recorded containing building address stays with the current selection.
This serves US-04 and US-05 by making the selected subject and its evidence readable in one view, while From/To remain
explicit planning actions. Closing the card clears the inspection highlight and keeps the query, category and endpoints.

The search field shows focus through its caret and a neutral change to the shared bar's border, not the generic focus
ring. Other controls keep the ring.

### Search moves the map only for a chosen result

Opening search, typing, and choosing a category leave the camera still. Choosing a place, building, or address result
moves the map only if that result is outside the focus zone: the inner 75% of each uncovered map rectangle. A phone card
shortens the uncovered map, while a floating Desktop card splits it so a result beside the card can stay visible. A
result outside the zone is centered in the uncovered area. Below street level (zoom 15), a chosen result also zooms in
to it, because a pin with no streets around it is not useful. A tap on another map object, such as a building or stop,
still centers that object. The camera also stays still while the phone keyboard is open; the result is checked again
once it closes.

Omit the result count, “nearest first” caption, and Reset action. Tapping the active category again returns to All
without clearing the query; the search field's own clear action removes the query. Use readable result rows with 16px
names and at least 76px height.

### Search result kinds and visible highlights (US-02, US-04)

Current behavior: with the **All** chip active (no category filter) and a typed query, the nearest-first list combines
matching places, named canonical streets, and locatable canonical `building` and `address` entities that have an
`addr:housenumber`. A linked named street joins the row label to its number; without a street link the row is labeled
`Building <n>`. Entrance `ref` values, including section labels such as `Lamela 2`, are searchable through their linked
building row. Every row keeps its canonical owner ID and uses the pinned locate point. Matching is local and lexical,
using the existing Latin/Cyrillic normaliser; it does not imply a ranking service or an authoritative address identity.
An empty query keeps the nearby place list, and choosing any category lists places only.

Every matching building or address whose canonical locate point is in the current view gets a green outline from a Web
interaction layer filtering map-core's `buildings` tile features by `entityId` (building polygons use a line outline;
address points use a circle outline). Every in-view result street name also gets a green road outline, filtered by
canonical `streetEntityId`. A typed query never hides a place: the base source and all-zoom category overlay keep every
place in the active category, while the query narrows only result rows and green rings. Only a category other than
**All** removes places outside that category from the map. While a query or a category other than **All** is active,
every place result inside the current view gets its marker drawn at any zoom, even below its usual POI threshold, and a
green ring. Names may yield to collisions, but markers may not; one app-owned GeoJSON source and symbol layer draw them
so hundreds of results do not stall panning. With no query and **All**, ordinary POI levels apply as before and no
result marks are drawn. The marks follow the query and category on every device, not the result list's visibility: they
stay when results are open, minimised or compacted to a strip, covered by a card or the dock, or closed while the query
remains in the bar. Closing a card, closing search, or changing view recomputes them; only an empty query with **All**
clears every mark. The 40-row list limit does not cap the marks. Unchosen results are never painted with the red
selection; choosing a building or address opens its canonical point card and uses the existing entity selection
highlight. Every chosen result is revealed by `focusFor(entityId)` and the focus-zone rule above when it is off-screen,
with a zoom floor of 15. Clearing the query keeps an active category and expands its rows to every matching place and
its marks to those in view; clearing both query and category removes every green mark, including road outlines. A chosen
street result frames its pinned road bounds, not only its representative point. The matching rules, chosen-result
behavior, and why the marks are app-owned are recorded in
[ADR 0018](../../decisions/0018-search-result-kinds-and-highlights.md).

### Distance comes from the person, not the camera (US-03, US-13)

Current behavior: result rows in the dock, mobile bubble, desktop panel and Flip dock measure and order distance from a
usable device fix. A fresh or approximate fix supplies distance text for places, buildings, addresses and streets alike,
so a person can compare options that are genuinely near them. Point results use their stored position; street results
use the nearest point in their stored bounds, so distances for long streets remain approximate. Any other location state
— acquiring, stale, denied, unavailable, outside coverage, or no fix — keeps map-centre ordering but omits the distance
text entirely, because the camera is not the person's position. A changed fix re-ranks and redraws the list after a
short throttle. While any card is open, the row order stays frozen and the deferred update is applied when the card
closes. POI cards include their canonical Entity ID in Details. The reason the camera is never a distance proxy is
recorded in [ADR 0018](../../decisions/0018-search-result-kinds-and-highlights.md#distance-rule-issue-262).

### Mobile search keeps the map visible

At the phone layout (the 720px breakpoint), focusing or typing in search with the dock closed opens a results bubble
beneath the unchanged header. With the dock open, search stays in the dock and shows its results there, without the
options while the keyboard is open. With the dock closed, keep it and its layer/download options closed. Categories stay
fixed at the top; only the result list below them scrolls. The category strip may scroll horizontally to reach all
supported categories. Size the bubble to fill the space beneath the header down to the midpoint of the available visible
viewport, even for a short result list. The upper half contains search; the lower half remains map. Use the viewport
remaining above the on-screen keyboard when calculating that limit, not the obscured layout height.

Keep the map visible and interactive without a blocking scrim. Show matching places on the map using the same identities
as the result list. Green marks cover every in-view building or address outline and, during an active query or
non-**All** category, every in-view place result with its drawn marker; choosing one replaces its green mark with the
red selection. Results outside the view are not drawn, but choosing one reveals it by the focus-zone rule. Do not
relocate the geographic marker. A chosen result must not stay hidden under the search UI, keyboard, or card. More
distant matches may require choosing a result rather than forcing every marker into one tiny view. An empty search
result must not create a fictitious marker or ring.

On phones (not Flip), the place card is screen-wide with 12 px gutters and has three steps: **Peek**, **Full**, and
**Fullscreen**. A result chosen from search or the dock keeps the results open and shows the card in Peek, with only its
header visible. Pulling up, or tapping the header or handle, steps the card up: Peek to Full, and Full to Fullscreen.
Swiping down steps it back. The card's top edge and height follow the finger throughout the drag: pulling up from Full
grows it towards the screen edge, and pulling down from Fullscreen lowers its top so the map is uncovered from above.
Release settles to the nearest step using drag distance, direction and velocity; a quick flick moves one step even when
the finger travelled only a short way.

Full keeps the card above the lower map and shrinks the results to a strip under the search bar; the strip names the
active category and query (for example `Cafés · “kafa”`, `All · “kafa”`, or just the category with no query) and a tap
on it brings the list back with the card in Peek. Full is capped at one third of the visible viewport height, but stays
content-sized when the details are shorter. Full is not a scroll container: long detail content is reached in
Fullscreen, where the body scrolls natively, and once its content is scrolled back to the top, a further downward pull
returns the card to Full. Keyboard focus that would land in clipped Full content opens Fullscreen so the focused control
stays visible. Fullscreen covers the whole screen, edge to edge with safe-area padding and no rounded outer corners at
the top edge, and hides search and the map. From Peek, swiping down closes the card. A place picked on the map opens in
Full with no search behind it; swiping down from Full closes it. The Locate button sits above the card in Peek and Full
and is hidden in Fullscreen, and the focus zone uses the visible map above the card. Reduced motion removes the
transition while keeping the same end states. The card has no visible close button; one remains for screen readers,
along with the named card handle.

On Flip, every place opens the same two-step card: Peek shows only the header with 12 px gutters and rounded corners so
the picked object stays visible above it. A 36×4 grab bar sits 4 px below the card edge in both steps; it marks the pull
affordance using the Mobile handle colour. Tapping the header or its handle opens Fullscreen, and pulling up from Peek
does the same. Fullscreen fills the cover screen, keeps the Icon Button in the header row, and allows vertical scrolling
of the details. A tap on the Icon Button, Escape, or a downward pull returns from Fullscreen to Peek; a second one of
those controls closes Peek and clears the red selection. A Fullscreen pull starts only when the details are scrolled
back to the top, so scrolling the card never changes its step. The screen-reader close button follows the same step-back
path, and pulls use those button paths so focus and history match. Wheel input never changes a Flip card, and the Locate
control is hidden while a card is open. A map pick and a dock pick both start in Peek. Choosing a dock place closes the
dock; × in Peek brings back its unchanged query, category and list order with focus on the originating row.

The burger explicitly opens the existing full dock, retaining the query and category. Focusing or typing in search keeps
the dock open. Choosing a result switches from the dock to the compact view (search bubble with the same category and
query and the card in Peek). The menu button brings back the same dock with query and category kept. Result selection
and keyboard dismissal must keep the relevant place visible. This is a mobile search exception to the dock composition,
not a replacement of the burger menu with a bottom sheet. The category strip has no scrollbar: it scrolls by touch or by
mouse wheel and brings the active category into view.

Tapping an empty spot on the map (not a marker or map object) while the search bubble is open on Mobile or Flip compacts
the results to the strip so the map is unobstructed, without opening a card. The strip or system Back returns to the
bubble.

### Back

On a touch screen, system Back takes one visible step towards the opening view, and leaves the app only from there: the
bare map with no card, panel, route, query or category, and without following. Each step undoes the topmost layer:

| On screen, topmost first           | Back                                                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Place card                         | Fullscreen → Full → Peek → closed. A card picked on the map has no Peek step on Mobile.                |
| Dock                               | Closed, before a place card that it covers. On Flip the modes screen returns to the list screen first. |
| Search results                     | The strip returns to the list, and the list closes. The query and category stay.                       |
| Route card in Fullscreen           | Lowered, because it hides the whole map.                                                               |
| Navigation                         | An expanded card returns to Peek. Then navigation ends and the route plan is back.                     |
| Following, centred or third-person | Following ends. The map gets its own direction back.                                                   |
| Route plan                         | Full → Peek → closed.                                                                                  |
| Query kept in the bar              | Cleared, with its highlights.                                                                          |
| Category                           | Back to All.                                                                                           |
| Nothing                            | The app closes.                                                                                        |

A Flip card opened from the dock returns to the dock when the card closes. Satellite and Transport are map settings and
the direction of the map is part of the view, so Back changes neither. UI closes keep history aligned, so Back does not
reopen a closed state. Reloading while such history is present returns to the opening view.

A phone turned sideways or a tablet is wide enough for the Desktop layout but has the same Back gesture, so the same
order applies there, with three differences that follow from its panels standing beside each other. Cards have one size,
so one step closes them. A card closes before the dock it was chosen in. The open search panel is a step after its query
and category, and all three come before the route when search was used last. With a mouse, Desktop has only the dock as
a step, because its panels stand beside the map; Desktop Escape behavior is unchanged.

Browsers skip history entries that a page adds without a person's action. Every step is therefore added when the person
opens something or turns the device, and never while Back is handled.

### The route card

[Route planning and navigation](routing.md) uses the same card shell as a place: the same frame, steps, gestures and
Back. Only one card shows at a time. A place, search on a phone, or the dock on a phone covers an open route, and the
route card returns in its last step when they close.

- On Desktop it is the fixed floating sheet: summary and modes, steps, and notes in its three columns.
- On Mobile it opens in Full and always has a Peek step. Pulling it down from Peek closes the route.
- On Flip it has the place card's Peek and Fullscreen steps, but in Peek the Icon Button stays the menu, because the
  other endpoint may come from the dock. The orientation and Locate buttons sit above it, since following a route needs
  them.
- While navigating the card starts in Peek and cannot be pulled away. Back, and the close button, return to the plan.
- The head grows with its text, so an instruction is never cut short. Escape never discards a route.

## UI-04 Bottom controls and wording

| Control          | Presentation                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------------- |
| Satellite        | Optional layer tile with the folded-map pictogram (sun and hills) and the short label **Satellite** underneath. |
| Transport        | Optional layer tile with a recognizable pictogram and the short label **Transport** underneath.                 |
| Offline download | One button labeled **Download for offline use** before a download starts.                                       |

Arrange the layer tiles in a compact grid, not a vertical settings list. Omit the Standard map option and the visible
headings Map layers and Offline map. Each tile exposes its active/available state; optional layers start off. Turning
off satellite returns to the regular map without needing a separate Standard map control.

The download action must retain real progress, cancellation, saved/unavailable/error states, and existing download
safety. Its wording may change to describe those states. Do not add generic copy such as “Save once. Explore without a
connection,” a tutorial paragraph, or a Help/Map key block to fill unused dock space.

## UI-05 Honest state with minimal interruption

The location control is an icon button with a 14 px corner radius and a 21 px icon: 48×48 on Desktop and Mobile, and
40×40 on Flip. Its offsets are 20 px from the bottom on every device, with 20 px from the right on Desktop and 12 px
from the right on Mobile and Flip. It uses non-color state differences and an accessible name/state. It must distinguish
acquisition, a usable fix, approximate/stale data, and unavailable positioning without a persistent text banner. The
position marker and uncertainty remain truthful under
[Discover D-06](../user-stories/discover.md#d-06-current-position-and-honest-uncertainty).

The orientation button has the same size and sits directly above the location button, or left of it on Flip, where a
tall card leaves no height for both; the two move and hide together. Its needle points north, whatever way the map is
turned. A press turns the map north up and flat. The next press returns to the direction the map had before; in the
third-person view it brings back that view as it looks when it is switched on. The button never changes its colour: the
needle and the map already show the direction. Following continues through both presses. Turning the map by hand ends
that state, because the new direction is then the map's own. Without following, or while the third-person view waits
away from the position, the map turns where it is and does not move to the position. A press while the map flies to a
place, a route, or back to the position without following takes effect when it arrives. A second press takes it back,
and touching or dragging the map, or starting to follow, drops it. On a flat map with north up a press has nothing to
do. The accessible name says which direction is up and what a press does; with a name that changes, `aria-pressed` would
contradict it.

The location button does one of two things. When the position is out of view, a press only brings the map back to it; if
the position is old, the press also asks for a new one, which moves the map once more unless the person moved it
meanwhile. When the position is in view, a press goes to the next of three states. In view means on the map and not
under a panel.

| State        | Map                                                                                                | Button                      |
| ------------ | -------------------------------------------------------------------------------------------------- | --------------------------- |
| Off          | Stays where it is.                                                                                 | White, crosshair icon       |
| Centred      | Every new fix is in the middle of the free map. The map is flat and keeps its direction.           | Green, white crosshair icon |
| Third-person | The view of [navigation](routing.md#navigation): tilted, turned to the direction of travel, close. | Green, white arrow icon     |

GPS knows a direction only while the person moves; until then the third-person view keeps the direction the map had. The
states are the same while navigating, which starts in the third-person view. `data-following` holds the state, and the
accessible name says what a press does, which state is on, and the location status; three states cannot be expressed
with `aria-pressed`.

Centred following ends when anything else moves the map: a drag, pinch or scroll, a chosen search result, or a changed
layer. The map stays as it was moved. A lost position (unavailable, timeout) also ends it.

The third-person view is a mode that stays on. The location button turns it off, as does Back on a touch screen, and the
map then becomes flat again and gets the direction it had before the mode. Navigation starts the mode and ends it
together with itself. While it is on:

- The person can drag, turn, tilt and zoom the map. The map keeps moving with them in the view they made: the position
  stays where they put it, and the map still turns with them.
- When the position is no longer in view, or the app shows a search result or a whole route, the map waits there, and
  the arrow on the location button is hollow. A press brings back the standard view, or north up if the orientation
  button holds it. Dragging the position back into view also continues.
- A lost position is named once, and the next fix continues the view.

Both states end when the position cannot come back by itself: it is denied or outside the map, or the permission prompt
is dismissed. Neither ends on a map resize (viewport change).

Without a usable fix, clicking the button requests or retries positioning, or shows concise actionable recovery. Never
move to a fabricated position or call the fallback camera the user's location.

Minimal wording does not remove required attribution (on-map credit and dock footer), sourced facts in object details,
permission handling, coverage limits, or action-specific failures. Keep those explanations attached to the relevant
feature/action. Do not replace readable labels with unexplained pictograms or rely on color, hover, or a tooltip alone
for essential state. Follow the [UI accessibility guidelines](../../engineering/ui.md) for names, focus, touch targets,
and reduced motion.

## Acceptance

| ID     | Check                                                                                                                                                                                                                                             | Pass condition                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UI-A01 | Open with no app interaction.                                                                                                                                                                                                                     | Only the opening controls and geographic scene are present; dock content is closed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| UI-A02 | Toggle the dock at an unchanged viewport.                                                                                                                                                                                                         | Header/control bounding boxes, shape, and text baseline remain unchanged; query, category, focus, and selection survive.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| UI-A03 | Search for zero, one, and many places; scroll results; include loading/failure. Include Flip with zero, one and two results and keyboard changes.                                                                                                 | Categories remain fixed while the result list scrolls. Full-dock bottom options stay anchored; mobile search is capped and leaves the map visible. On Flip the list keeps its area and never shows the modes footer; an empty result shows the normal no-results message.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| UI-A04 | Inspect bottom options.                                                                                                                                                                                                                           | Two labeled pictogram tiles and the download action; no Standard map option, redundant headings, nested menus, or generic prose.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| UI-A05 | Activate location with a fresh fix, then test following, stop conditions, and unavailable positioning. Move the map away and press the button in every state.                                                                                     | A usable fix starts following (green toggle, state in the name); new fixes move the camera; a second click tilts and turns the map with the person; a third click stops following, and the map gets its own direction back. A map drag, a search result or a lost position stops centred following. The third-person view stays on through all of them, keeps the view the person made while the position is in view, and waits while it is not. Away from the position a click only brings the map back. Unavailable positioning follows the recovery path without inventing a location.                                                                                                                                                                           |
| UI-A06 | Toggle layers and start/cancel/fail a download.                                                                                                                                                                                                   | Actual state is clear at its control; optional failures preserve browsing and an existing verified download.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| UI-A07 | Use keyboard, screen reader, and touch.                                                                                                                                                                                                           | Controls have names/states, visible focus and adequate targets; closing restores focus without reopening the dock.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| UI-A08 | Repeat on desktop, 412×840 phone, around the 720px breakpoint, and short landscape views.                                                                                                                                                         | Stable header and bottom controls; results remain reachable, with no clipping or overlapping controls.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| UI-A09 | On a phone, focus search, type, select different results, and open/dismiss the keyboard; then use the burger and search from the dock.                                                                                                            | Search started with the dock closed leaves it closed, the bubble is at most half the visible viewport, and a selected marker stays uncovered once the keyboard is dismissed. Burger opens the full dock with query/category retained; search stays in it until a result is chosen.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| UI-A10 | Open search, type, and choose categories; then choose results inside and outside the focus zone.                                                                                                                                                  | Only choosing a result outside the inner 75% of the uncovered map moves the camera, unless it must zoom in to street level. The result list does not reorder while any card is open.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| UI-A11 | On a phone, choose a result and pick a place on the map; swipe or tap the card through every step and use the strip.                                                                                                                              | Peek/Full/Fullscreen step up and back while the top edge and height follow the finger; release settles by distance, direction and velocity, with a quick flick moving one step. Full does not scroll; Fullscreen scrolls and pulls down once its content is back at the top. Full shows the named results strip and Fullscreen hides search and the map; the category chip stays above Peek and Full and hides with the header in Fullscreen. A search or dock result starts in Peek; a map pick starts in Full and swiping down from Full closes it. The Locate button stays above the card in Peek and Full and is hidden in Fullscreen. Closing leaves results open and the camera still; other steps move it only if the place leaves the zone.                 |
| UI-A12 | On desktop, choose a result and close its card.                                                                                                                                                                                                   | Dock, results, and card are visible together without overlap; closing returns focus to the row and leaves the dock open.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| UI-A13 | Focus search with no query, type, then use × twice; repeat with the phone dock open. On Flip, open the dock with no query and use × after typing.                                                                                                 | Desktop and phone show Empty → Open → Filled; the first × clears only the query. The next × closes results and any open card, and closes the dock when it is open; on a phone, choosing a result leaves the dock, so its dock × closes the dock without a card. Flip shows no × in Open; its Filled × clears only the query, and the Icon Button closes the dock.                                                                                                                                                                                                                                                                                                                                                                                                   |
| UI-A14 | On every device, inspect the first category, press another category, press it again, then open and close the desktop dock.                                                                                                                        | All leads the row and is pressed for no filter; the active category returns to All without clearing the query. The desktop row keeps its scroll position and active chip through dock open/close.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| UI-A15 | Pick a category, use its × in every row, then repeat with the dock and search closed on Mobile, and with the dock closed on Flip. Type a query with and without a category and use the Flip query chip's ×.                                       | Every active chip (never All) has a named 40 px × that returns to All, keeps the query and preserves the row's scroll position; the standalone chip disappears. On Mobile it sits 8 px below the bar and opens the bubble; it is hidden for All, with a panel open, and under a Fullscreen card (with the header), while a Peek or Full card leaves it visible above the card. On Flip the active category and query chips share a row 8 px right of the Icon Button, ending 12 px from the right edge, with the query chip directly beside the button when All is active. Each label opens the dock list with the same filters, the query × clears only the query and refreshes highlights, and both chips are hidden while the dock or any card is open.          |
| UI-A16 | Type a query with places, recorded building addresses and named streets; pan, choose each result kind, then clear search. Zoom out and pick a category.                                                                                           | Rows are nearest first with place/building/address/street symbols and labels; a visible street has one row and a green road outline, choosing it turns the road red, fits its bounds and opens the Road card, in-view building outlines and every in-view result marker are green, including below-threshold places during an active filter, the chosen one turns red, an off-screen choice is revealed by the focus-zone rule, marks survive a map pick, a closed list and a covering card on every device, and clearing the query with All removes every green mark. The query keeps every non-result place rendered; only a category other than All hides places outside it. With no query and All, ordinary POI thresholds apply. A category lists places only. |
| UI-A17 | Search with no fix, then with a live fix, a changed fix and a stale fix; open a card during a fix change.                                                                                                                                         | With a usable fix, every result kind, including streets, is ordered and labelled from that fix. Without one, rows keep centre order and show no distance. Changed fixes refresh after a throttle, never while a card is open; the deferred order appears when it closes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| UI-A18 | On Desktop with no card, the wide card, the search panel and the dock; on phone Peek and Full; and under the Flip dock, inspect the scale bar and credit.                                                                                         | The scale and credit boxes stay at the map's bottom-left within 1 px. At each centre, a covering card, panel or dock is the hit target; otherwise the map control is.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| UI-A19 | At 340×250 and 374×241, pick a map place, a building and a dock result; tap Peek and use Back, the Icon Button, Escape and the screen-reader close button; pull the card up and down, try wheel input, then replace the card with another object. | Every pick opens header-only Peek with the picked object visible; tapping or pulling up opens Fullscreen, and every step-back control, including a downward pull, follows the same Fullscreen → Peek → closed → dock (for a dock pick) or bare map path with matching focus. Fullscreen pulls wait for `scrollTop 0`; wheel input never changes the Flip card state. The grab bar is 36×4 with a 4 px top offset in both steps, both standalone chips stay hidden for every open Flip state, and a dock result returns to the unchanged list with focus on its row, including after that row's origin survives a replacement selection.                                                                                                                             |
| UI-A20 | Fold and unfold 412×840 ↔ 340×250 repeatedly through the opening view, search with a query and category, the dock, Flip modes, standalone chips, and a card in Peek, Full, Fullscreen and after a Flip pull.                                      | The new layout’s own controls appear and the old ones disappear. Camera, query, category, highlights, selection and the open card are kept; Mobile search/dock maps to the Flip list, any Flip dock maps to the Mobile dock, and card steps follow the fold/unfold mapping above. Flip shows the category and query chips only with the dock closed and no card; Mobile shows its standalone category chip instead, above a Peek or Full card and only hidden in Fullscreen. A pulled Flip Fullscreen card folds and unfolds as Fullscreen.                                                                                                                                                                                                                         |
| UI-A21 | Move the map away from the position, turn it by hand, press the orientation button twice, then once more and turn the map by hand again. Repeat the presses in the third-person view.                                                             | The map stays where it is. The first press shows a flat map with north up; the second returns to the direction before it, or to the standard third-person view. After a turn by hand the next press shows north up again. The button keeps its colour.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| UI-A22 | On a phone, search with a category, plan a route from the result, start navigation, then press system Back until the app closes. Repeat with following and no route, and with the phone turned sideways.                                          | Back ends navigation and shows the plan, steps the plan down and closes it, clears the query, then the category, and leaves only from the bare map. Following is one step of its own.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Automated coverage in [the web browser suite](../../../apps/web/tests/e2e/interface.spec.mjs) checks initial chrome,
unchanged header geometry, anchored options, fixed categories over scrolling results, query preservation, projected
selection visibility, the still camera during search, the focus zone, phone card Peek/Full/Fullscreen transitions with
simulated touch, mid-drag card geometry, non-scrolling Full versus scrolling Fullscreen, clipped-content focus opening
Fullscreen, flick and reduced-motion end states, results strip labels and tap, map picks opening in Full, the Locate
button above the card, desktop card and dock coexistence, the Empty/Open/Filled transitions and × behavior on desktop
and phone, the mobile Search key blurring the field while the bubble or dock keeps its query and results (including
Flip), preserving a map-picked card when desktop focus opens results, a floating chip opening those results, × closing a
card and the desktop dock, the Flip exception (Filled-only × that cannot close the dock), the All chip and
active-category return, the active category chip and its × on desktop, phone and Flip, the Flip top-row category and
query chips' geometry, ellipsis, accessible names, filter clearing and dock opening, seamless desktop row movement,
selected-card sections, marker and bare-building picking, gesture cancellation and close continuity, fixed scale bar and
credit geometry and covering-element hits across desktop card/search/dock, phone Peek/Full and Flip states, the Mobile
category chip staying above a Full card without overlap at 412×840 and 360×640 and hiding only in Fullscreen, the Flip
list footer staying hidden with zero, one or two results across keyboard events, the build version on one footer line at
desktop, 412×840 Mobile, 374×241 and 340×250, the Satellite symbol's design geometry, the Locate button's box, computed
radius/icon size and offsets at each device class, and the follow location state machine (start, new fix moves camera,
second click tilts and turns the map, third click stops, a drag or search result stops the centred state and not the
third-person view, a click away from the position returns to it, denied shows recovery, no initial fix, button style).

The same suite also checks real cover-screen sizes, map and dock Peek openings, Fullscreen geometry, CDP touch pulls up
and down, a pull blocked by scrolled Fullscreen content, no-wheel behavior, selection clearing, dock/query preservation,
focus return, the shared history step taken by Back and the Icon Button, both standalone chips hidden under Flip Peek
and restored when the card closes, and the Mobile card guard. Pure Flip transition tests live in
[flip-card.test.js](../../../apps/web/src/interface/flip-card.test.js), and the shared history steps are covered in
[history-steps.test.js](../../../apps/web/src/interface/history-steps.test.js).

The Flip checks also cover the 36×4 grab bar with its 4 px top offset and Mobile colour in Peek and Fullscreen, the
pointer cursor and clipped action row in Peek, building picks, and the shared step-back paths used by pulls, the Icon
Button, Escape and screen-reader close. A replacement selection keeps the originating dock row, and both standalone
chips stay hidden under every open Flip state.

Fold/unfold acceptance lives in [fold.spec.mjs](../../../apps/web/tests/e2e/fold.spec.mjs): it switches 412×840 ↔
340×250 repeatedly through the opening view, a queried and categorised search, the dock, Flip modes, standalone chips
and every card step, including a pulled Flip Fullscreen card. It checks the visible controls, preserved
query/category/highlights/selection, mapped view and card state, and an unchanged camera. Pure mapping tests in
[device-mapping.test.js](../../../apps/web/src/interface/device-mapping.test.js) cover the view and card state helpers.

Search acceptance now lives beside the component. [search.test.js](../../../apps/web/src/search/search.test.js) covers
row kinds and order, one row per street, the number-query exclusion, category suppression, centre/fix ranking, and the
in-view highlight set. [search-state.test.js](../../../apps/web/src/search/search-state.test.js) covers bar states,
clear buttons, standalone chips, active filters and bubble geometry;
[search-highlights.test.js](../../../apps/web/src/search/search-highlights.test.js) covers marker membership and the
source/filter writes behind green rings and outlines.
[search.browser.test.js](../../../apps/web/src/search/search.browser.test.js) checks the same behavior where a rendered
row or mark matters: symbols and distance text, a street outline and a chosen result dropping out of the green set,
category marks after clearing the query, GPS order with a card-open freeze across card switches, and off-screen reveal.
It mounts only the search controls through the
[component harness](../../../apps/web/tests/e2e/support/search-harness.mjs), so it does not repeat dock, Back or card
gestures owned by their own specs. Focus-zone geometry stays in
[geometry.test.js](../../../apps/web/src/interface/geometry.test.js). Keyboard geometry is simulated with a smaller
visual viewport; this does not establish physical keyboard, screen-reader, or phone behavior. Review physical-device
usability under [the testing guide](../../verification/testing.md). Keep cartographic-scale/POI stability checks in
[Discover D-05](../user-stories/discover.md#d-05-points-of-interest-without-clutter); the illustrative draft's
cumulative icons do not prove a production placement solution. Paid visibility is outside this UI decision.

## Reusable initial brief

> Create a small, self-contained HTML draft of a laconic, map-first interface for Kompas. Let the person explore the map
> immediately. On opening, show only a combined burger/search bar, an icon-only locate button, scale, a small
> "OpenStreetMap" credit below the scale bar, and full attribution in the left dock footer (per
> [ADR 0016](../../decisions/0016-map-attribution-in-the-left-dock.md)). Keep the dock closed.
>
> Opening the burger expands a left dock around the existing header. Desktop search uses that dock too. Keep the burger
> and search at exactly the same coordinates, dimensions, and shape across states; preserve typing and focus. Dock
> results scroll; options stay anchored at the bottom regardless of result count. Omit the count, “nearest first,” and
> Reset row. Tapping the active category again removes that category filter.
>
> On phones (not Flip), search opens a results bubble instead of the full dock. Fill the area below the header down to
> the visible screen's midpoint, accounting for the keyboard, with readable result rows. Keep categories fixed above the
> scrolling result list. Keep the map interactive and a selected marker visible outside the bubble. Searching does not
> move the map; choosing a place moves it only if the place is outside the inner 75% of the uncovered map. Choosing a
> result keeps the results open and the screen-wide card steps Peek → Full → Fullscreen (Full shows a named results
> strip; Fullscreen hides search and the map). A map pick opens in Full. The burger still opens the full dock with the
> current query and category; search stays there until a result is chosen, which switches to this compact view.
>
> At the bottom, show two pictogram tiles with small labels underneath: Satellite and Transport. Below them, put a
> button labeled “Download for offline use.” No Standard map option, section headings, nested menus, desktop result
> bubbles, slogans, explanatory filler, persistent legend/location banner, or dedicated country/default-city shortcuts.
>
> The location button recenters directly on a usable position. Keep meaningful states, recovery, accessible names,
> keyboard focus, and touch targets. Use an illustrative map for this draft; do not add backend services or claim real
> positioning, layers, or downloads. Make the same composition work on desktop and phone.

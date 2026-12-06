// What the objects panel says and which objects it offers, before any DOM work. app.js and the browser harness both use
// this, so a test of the list cannot drift from the wiring it replaces.
const chooseHeading = 'Choose an object here';
const viewHeading = 'Objects in view';

export function objectListContents({activeLayer, isLoading, isMoving, candidates, visibleEntries, unplacedEntries}) {
  const heading = candidates ? chooseHeading : viewHeading;
  if (!activeLayer) return {heading, entries: [], message: 'Choose a layer to list its objects.'};
  if (isLoading || isMoving) return {heading, entries: [], message: 'Loading objects…'};
  return {
    heading,
    // A location choice replaces the view; records without geometry join the visible objects in the ordinary view.
    entries: candidates ?? [...visibleEntries(), ...unplacedEntries()],
    message: ''
  };
}

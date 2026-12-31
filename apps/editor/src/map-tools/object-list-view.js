// What the objects panel says and which objects it offers, before any DOM work. app.js and the browser harness both use
// this, so a test of the list cannot drift from the wiring it replaces.
const chooseHeading = 'Choose an object here';
const viewHeading = 'Objects in view';

// In the order of their numbers, where they have some: line 6 before line 6A and line 11.
export function sortedByLabel(entries, labelOf) {
  const labelled = entries.map(entry => ({entry, label: labelOf(entry)}));
  const byLabel = (first, second) => first.label.localeCompare(second.label, 'en', {numeric: true});
  return labelled.sort(byLabel).map(({entry}) => entry);
}

export function objectListContents({activeLayer, isLoading, isMoving, candidates, visibleEntries, shapelessEntries}) {
  const heading = candidates ? chooseHeading : viewHeading;
  if (!activeLayer) return {heading, entries: [], message: 'Choose a layer to list its objects.'};
  if (isLoading || isMoving) return {heading, entries: [], message: 'Loading objects…'};
  return {
    heading,
    // A location choice replaces the view; objects without a shape join the visible ones in the ordinary view.
    entries: candidates ?? [...visibleEntries(), ...shapelessEntries()],
    message: ''
  };
}

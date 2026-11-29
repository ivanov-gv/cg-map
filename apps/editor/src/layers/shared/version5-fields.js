// A version 5 source stores only facts the owner set. A field the old model derived or checked cannot be carried over
// by an edit, even when its value happens to look right.
export function retiredFieldProblem(properties, retiredNames, filename) {
  const name = retiredNames.find(field => properties?.[field] !== undefined);
  return name ? `${name} is retired in ${filename} and cannot be stored.` : null;
}

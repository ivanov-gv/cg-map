const isCompound = value => typeof value === 'object' && value !== null;

// A property without a value is not written to JSON, so it is the same as a missing one.
const statedNames = record => Object.keys(record).filter(name => record[name] !== undefined);

const isSameList = (first, second) =>
  first.length === second.length && first.every((item, index) => isSameJSON(item, second[index]));

function isSameRecord(first, second) {
  const names = statedNames(first);
  return names.length === statedNames(second).length && names.every(name => isSameJSON(first[name], second[name]));
}

// Whether two JSON values state the same. The order of properties does not count, as in the importer: a fact that was
// taken out and stated again stands at the end of its object, and that is no change.
export function isSameJSON(first, second) {
  if (first === second) return true;
  if (!isCompound(first) || !isCompound(second)) return false;
  if (Array.isArray(first) !== Array.isArray(second)) return false;
  return Array.isArray(first) ? isSameList(first, second) : isSameRecord(first, second);
}

// Finding the sides near a place without reading all of them. The box is cut into columns from west to east, and each
// side is kept in those that it reaches into. A whole lake that is dragged asks this for each of its 13,000 corners.
const mostColumns = 512;

export class SideColumns {
  #west = Infinity;
  #width = 0;
  #columns;

  // sides are [{start, end}], and questionCount says how often it will be asked: one question needs no columns.
  constructor(sides, questionCount) {
    const columnCount = Math.max(1, Math.min(mostColumns, questionCount));
    let east = -Infinity;
    for (const {start, end} of sides) {
      this.#west = Math.min(this.#west, start[0], end[0]);
      east = Math.max(east, start[0], end[0]);
    }
    this.#width = (east - this.#west) / columnCount || 1;
    this.#columns = Array.from({length: columnCount}, () => []);
    for (const side of sides) {
      for (const column of this.#columnsBetween(side.start, side.end)) column.push(side);
    }
  }

  #columnsBetween(start, end) {
    const lastIndex = this.#columns.length - 1;
    const indexOf = longitude => Math.max(0, Math.min(lastIndex, Math.floor((longitude - this.#west) / this.#width)));
    return this.#columns.slice(indexOf(Math.min(start[0], end[0])), indexOf(Math.max(start[0], end[0])) + 1);
  }

  // Every side that can be near the one between two points, and some that are not. A long side can come twice.
  near(start, end = start) {
    const columns = this.#columnsBetween(start, end);
    return columns.length === 1 ? columns[0] : columns.flat();
  }
}

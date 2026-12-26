import {createElementWithText, elementById} from '../shared/dom.js';
import {objectLabel} from '../layers/shared/object-names.js';

// Bound DOM work even for country-wide views, while keeping every object reachable by keyboard.
const pageSize = 40;
const emptyViewText = 'No objects in the current view. Move the map or zoom out.';

// Native buttons make each candidate selectable with Tab and Enter/Space, including co-located objects.
export class ObjectList {
  // labelOf(entry) is the text of its button.
  constructor(onSelect, labelOf = entry => objectLabel(entry)) {
    this.onSelect = onSelect;
    this.labelOf = labelOf;
    this.entries = [];
    this.page = 0;
    this.signature = null;
    elementById('objects-previous').onclick = () => this.changePage(-1);
    elementById('objects-next').onclick = () => this.changePage(1);
  }

  // Repeated map idle events must not replace a focused button when the visible objects did not change.
  render(entries, heading, message) {
    const signature = JSON.stringify([heading, message, entries.map(entry => this.labelOf(entry))]);
    if (signature === this.signature) return;
    this.signature = signature;
    this.entries = entries;
    this.page = 0;
    elementById('objects-heading').textContent = heading;
    this.message = message;
    this.renderPage();
  }

  changePage(direction) {
    this.page += direction;
    this.renderPage();
    this.focusFirst();
  }

  // A focused loading message holds the user's place until the worker supplies selectable objects.
  focusFirst() {
    const button = elementById('objects-list').querySelector('button');
    const target = button ?? elementById('objects-status');
    target.focus();
  }

  // Each page announces its range. No list truncation can hide an otherwise selectable object.
  renderPage() {
    const start = this.page * pageSize;
    const entries = this.entries.slice(start, start + pageSize);
    const list = elementById('objects-list');
    const status = elementById('objects-status');
    const hadFocus = list.contains(document.activeElement) || document.activeElement === status;
    list.replaceChildren();
    for (const entry of entries) {
      const row = document.createElement('li');
      const button = createElementWithText('button', this.labelOf(entry));
      button.type = 'button';
      button.onclick = () => this.onSelect(entry);
      row.append(button);
      list.append(row);
    }
    const end = start + entries.length;
    const count = this.entries.length;
    const range = count ? `${start + 1}–${end} of ${count} objects` : emptyViewText;
    status.textContent = this.message || range;
    elementById('objects-previous').disabled = this.page === 0;
    elementById('objects-next').disabled = end >= count;
    elementById('objects-pages').hidden = count <= pageSize;
    if (hadFocus) this.focusFirst();
  }
}

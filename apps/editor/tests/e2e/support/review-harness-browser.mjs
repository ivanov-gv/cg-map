// Browser-side harness for the review panel. The test replaces __APP_BASE__ with the served editor root, so this module
// imports the same component as app.js and mounts it on a small document with a saved sketch, with no map or app shell.
import {ReviewPanel} from '__APP_BASE__editing/review-panel.js';
import {EditSession} from '__APP_BASE__editing/edit-session.js';
import {validateLayerRules} from '__APP_BASE__layers/shared/layer-rules.js';

const element = id => document.getElementById(id);

export function mountReviewHarness({sourceEntries, rulesConfig, sketch}) {
  const sources = new Map(sourceEntries);
  const rules = validateLayerRules(rulesConfig, [...sources.keys()]);
  const session = new EditSession(sources);
  session.saveFieldItem(sketch);
  const panel = new ReviewPanel({
    session,
    sources,
    rules,
    levels: new Set([-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5]),
    hasOpenEdit: () => false,
    onChanged: () => panel.render(),
    onFieldItemChosen: item => {
      element('chosen-item').textContent = item.id;
    },
    onFieldItemDismissed: item => {
      session.removeFieldItem(item.id);
      panel.render();
    }
  });
  panel.registerActions();
  panel.render();
  window.reviewHarness = {exportDraft: () => session.exportDraft()};
}

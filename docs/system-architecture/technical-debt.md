# Known gaps

| Gap                                                                          | Next evidence or action                                                                                                      |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Legacy geometry lacks stable upstream IDs                                    | Design identity/conflation before repeated upstream refreshes                                                                |
| Structural checks are not GIS topology validation                            | Add a deliberate topology QA step to a real import workflow                                                                  |
| Browser tests are not device performance tests                               | Measure frame time, memory, and offline retention on target phones                                                           |
| Large archives need retention and regional packaging                         | Introduce versioned artifact storage when size/update frequency warrants it                                                  |
| Vendored runtime bundles require coordinated upgrades                        | Update package lock, bundles, notices, contract tests, and browser evidence together                                         |
| Existing packer metadata requests zoom 17 while generated archive ends at 16 | Align metadata during the next geometry pipeline change                                                                      |
| Satellite reuse rights remain unverified                                     | Resolve source rights before treating imagery as a commercial dataset                                                        |
| Go vehicle API remains available to other clients                            | Web reads the backend's LiveService stream; identify remaining API consumers before considering retirement                   |
| Vehicle direction is derived in Go and displayed by Web                      | Web renders the supplied bearing but no longer tracks direction; keep movement rules and their fixture tests at the producer |
| Full-country/editorial backend is a proposal                                 | Add only against concrete user/editor requirements                                                                           |

Track actionable work in issues or task plans; update this list when a gap is resolved.

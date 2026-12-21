# PanCB memory review

## Current memory architecture

- **Viewport and 3D scene** ([board-scene.ts](../src/mainview/viewport/board-scene.ts), [mesh-builder.ts](../src/mainview/canvas3d/mesh-builder.ts), [UnifiedViewport.tsx](../src/mainview/viewport/UnifiedViewport.tsx)): Board face textures are capped at **2,048 px** on their longest edge (down from 4,096 px), painted with native Canvas2D strokes and circles, and reused across edits. Unchanged faces, floor grid, shadow, lights, and unaffected 3D layers stay in place on component/layer edits; custom indexed geometry replaces `ExtrudeGeometry` allocations. Rapid edits coalesce through `requestAnimationFrame` while `pan:capture` and pointer raycasts flush immediately. All 2D, 3D, Gerber, and capture canvases zero backing storage on unmount/disposal.
- **Document history, store, and caches** ([ops.ts](../src/shared/model/ops.ts), [store.ts](../src/mainview/store.ts), [connectivity.ts](../src/shared/routing/connectivity.ts), [drc.ts](../src/shared/drc/drc.ts), [SchematicHost.tsx](../src/mainview/studio/SchematicHost.tsx)): Undo/redo history stores changed fields and version tokens instead of retaining full historical `BoardDocument` objects, allowing derived `WeakMap` copper, spatial-index, and preview caches to be collected immediately. The sync queue keeps weak document references for echo checks. Pad/circle geometry caches use bounded LRU eviction, incremental DRC stores compact double-hash signatures instead of serialized polygon JSON, and hidden schematics drop their SVG drawing while preserving mounted UI state.
- **STEP / OCCT and PNG export** ([step.ts](../src/kernel/step.ts), [app-controller.ts](../src/bun/app-controller.ts), [index.ts](../src/bun/index.ts), [render-png.ts](../src/kernel/render-png.ts)): OCCT shape handles are deterministically released via `DisposalScope` for STEP, GLB, and STL exports. Desktop STEP exports run in a serialized, short-lived subprocess so the OCCT WASM heap is reclaimed by the OS on exit instead of staying resident in the main Bun process; `AppController.close()` terminates any active worker. PNG filtering runs in place without a second scanline copy.

### Isolated benchmark summary

| Benchmark                                          |    Before |    After |
| -------------------------------------------------- | --------: | -------: |
| JS heap after 200 breadboard edits + GC            | 1,273 MiB | 16.5 MiB |
| Retained copper caches after 200 edits             |       200 |        1 |
| Serialized incremental DRC cache                   |  4.38 MiB |   55 KiB |
| Live OCCT shapes after 3 STEP exports              |       750 |        0 |
| Parent Bun RSS growth after 3 desktop STEP exports |   140 MiB |  0.6 MiB |
| Breadboard WebView canvas backing pixels           |   22.10 M |   5.70 M |
| Breadboard initial 3D geometry buffers             |  6.61 MiB | 2.96 MiB |
| Breadboard R1 rotate/undo/redo geometry uploads    | 19.84 MiB | 0.26 MiB |
| Draws for 11 rapid edits                           |        11 |        1 |
| 4096 × 3072 PNG RSS growth                         |  69.8 MiB | 36.2 MiB |

Repeatable memory tests:

- `hutch test test/scene-memory.test.ts` — WebGL texture/buffer/canvas lifetime, incremental face updates, and unmount cleanup.
- `hutch test test/engine-memory.test.ts` — 200-step undo/redo GC release, LRU pad cache eviction, compact incremental DRC cache, and queue rollback.
- `hutch test test/step.test.ts` — OCCT handle release and desktop STEP subprocess RSS isolation.

---

## Historical desktop baseline (`16d1867` vs `1dcec38`)

Before the changes above, two isolated macOS arm64 builds were measured using the production webview, the same saved 86 × 56 mm breadboard, a 1280 × 900 window at 1× and Pan offline. The baseline was `16d1867`; the updated build was `1dcec38` (which added texture reuse and Studio features). In that earlier build, the largest sampled total fell from **5,892 to 3,200 MiB** during 200 consecutive undos, while final settled memory was **1,588 MiB** (Bun 194, WebContent 1,325, GPU 69 MiB, with 931 MiB dirty allocator memory in WebKit and ~116 MiB retained in Bun after STEP).

Values below are MiB from that historical comparison. For each sample, the probe added the physical footprints reported by macOS `footprint` for the app's Bun, WebContent and GPU processes, pausing 700 ms between samples. Peak is the highest sampled sum during the action or its final reading; settled is the reading 12 seconds after that action.

| Action                                    | `16d1867` peak | `1dcec38` peak | `16d1867` settled | `1dcec38` settled |
| ----------------------------------------- | -------------: | -------------: | ----------------: | ----------------: |
| Open board                                |            910 |            742 |               908 |               702 |
| Rotate one component 200 times            |          3,416 |          2,786 |             1,250 |             1,394 |
| Undo 200 times                            |          5,892 |          3,200 |             1,245 |             1,442 |
| Redo 200 times                            |          4,818 |          1,803 |             1,241 |             1,465 |
| Zoom 600 times                            |          1,499 |          1,724 |             1,238 |             1,471 |
| Switch Board → Schematic → Board 40 times |          1,516 |          1,745 |             1,236 |             1,463 |
| Toggle 3D 30 times                        |          1,520 |          1,751 |             1,233 |             1,460 |
| Toggle PHOTO 20 times                     |          1,508 |          1,704 |             1,238 |             1,471 |
| Request five JLCPCB ZIPs                  |          1,518 |          1,732 |             1,243 |             1,475 |
| Request three enclosure STEP exports      |          1,703 |          1,884 |             1,349 |             1,592 |
| Idle another 20 seconds                   |          1,606 |          1,592 |             1,347 |             1,588 |

Whole-desktop macOS `footprint` re-measurement of the current build has not yet been run; the isolated benchmarks above measure each subsystem directly.

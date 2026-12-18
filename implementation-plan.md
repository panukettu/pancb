# PanCB M8 — Pan AI reliability and schematic view

**Status** — Planned against `feat/pancb-v1` at `d74153c`.

## Goal

Make Pan AI a primary way to create, understand and edit a PCB. Keep the existing board editor,
manual tools, netlist, docks, floating prompt and conversation drawer available. Add a
**Board / Schematic** switch so a designer can inspect the same proposal from either view.

A designer should be able to open a project, start from a template or create a blank board,
describe a change, inspect its electrical and physical effects, then accept or discard it.
They can continue through conversation or edit the board manually.

## Delivery order

| Work | Priority | Owner        | Outcome                                                             |
| ---- | -------- | ------------ | ------------------------------------------------------------------- |
| F1   | P1       | Codex A      | Reconnecting respects provider choice and write permissions         |
| F2   | P1       | Codex B      | Proposal descriptions match the validated board changes             |
| F3   | P2       | Codex C      | Discard restores the original selection                             |
| F4   | P2       | Orchestrator | Failed history deletion preserves the conversation                  |
| F5   | P2       | Codex C      | Opening Pan and resizing preserve the camera                        |
| F6   | UX       | Orchestrator | The review card shows pin assignments and routing status            |
| F7   | Feature  | Codex team   | An interactive single-sheet schematic shares the board and proposal |

Complete F1–F6 first. Reuse the verified electrical information from F2 and F6 for F7.
Start each fix with a failing test that reproduces what the user sees. Prefer end-to-end coverage
when it can demonstrate the behavior.

## F1 — Provider and model selection

Work in [pan-request.ts](src/mainview/panels/pan-request.ts) and
[PanDrawer.tsx](src/mainview/panels/PanDrawer.tsx).

- Populate models and effort levels from the selected provider's catalog. Preserve valid choices
  and the draft through a temporary discovery failure.
- If the selected provider disappears, stop the pending send. Keep the draft and require an
  explicit provider choice and a new send.
- Clear one-turn workspace write permission whenever the provider changes.
- After an asynchronous refresh, abandon the pending send if the project, provider, draft or
  permissions changed while waiting.

**Acceptance** — Switch among Claude, Codex and Agy and check each model list. Disconnect,
enable workspace access, then reconnect with the selected provider missing. Verify that no
request reaches another provider and that the draft is still editable.

## F2 — Verified proposal summaries

Work in [prompts.ts](src/pan/prompts.ts) and [app-controller.ts](src/bun/app-controller.ts).

- Resolve the operations, validate the revision and compute the proposed document. Derive
  component references, changed values, net assignments and board metadata from that result.
- Compare existing components as well as additions. Include pin reassignments even when a
  component stays in place.
- Use the same verified summary in the preview, conversation history and follow-up context.
  Preserve credential redaction and distinguish a proposal from an accepted edit.
- Keep free-text answers for Ask and Design clarifications that contain no board operations.

**Acceptance** — Supply a response that claims two connectors wired to GP4 and GP5 but adds one
connector with only GND and 3V3 assigned. The preview and saved conversation must describe one
connector and its actual pin assignments. Neither may claim GPIO wiring.

## F3 — Preview selection

Work in [store.ts](src/mainview/store.ts) and [GizmoOverlay.tsx](src/mainview/viewport/GizmoOverlay.tsx).

- Preserve the live selection when review begins. Allow inspection of proposed components and
  design rule check (DRC) markers without leaking preview-only IDs into the live selection.
- On Discard, restore the previous valid selection. On Accept, keep only IDs present in the
  accepted document. Apply the same rule after Undo.

**Acceptance** — Select an existing part, inspect a DRC marker on a proposed connector, then
discard. Verify the original selection in the editor and in the next Pan request.

## F4 — Conversation deletion

Work in [app-controller.ts](src/bun/app-controller.ts),
[use-pan-conversation.ts](src/mainview/use-pan-conversation.ts) and [rpc.ts](src/shared/rpc.ts).

- For a saved project, persist the deletion before clearing the in-memory and visible history.
- Report a storage failure, preserve the conversation and allow retry. Retain the active-turn
  and project identity checks.

**Acceptance** — Force a storage failure in a temporary project. Verify that the messages remain
visible. Restore storage, retry, reopen the project and confirm that the history is empty.
Another project's conversation must remain unchanged.

## F5 — Camera stability

Work in [UnifiedViewport.tsx](src/mainview/viewport/UnifiedViewport.tsx) and
[camera.ts](src/mainview/viewport/camera.ts).

- Account for drawer and prompt insets while preserving distance, orientation, target and relative
  zoom during layout changes. Keep explicit fit-to-board and proposal framing available.
- Exercise orthographic and perspective views after zooming, panning and orbiting.

**Acceptance** — Zoom into an isometric view, toggle Pan repeatedly and resize the window.
Verify that perspective stays stable, the point of interest stays visible and returning to the
original window geometry restores the same framing without cumulative drift.

## F6 — Electrical proposal review

Extend the existing review card in [PanDrawer.tsx](src/mainview/panels/PanDrawer.tsx) and
[index.css](src/mainview/index.css).

- Show added and modified components, actual references, connector pin numbers and net names.
- Mark unassigned pins explicitly. Derive physical routing status from the connectivity engine.
  Assigning a net to a pin does not establish a copper path.
- Show before and after DRC counts and the preview's unrouted count. Keep Accept and Discard
  reachable even when the pin list needs to scroll.

**Acceptance** — Inspect the Pico example below at desktop size and at 680 × 520. Verify that the
pin list, counts and review controls remain usable in both themes.

## F7 — Interactive single-sheet schematic

The first release supports inspection, navigation and Pan design review. Direct wire drawing,
symbol authoring and multi-sheet editing remain future work.

### Derive the circuit

Use the active `BoardDocument` as the single source of electrical data. During review, display
the proposal's `previewDoc` and compare it with the original board. Read components, footprint
pads, nets and `pinNets`. Identify a logical pin by component ID and pad number, group repeated
pads with the same number and exclude mechanical holes.

Opening or navigating the sheet must leave the project revision, undo stack, PCB coordinates
and fabrication output unchanged.

### Draw the sheet

- Use standard symbols for recognized parts and numbered blocks for unknown footprints.
  Show references, values and verified pin names. Keep unassigned pins visible.
- Arrange related parts together. Draw orthogonal wires, junction dots and named power rails.
  Use labels for long connections and collapsible groups for dense prototyping grids.
- Preserve unchanged symbol positions while reviewing a proposal. Highlight additions,
  removals and reassigned connections against the original circuit.

### Navigate and review

- Support pan, zoom, fit and search by reference or net. Keep independent cameras for Board
  and Schematic. Selecting a part, pin or net in either view highlights its counterpart in the other.
- Keep Ask, Design, the conversation, selection and pending proposal available across view switches.
  Show physical routing status separately from the schematic's logical connections.
- Accept applies the proposal once to the shared document. Discard restores both views.
  Undo reverses an accepted change in both views.

**Acceptance** — Run the Pico workflow below. Also check a blank board, a dense grid, an unknown
footprint, repeated pad numbers, mechanical holes and an existing pin reassigned to another net.
Verify that switching views alone creates no edit.

## End-to-end acceptance — Pico

Open a fresh Pico starter template and send the original request.

> add 2 jst-sh 4 pin with gnd, 3v3 and 2 pins

1. Choose a provider and model. Confirm visible progress and a proposal containing two four-pin
   JST-SH connectors. The live board must remain unchanged during review.
2. Compare the review card and schematic against the expected assignments.

   | Connector | Pin 1 | Pin 2 | Pin 3      | Pin 4      |
   | --------- | ----- | ----- | ---------- | ---------- |
   | J2        | GND   | 3V3   | Unassigned | Unassigned |
   | J3        | GND   | 3V3   | Unassigned | Unassigned |

3. Check that the schematic shows both power nets. Compare the unrouted count with the board
   connectivity report. The placement-only example leaves four connections unrouted. Read DRC
   counts independently from the actual checks.
4. Select J2 in Schematic and switch to Board. Confirm the corresponding footprint is highlighted.
   Inspect a DRC marker, discard and verify that both views restore the original design and selection.
5. Repeat and accept. Ask which pins are free. The answer should identify pins 3 and 4 on each
   connector. If GPIO choices are ambiguous, ask for clarification before assigning them.
6. Undo once and verify both connectors disappear from both views. Save and reopen the project
   to check the board and conversation state.

## Integration and independent review

Use separate Codex worktrees with disjoint file ownership. Coordinate changes to the shared
controller and drawer before integration. For F7, split the work across circuit extraction,
schematic rendering and studio integration.

After integration, assign three read-only Claude-PK reviews.

| Reviewer | Focus                                                                           |
| -------- | ------------------------------------------------------------------------------- |
| A        | Provider selection, permissions, reconnection and delayed sends                 |
| B        | Electrical accuracy, symbol and pin mapping, proposal summaries and persistence |
| C        | Selection isolation, camera stability, navigation and responsive layout         |

Reproduce reported defects, resolve confirmed findings and re-review consequential fixes.

## Verification and completion

Keep the existing lint and formatting rules. Run the targeted checks below, including the new
schematic end-to-end coverage when F7 lands.

```sh
hutch run lint
hutch run fmt:check
bunx tsc --noEmit
bun test \
  test/pan-drawer.e2e.test.ts \
  test/pan.e2e.test.ts \
  test/pan-parts.test.ts \
  test/app-controller.test.ts \
  test/docks-ux.test.ts \
  test/ui-store.test.ts \
  test/viewport.test.ts \
  test/studio-ui.test.ts
bun scripts/verify-app.ts
```

- [ ] Resolve the five review findings and verify the electrical review card.
- [ ] Complete the Pico workflow with a live provider on a temporary project.
- [ ] Create a blank board through Pan and verify both views.
- [ ] Verify manual editing, the existing netlist and the original board tools.
- [ ] Confirm the schematic matches the board through preview, discard, accept and undo.
- [ ] Close all P0 and P1 review findings and pass the targeted checks.
- [ ] Update affected documentation and commit locally. Leave publishing to an explicit request.

## Later work

Future rounds can cover conversational refinement of pending proposals, peripheral-aware GPIO
selection, placement optimization, routing and rerouting, DRC diagnosis and repair, board creation
from requirements, highlighting parts mentioned in conversation and fabrication-readiness reviews.

# PCB tools for a DesignDraft

Use [createPcbTools](../src/bun/pcb-tools.ts) with the active [Bun draft manager](../src/bun/design-draft.ts). Ask and Design share one registry. The app controller starts the draft, synchronizes external project changes and supplies `request.tools` to the [Pan bridge](pan-mcp.md). The transport binds the session and turn and cancels outstanding calls on disconnect. The tools operate only on the current draft. Acceptance and saving belong to the application.

```ts
const tools = createPcbTools(drafts);
const entries = tools.list();
const result = await tools.call("inspect_board", {}, signal);
const board = JSON.parse(result.content[0].text);
if (!result.isError) {
  const { draftId, version } = board;
  const report = await tools.call("validate_board", { draftId, version }, signal);
}
```

- `createPcbTools(drafts, { getSelection? }?)` accepts the result of `createDesignDraftManager()`. Supply `getSelection: () => string[]` for current board item IDs. An unattached selection source returns `null`.
- `list()` returns an array of `{ name, description, inputSchema }` with draft-7 JSON Schemas. The same Zod definitions parse calls, including native board fields and runtime refinements.
- `call(name: string, args: unknown, signal?: AbortSignal): Promise<CallToolResult>` returns JSON in the first MCP text block with `tool`, `draftId`, `version` and tool-specific fields. Rendering appends an MCP image block with base64 PNG data. Calls require an active draft. Cancellation is checked before work and at queue boundaries. Synchronous kernel work runs to completion.
- Every edit, validation and submission requires `draftId` and the last returned `version`. This is the draft preview version. An edit returns `applied` (native operation count) and `affectedIds`. A no-op keeps its version. After a stale version, inspect again before retrying.
- Rejected input returns `isError: true`, `applied: 0` and `errors`. A rejected batch publishes no edits. For example, an invalid pin on the second net can return `{ "op": 1, "path": "pins[0].number", "code": "unknown_pin", "value": "3", "hint": "J1 has pins 1, 2" }`. Correct the zero-based entry and retry the whole batch. A successful edit can still leave design blockers.

## Inspection

All distances are in mm and rotations in degrees. A region is `{ minX, minY, maxX, maxY }` in board coordinates. Use stable IDs from results and string pin numbers.

| Tool                | Arguments                            | Result                                                                                                                                                                       |
| ------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inspect_board`     | `{ region? }`                        | Draft identity, phase, board, stackup, rules, keepouts, nets, zones, selection, counts and latest DRC state. Region filters components, labels, tracks and vias.             |
| `inspect_selection` | `{}`                                 | Selection IDs and matching native items.                                                                                                                                     |
| `search_parts`      | `{ query, limit? }`                  | Devices and explicit board pin maps first, then generic families with unknown mapping. Use the returned `partId` and supported parameters. Limit defaults to 10, maximum 50. |
| `inspect_part`      | `{ partId, params? }`                | Generated footprint ID, local lands and courtyard, parameters and available device pin evidence.                                                                             |
| `inspect_pins`      | `{ componentId? }`                   | Logical pins with physical positions, land numbers, requirements, functions, assignments and per-pin routing.                                                                |
| `render_board`      | `{ side, region?, width?, height? }` | Top or bottom PNG, default 1024 × 768. Dimensions are 64–2048 pixels.                                                                                                        |

## Mutations

Include `draftId` and `version` in addition to the arguments below. A pin is `{ componentId, number }`. A position is `{ x, y }` or `{ relativeTo, dx, dy }`. Component offsets use board axes relative to an existing component or mounting hole ID. Label offsets use the component's local axes and remain anchored. Side is `top` or `bottom`.

| Tool               | Additional arguments                                                       | Effect                                                                                                                                                                                                  |
| ------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `place_components` | `{ components: [{ partId, params?, ref?, value?, at?, side?, rotDeg? }] }` | Place on either side, automatically if `at` is absent. Returns references, IDs and resolved pads with logical `pinNumbers`. A named device retains its ID and any available sourcing.                   |
| `move_components`  | `{ components: [{ componentId, at?, side?, rotDeg? }] }`                   | Change at least one pose field. Relative origins use the board at batch start. Returns final component poses.                                                                                           |
| `connect_pins`     | `{ nets: [{ netId?, name?, netClass?, minWidthMm?, pins }] }`              | Reuse an existing ID or resolve/create a named net. Returns nets and changed assignments. Other pins keep their assignments. Aliases on one land share a net. Conflicting assignments reject the batch. |
| `add_labels`       | `{ labels: [{ text, at, side, fontSizeMm, rotDeg? }] }`                    | Add silkscreen text and return its resolved geometry.                                                                                                                                                   |
| `set_outline`      | `{ outline }`                                                              | Replace the native closed contour.                                                                                                                                                                      |
| `upsert_zone`      | `{ zone }`                                                                 | Supply native copper zone fields without generated fills. Omit the zone ID to create or include the existing ID to replace.                                                                             |
| `refill_zones`     | None                                                                       | Refill both sides and report polygon counts.                                                                                                                                                            |
| `route_connection` | `{ from, to, constraints? }`                                               | Connect two assigned pins of the same net.                                                                                                                                                              |
| `route_net`        | `{ netId, constraints? }`                                                  | Join disconnected groups on a net.                                                                                                                                                                      |
| `route_all`        | `{ netIds?, constraints?, maxRetries? }`                                   | Route selected or all nets with up to eight retries.                                                                                                                                                    |
| `rip_up`           | `{ netId }`                                                                | Remove editable draft copper for the specified net.                                                                                                                                                     |
| `validate_board`   | None                                                                       | Refill zones, then check the resulting version and publish its DRC report.                                                                                                                              |
| `submit_proposal`  | `{ label? }`                                                               | Repeat validation, replay the patch and freeze the draft for review. Returns review ID, changes, completion, blockers, coverage, connectivity and before/after DRC.                                     |

[Routing constraints](routing.md) include `widthMm`, `clearanceMm`, `viaDiameterMm`, `viaDrillMm`, `viaCost`, `gridMm` and `maxNodes`. Route results include added tracks and vias, groups, remaining airwires, DRC and blockers. A valid search can complete some connections while leaving others open. Retry and rip-up protect tracks and vias present in the base document. The registry derives ownership from draft and base IDs.

Set `minWidthMm` when creating a net to keep its width constraint across routing calls. When reusing an existing net, omit this field or supply the same width. A mismatch rejects the whole batch.

## Pin evidence

`search_parts` and `inspect_part` distinguish verified pin mappings from unknown generic footprints. Inspect `source.kind` on a search result or `device.source.kind` on an inspected part to identify the evidence. A `datasheet` source identifies the manufacturer, part number, document revision and URL. A `board-convention` source identifies a repository path, the pin numbering convention and its limitations. The latter supplies no manufacturer or orderable part number.

| Explicit part ID                  | Pin map                                                                                                                                              |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chip-resistor`, `chip-capacitor` | Two interchangeable terminals of a nonpolar device. Select a `size` such as `0603` or `0805`.                                                        |
| `led-0603-k1`                     | Top-emitting 0603 LED. Pad 1 is the cathode (K) and pad 2 the anode (A), as wired in [the supply template](../src/shared/model/templates-supply.ts). |
| `header-1x2-2.54`                 | Straight through-hole header with two numbered contacts on 2.54 mm pitch.                                                                            |
| `jst-ph-2-vertical`               | Two numbered through-hole contacts. The rectangular land is contact 1.                                                                               |
| `test-pad`                        | One exposed probe contact on land 1.                                                                                                                 |

The [explicit definitions](../src/shared/footprints/board-pin-maps.ts) establish logical pin functions for the selected board convention. Verify the actual LED package markings, component ratings, and mating cable and battery polarity separately. A generic `chip`, `smd-led` or `sot` stays unknown regardless of its reference or value.

## Interpreting checks

Validation and submission expose logical `pins`, `unassigned`, `unknownFunctions`, `coverage`, copper `groups`, `connectivity` and `blockers`. Inspect the DRC violations for severity, affected items and available layer and location data. A preview DRC state of `ready` means a report exists for that version.

- `coverage` separates assigned pins, missing required pins, unassigned optional pins, documented no-connects, unassigned unknowns, unknown functions and shared-land conflicts. Generic parts retain unknown functions even when wired. A value string cannot establish a device mapping.
- Missing or isolated required pins, unknown functions, assigned no-connects and DRC errors including airwires yield an `incomplete` review. Unassigned optional pins and DRC warnings remain visible. Invalid references such as an assignment to a nonexistent pin must be repaired before submission.
- Review completion is computed by the tools. A `ready` review means these checks found no blockers. Circuit intent, component ratings and fabrication suitability require separate verification. The agent corrects issues before submission. The [Pan transport](pan-mcp.md#correcting-a-draft) signals repeated failures and interrupts stalled retries.

The [tool fixtures](../test/pcb-tools.test.ts) exercise a routed LED circuit with an explicit header, resistor and LED, six corrected labels, acceptance and undo, discard, shared lands and a correction after validation. The explicit LED circuit reaches `ready`. A separate fully routed generic circuit remains `incomplete` with zero airwires and zero DRC errors.

## Replaying the charger through tools

Call `await driveTp4057Charger(request.tools)` from [the test helper](../test/fixtures/tp4057-tools.ts) on a fresh blank draft. Its input is `Pick<PanTools, "call">`, so a wire fixture can supply an adapter returning the MCP tool result. It returns the parsed submission including `reviewId`, `draftId`, `version`, `completion`, `blockers`, coverage, connectivity and both DRC reports. The helper uses Bun test assertions and leaves the proposal frozen for the caller.

The helper places 15 components from the [charger specification](../test/fixtures/tp4057-charger.ts). It repairs an omitted R4 contact using validation feedback, routes the ten non-pour nets in one `route_all` call, adds and fills GND on F.Cu and B.Cu, then calls `route_net` for GND. If the pours already join all ground contacts, this last call needs no new tracks. The helper checks indexed errors on a malformed batch of six labels before adding the corrected batch and submitting.

The [Pan transport test](../test/pan.e2e.test.ts) runs the helper over the controller's loopback HTTP endpoint with a simulated Pan daemon. It checks that the PROG and label repairs proceed without a correction stop and that the frozen review matches the submitted draft, version, review ID and DRC report.

The [lifecycle test](../test/tp4057-charger.e2e.test.ts) uses the controller's real draft and registry with an in-process provider substitute. It checks all 37 logical pins, one physical copper group per net, both pours, six labels, zero airwires and zero DRC violations. Acceptance, one undo, redo and reopen exercise the desktop store and project persistence.

The fixture connects LED cathodes to CHRG and STDBY and feeds the anodes through separate resistors from VIN. The polarity follows the [TP4057 application circuit on page 9](https://toppwr.com/uploadfile/file/20240913/66e3cef054ad8.pdf#page=9). The board assigns J2 contact 1 to BAT+ and contact 2 to GND. This fixture verifies software behavior only.

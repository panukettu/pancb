# PCB tools for a DesignDraft

Use [createPcbTools](../src/bun/pcb-tools.ts) with the active [Bun draft manager](../src/bun/design-draft.ts). Ask and Design share one registry. The controller starts the draft and synchronizes external project changes. The transport binds the session and cancels outstanding calls on disconnect. The tools operate only on the current draft. Acceptance and saving belong to the application.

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

| Tool                | Arguments                            | Result                                                                                                                                                                         |
| ------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `inspect_board`     | `{ region? }`                        | Draft identity, phase, board, stackup, rules, keepouts, nets, zones, selection, counts and latest DRC state. Region filters components, labels, tracks and vias.               |
| `inspect_selection` | `{}`                                 | Selection IDs and matching native items.                                                                                                                                       |
| `search_parts`      | `{ query, limit? }`                  | Verified devices with source evidence first, then generic families with unknown mapping. Use the returned `partId` and supported parameters. Limit defaults to 10, maximum 50. |
| `inspect_part`      | `{ partId, params? }`                | Generated footprint ID, local lands and courtyard, parameters and available device pin evidence.                                                                               |
| `inspect_pins`      | `{ componentId? }`                   | Logical pins with physical positions, land numbers, requirements, functions, assignments and per-pin routing.                                                                  |
| `render_board`      | `{ side, region?, width?, height? }` | Top or bottom PNG, default 1024 × 768. Dimensions are 64–2048 pixels.                                                                                                          |

## Mutations

Include `draftId` and `version` in addition to the arguments below. A pin is `{ componentId, number }`. A position is `{ x, y }` or `{ relativeTo, dx, dy }`. Component offsets use board axes relative to an existing component or mounting hole ID. Label offsets use the component's local axes and remain anchored. Side is `top` or `bottom`.

| Tool               | Additional arguments                                                       | Effect                                                                                                                                                                                                  |
| ------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `place_components` | `{ components: [{ partId, params?, ref?, value?, at?, side?, rotDeg? }] }` | Place on either side, automatically if `at` is absent. Returns references, IDs and resolved pads with logical `pinNumbers`. A verified device retains its device ID and sourcing.                       |
| `move_components`  | `{ components: [{ componentId, at?, side?, rotDeg? }] }`                   | Change at least one pose field. Relative origins use the board at batch start. Returns final component poses.                                                                                           |
| `connect_pins`     | `{ nets: [{ netId?, name?, netClass?, pins }] }`                           | Reuse an existing ID or resolve/create a named net. Returns nets and changed assignments. Other pins keep their assignments. Aliases on one land share a net. Conflicting assignments reject the batch. |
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

## Interpreting checks

Validation and submission expose logical `pins`, `unassigned`, `unknownFunctions`, `coverage`, copper `groups`, `connectivity` and `blockers`. Inspect the DRC violations for severity, affected items and available layer and location data. A preview DRC state of `ready` means a report exists for that version.

- `coverage` separates assigned pins, missing required pins, unassigned optional pins, documented no-connects, unassigned unknowns, unknown functions and shared-land conflicts. Generic parts retain unknown functions even when wired. A value string cannot establish a device mapping.
- Missing or isolated required pins, unknown functions, assigned no-connects and DRC errors including airwires yield an `incomplete` review. Unassigned optional pins and DRC warnings remain visible. Invalid references such as an assignment to a nonexistent pin must be repaired before submission.
- Review completion is computed by the tools. A `ready` review means these checks found no blockers. Circuit intent, component ratings and fabrication suitability require separate verification. The agent corrects issues before submission. The [Pan transport](pan-mcp.md#correcting-a-draft) signals repeated failures and interrupts stalled retries.

The [tool fixtures](../test/pcb-tools.test.ts) exercise a routed LED circuit, six corrected labels, acceptance and undo, discard, device coverage, shared lands and a correction after validation. The generic LED circuit has zero airwires and zero DRC errors while its six pin functions remain unverified.

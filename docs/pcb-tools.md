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

| Tool                | Arguments                            | Result                                                                                                                                                                                                |
| ------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inspect_board`     | `{ region? }`                        | Draft identity, phase, board, stackup, rules, keepouts, nets, zones, selection, counts and latest DRC state. Region filters components, labels, tracks and vias.                                      |
| `inspect_selection` | `{}`                                 | Selection IDs and matching native items.                                                                                                                                                              |
| `search_parts`      | `{ query, limit? }`                  | Devices, board pin maps and generic families. Exact MPNs come first. Use the returned `partId` and pass `suggestedParams` as `params` to reproduce a package match. Limit defaults to 10, maximum 50. |
| `inspect_part`      | `{ partId, params? }`                | Generated footprint ID, local lands and courtyard, parameters, `fixedMpn` when fixed, and available device pin evidence.                                                                              |
| `inspect_pins`      | `{ componentId? }`                   | Logical pins with physical positions, land numbers, requirements, functions, assignments and per-pin routing.                                                                                         |
| `render_board`      | `{ side, region?, width?, height? }` | Top or bottom PNG, default 1024 × 768. Dimensions are 64–2048 pixels.                                                                                                                                 |

## Mutations

Include `draftId` and `version` in addition to the arguments below. A pin is `{ componentId, number }`. A position is `{ x, y }` or `{ relativeTo, dx, dy }`. Component offsets use board axes relative to an existing component or mounting hole ID. Label offsets use the component's local axes and remain anchored. Side is `top` or `bottom`.

| Tool               | Additional arguments                                                       | Effect                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `place_components` | `{ components: [{ partId, params?, ref?, value?, at?, side?, rotDeg? }] }` | Omit `at` for automatic placement. It avoids tracks and vias on occupied layers. Opposite SMD-only courtyards may overlap. Through-hole and hybrid parts reserve both faces. Returns references, IDs and resolved pads with logical `pinNumbers`. A named device retains its ID and any available sourcing.                                                                                                |
| `move_components`  | `{ components: [{ componentId, at?, side?, rotDeg? }] }`                   | Change at least one pose field. Relative origins use the board at batch start. Side changes flip attached marks and preserve their offsets. Returns final component poses.                                                                                                                                                                                                                                 |
| `connect_pins`     | `{ nets: [{ netId?, name?, netClass?, minWidthMm?, pins }] }`              | Reuse an existing ID, resolve/create a named net, or supply `netId: null` (without `name`, `netClass` or `minWidthMm`) to unassign pins and clear all aliases on a shared land. Returns nets, changed assignments and remaining unresolved pins (`missingRequired` and `unassignedUnknown`). Other pins keep their assignments. Aliases on one land share a net. Conflicting assignments reject the batch. |
| `add_labels`       | `{ labels: [{ text, at, side, fontSizeMm, rotDeg? }] }`                    | Add silkscreen text and return its resolved geometry.                                                                                                                                                                                                                                                                                                                                                      |
| `remove_items`     | `{ items: [{ kind: "component" \| "art", id }] }`                          | Remove unlocked components and art/labels atomically without deleting unrelated nets or routes. Rejects locked items, unknown IDs, duplicate IDs, and components whose anchored art is omitted from the batch.                                                                                                                                                                                             |
| `set_outline`      | `{ outline }`                                                              | Replace the native closed contour.                                                                                                                                                                                                                                                                                                                                                                         |
| `upsert_zone`      | `{ zone }`                                                                 | Supply native copper zone fields without generated fills. Omit the zone ID to create or include the existing ID to replace.                                                                                                                                                                                                                                                                                |
| `refill_zones`     | None                                                                       | Refill both sides and report polygon counts.                                                                                                                                                                                                                                                                                                                                                               |
| `route_connection` | `{ from, to, constraints? }`                                               | Connect two assigned pins of the same net.                                                                                                                                                                                                                                                                                                                                                                 |
| `route_net`        | `{ netId, constraints? }`                                                  | Join disconnected groups on a net.                                                                                                                                                                                                                                                                                                                                                                         |
| `route_all`        | `{ netIds?, constraints?, maxRetries? }`                                   | Route selected or all nets with up to eight retries.                                                                                                                                                                                                                                                                                                                                                       |
| `rip_up`           | `{ netId }`                                                                | Remove editable draft copper for the specified net.                                                                                                                                                                                                                                                                                                                                                        |
| `validate_board`   | None                                                                       | Refill zones, then check pin coverage, mapping evidence, fixed MPNs, connectivity and DRC on the resulting version and publish its DRC report.                                                                                                                                                                                                                                                             |
| `submit_proposal`  | `{ label? }`                                                               | Repeat validation, replay the patch and freeze the draft for review. Returns review ID, changes, completion, blockers, coverage, connectivity and before/after DRC.                                                                                                                                                                                                                                        |

[Routing constraints](routing.md) include `widthMm`, `clearanceMm`, `viaDiameterMm`, `viaDrillMm`, `viaCost`, `gridMm` and `maxNodes`. Route results include added tracks and vias, groups, remaining airwires, DRC and blockers. A route can cross a refillable pour. The returned checks include the new fills. A valid search can complete some connections while leaving others open. Retry and rip-up protect tracks and vias present in the base document. The registry derives ownership from draft and base IDs.

Set `minWidthMm` when creating a net to keep its width constraint across routing calls. When reusing an existing net, omit this field or supply the same width. A mismatch rejects the whole batch.

## Pin evidence

Search alternates device and family hits so a limited result can include both. An exact package such as `TO-92` or `DIP-16`, or a family with a pitch such as `header 2.00mm`, puts the adjustable generic preset first. A size such as `0805` also presets compatible board maps. The `params` list describes adjustable fields. A device’s fixed footprint parameters are already applied.

`search_parts` and `inspect_part` distinguish verified pin mappings from unknown generic footprints. Inspect `source.kind` on a search result or `device.source.kind` on an inspected part to identify the evidence. A `datasheet` source identifies the manufacturer, part number, document revision and URL, and exposes `fixedMpn` (for example distinguishing `gct-usb4125-gf-a` with `USB4125-GF-A` 1.00 mm shell stakes from `gct-usb4125-gf-a-0190` with `USB4125-GF-A-0190` 1.90 mm shell stakes). A conflicting catalog MPN, unambiguous device alias or sourcing MPN returns `sourcing_mismatch` on placement or validation and prevents `ready` status.

### Board conventions and package search

A [board convention](../src/shared/footprints/board-pin-maps.ts) records a repository path, pin numbering and limitations. It supplies no manufacturer, MPN or electrical rating. A result with `mapping: "verified"` and `source.kind: "board-convention"` confirms the board's pin convention only. Raw footprint families such as `chip`, `diode`, `axial` and `header` retain unknown pin functions even when their lands, reference or value match a mapped part.

Search by function and size, for example `1206 resistor` or `0805 MLCC`. For `1206 resistor`, both `chip-resistor` and the raw `chip` return `suggestedParams` of `{"size":"1206"}`. Pass the selected result’s `partId` and suggestions to `inspect_part` and `place_components`, for example `{"partId":"chip-resistor","params":{"size":"1206"}}`. Omitting the size uses the chip default of `0603`. Other maps below fix the package and contact count.

| Example part ID                          | Available board conventions                                                                                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `chip-resistor`, `chip-capacitor`        | Two interchangeable nonpolar terminals. Sizes are 01005, 0201, 0402, 0603, 0805, 1206, 1210, 2010 and 2512. The [01005 gap](footprint-geometry.md) is 0.20, 0.18 or 0.16 mm at L, N or M.  |
| `led-0805-k1`                            | Top-emitting 0603, 0805 and 1206 LEDs follow [D1 in the supply template](../src/shared/model/templates-supply.ts).                                                                         |
| `diode-sod-123-k1`, `diode-do-41-k1`     | Polarized SOD-123, SOD-323, SOD-523, SMA, SMB, SMC and the horizontal axial packages below.                                                                                                |
| `header-1x2-2.54`, `socket-2x3-2.54`     | Straight 2.54 mm through-hole pin and socket headers in 1x2, 1x3, 1x4, 1x6, 1x8 and 2x3. Count across from upper left, then down.                                                          |
| `screw-terminal-2-5.08`                  | Two or three contacts on 2.54, 3.5 or 5.08 mm pitch. Color is a parameter.                                                                                                                 |
| `jst-ph-2-vertical`, `jst-xh-4-vertical` | Vertical through-hole [PH](https://www.jst-mfg.com/product/pdf/eng/ePH.pdf) at 2.00 mm and [XH](https://www.jst-mfg.com/product/pdf/eng/eXH.pdf) at 2.50 mm. Choose 2, 3, 4 or 6 contacts. |
| `test-pad`                               | One exposed probe contact on land 1.                                                                                                                                                       |

In the unrotated top view, the LED and diode maps put cathode K on left pad 1 and anode A on right pad 2. Check the actual polarity markings before assembly. The `diode-sod-523-k1` map accepts `L`, `N` and `M`. Density changes the courtyard while the default [onsemi Case 502 lands](footprint-geometry.md#lands-and-mask-openings) retain a 0.84 mm gap. The map specifies polarity only. Check the selected diode's mounting pattern before overriding the lands.

Screw terminals and JST contacts count left to right from rectangular pad 1. The numbered connector maps use passive contacts. Check mating orientation and assign each net explicitly, including any power and ground connections.

Both `jst` with series `XH` and `jst-xh` use 2.50 mm pitch. The [JST drawing](https://www.jst.com/wp-content/uploads/2021/01/eXH.pdf#page=3) shows the vertical `B*B-XH-A` and side-entry `S*B-XH-A` without locating bosses. The side-entry face is 9.2 mm from the pin row. The shorter -1 variant (7.6 mm) needs a different outline. Check the finished hole tolerance with your fabricator.

The castellated module family excludes the [ESP32-C3-MINI-1](https://documentation.espressif.com/esp32-c3-mini-1_datasheet_en.pdf#page=38). It needs the Espressif land pattern with underside grounds and an antenna keepout.

### Horizontal axial diode presets

Searches for `DO-35` and `DO-41` return matching [manufacturer devices](device-catalog.md#common-bjts-and-diodes) and board maps. Search for `axial` separately to customize the dimensions of a raw footprint. Select the board map by `partId`, for example `diode-do-41-k1`, for the polarized preset without a fixed MPN. The raw family defaults to an unpolarized footprint. Check pitch when comparing results. The DO-35 board map uses 10.16 mm and the 1N4148-TAP device uses 7.62 mm.

The body and lead limits below come from the linked package drawings. Pitch is a board choice on a 2.54 mm grid. The nominal drill uses the existing through-hole density rules. All dimensions are in millimeters.

| Package and drawing                                                                                                                 | Body length × diameter | Max lead diameter | Pitch | N drill |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | ----------------- | ----- | ------- |
| DO-35 · [84001](https://www.vishay.com/docs/84001/do35.pdf#page=1) and [81857](https://www.vishay.com/docs/81857/1n4148.pdf#page=3) | 3.90 × 1.75            | 0.55              | 10.16 | 0.75    |
| DO-41 · [88503](https://www.vishay.com/docs/88503/1n4001.pdf#page=4)                                                                | 5.20 × 2.70            | 0.86              | 10.16 | 1.10    |
| DO-15 · [88642](https://www.vishay.com/docs/88642/gpp20a.pdf#page=4)                                                                | 7.60 × 3.60            | 0.86              | 12.70 | 1.10    |
| DO-201AD · [88516](https://www.vishay.com/docs/88516/1n5400.pdf#page=4)                                                             | 9.50 × 5.30            | 1.32              | 15.24 | 1.55    |

DO-35 uses the longer body from 84001 and the larger diameter from 81857. Check the specific diode's dimensions, finished hole size and lead forming process. The distance from the body to the hole center includes the bend radius. Vishay's [glass diode forming note](https://www.vishay.com/doc/?86158=#page=2) calls for more than 1.5 mm between the glass body and the start of the bend.

## Interpreting checks

Validation and submission expose logical `pins`, `unassigned`, `unknownFunctions`, `coverage`, copper `groups`, `connectivity` and `blockers`. Inspect the DRC violations for severity, affected items and available layer and location data. A preview DRC state of `ready` means a report exists for that version.

- `coverage` separates assigned pins, missing required pins, unassigned optional pins, documented no-connects, unassigned unknowns, unknown functions and shared-land conflicts. Generic parts retain unknown functions even when wired. A value string cannot establish a device mapping.
- Missing or isolated required pins, unknown functions, assigned no-connects and DRC errors including airwires and `sourcing_mismatch` conflicts yield an `incomplete` review. Unassigned optional pins and DRC warnings remain visible. Invalid references such as an assignment to a nonexistent pin must be repaired before submission.
- Review completion is computed by the tools. A `ready` review means these checks found no blockers. Circuit intent, component ratings and fabrication suitability require separate verification. The agent corrects issues before submission. The [Pan transport](pan-mcp.md#correcting-a-draft) signals repeated failures and interrupts stalled retries.

The [tool fixtures](../test/pcb-tools.test.ts) exercise a routed LED circuit with an explicit header, resistor and LED, six corrected labels, acceptance and undo, discard, shared lands and a correction after validation. The explicit LED circuit reaches `ready`. A separate fully routed generic circuit remains `incomplete` with zero airwires and zero DRC errors.

## Replaying the charger through tools

Call `await driveTp4057Charger(request.tools)` from [the test helper](../test/fixtures/tp4057-tools.ts) on a fresh blank draft. Its input is `Pick<PanTools, "call">`, so a wire fixture can supply an adapter returning the MCP tool result. It returns the parsed submission including `reviewId`, `draftId`, `version`, `completion`, `blockers`, coverage, connectivity and both DRC reports. The helper uses Bun test assertions and leaves the proposal frozen for the caller.

The helper places 15 components from the [charger specification](../test/fixtures/tp4057-charger.ts). It repairs an omitted R4 contact using validation feedback, routes the ten non-pour nets in one `route_all` call, adds and fills GND on F.Cu and B.Cu, then calls `route_net` for GND. If the pours already join all ground contacts, this last call needs no new tracks. The helper checks indexed errors on a malformed batch of six labels before adding the corrected batch and submitting.

The [Pan transport test](../test/pan.e2e.test.ts) runs the helper over the controller's loopback HTTP endpoint with a simulated Pan daemon. It checks that the PROG and label repairs proceed without a correction stop and that the frozen review matches the submitted draft, version, review ID and DRC report.

The [lifecycle test](../test/tp4057-charger.e2e.test.ts) uses the controller's real draft and registry with an in-process provider substitute. It checks all 37 logical pins, one physical copper group per net, both pours, six labels, zero airwires and zero DRC violations. Acceptance, one undo, redo and reopen exercise the desktop store and project persistence.

The fixture connects LED cathodes to CHRG and STDBY and feeds the anodes through separate resistors from VIN. The polarity follows the [TP4057 application circuit on page 9](https://toppwr.com/uploadfile/file/20240913/66e3cef054ad8.pdf#page=9). The board assigns J2 contact 1 to BAT+ and contact 2 to GND. This fixture verifies software behavior only.

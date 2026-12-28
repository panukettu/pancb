# Two-layer automatic routing

The synchronous functions in [autoroute.ts](../src/shared/routing/autoroute.ts) take a `BoardDocument` and return a `RouteResult`. They leave the input board unchanged.

| Call                                       | Scope                                                                                                           |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `routeConnection(doc, from, to, options?)` | Connect two pads on the same assigned net. Each endpoint is `{ componentId, number }` with a string pad number. |
| `routeNet(doc, netId, options?)`           | Join disconnected groups of pads on one net.                                                                    |
| `routeAll(doc, options?)`                  | Route `options.netIds` or all nets. Wider traces and larger clearances take priority.                           |
| `ripUp(doc, netId, ownership)`             | Remove editable track and via groups on one net, then refill and check the board.                               |

Apply a nonempty `result.ops` once with `applyBoardPatch(doc, { baseRevision: doc.revision, ops: result.ops })`. Operations include changed zone fills on both sides. The predicted DRC revision assumes this single patch. An empty result retains the input revision.

## Results and recovery

- `nets` reports pad groups, remaining airwires, new track and via IDs, and blockers for each requested net. `connectivity` and `drc` describe the whole resulting board.
- `blockers` includes the affected net, code, and item IDs. Failed searches include the endpoints and observed obstacles by layer. A search can encounter several obstacles. Clearing one may still leave others.
- Invalid requests produce no operations. For valid requests, completed paths can remain when another connection fails. A failed path contributes no copper. Check the remaining airwires and DRC violations before treating a board as routed.
- `routeAll` and `ripUp` accept `draftRouteIds` and `lockedRouteIds`. Existing tracks and vias stay protected unless identified as editable draft copper. A lock protects the whole touching group of tracks and vias. Include the IDs of all editable segments and vias when passing draft routes between calls.
- Recovery can also remove routes created during the call. It tries the blocked net before the displaced net and retains an improvement only if it reduces airwires without breaking a completed net or adding physical DRC errors. `maxRetries` defaults to 3 and is capped at 8. Set it to 0 for a single pass.
- `onProgress({ attempt, netId, netAirwires, remainingAirwires })` runs after each net in `routeAll`. Attempt 0 is the first pass. Counts from retries can describe discarded candidates. Use the final result for the patch.

## Search constraints

Automatic routing supports two copper layers. Pad position and layer access follow component placement, mirroring, rotation and the stackup. The router tries a simple walkaround and searches a grid for detours and through vias. It checks existing tracks, vias, pads, artwork, keepouts, edges, cutouts and hole spacing. It avoids drilling into pads.

A search can cross a foreign pour when the board, net or zone clearance guarantees the requested spacing after refill. A larger requested gap keeps that fill as an obstacle. Each candidate refills both faces, then checks connectivity and DRC. A path must join its endpoints and reduce airwires without splitting an existing copper group or introducing a physical DRC error. If a refill would break a connection, the router can try a detour around the original fill within the same search budget.

| Option                                   | Meaning                                                                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `widthMm`, `viaDiameterMm`, `viaDrillMm` | Override the dimensions derived from the board and net. Requests below the applicable minimum or annular ring fail validation. |
| `clearanceMm`                            | Additional minimum clearance. The stricter board and net rules still apply.                                                    |
| `viaCost`                                | Cost of each layer change in equivalent millimetres of track. Defaults to 4.                                                   |
| `gridMm`                                 | Grid pitch, default 0.25 mm. A finer grid can fit narrower passages and consume more search nodes.                             |
| `maxNodes`                               | Grid nodes per net per pass, default 50,000 and capped at 200,000. A `search-limit` blocker means the budget ran out.          |

The grid and retry limits can leave feasible connections open. The [routing fixtures](../test/routing-drc.test.ts) exercise patch replay, forced layer changes, via removal, impossible crossings, selective retry, and two-sided refill.

## Pour order and clearances

Higher priorities fill first. At equal priority the smaller zone ID in lexicographic order fills first, independent of list order. Different nets on the same layer keep the largest applicable board, net and zone clearance from each other.

The pour cut around foreign copper includes a 102 nm allowance for polygon approximation and rounding. This keeps 45° bends, pads and vias clear when the requested spacing equals the governing rule. DRC and the router check the filled geometry against the original clearance.

ENIG Gold and Raised Mask artwork reserve copper on their own face. A pour clears isolated artwork and foreign nets, including any larger net clearance. Non-isolated artwork on the same net can meet the pour. Refilling leaves the zone outlines and priority settings unchanged.

Connectivity and DRC apply artwork to stored pour polygons in Gerber order before finding copper islands. Matte Substrate cuts the selected face and Light Window cuts both outer faces. A cut that separates connected pads creates an airwire. Cuts across tracks, vias or pads remain DRC errors.

## Specctra interchange

DSN export reserves mounting holes, panel perforations and slots on every copper layer. A mounting hole reserves the drill diameter and any larger plated land. Each mouse bite gets a separate circular keepout. PanCB adds the difference between copper-to-edge and router clearance on each side when positive. Slot polygons also account for this difference, the rounded ends and any plated land.

When the [JLCPCB NPTH-to-track minimum](fabrication.md#jlcpcb-mechanical-checks) exceeds the general clearance, PanCB adds a `wire_keepout` with an `area_wire` clearance around non-plated board and footprint drills. Board slots and perforations already covered by a larger edge clearance retain that clearance. Check that the external router honors these rules.

The [Cadence SPECCTRA Design Language Reference v10, pp. 15 and 48–49](https://github.com/freerouting/freerouting/blob/master/docs/reference/Cadence_SPECCTRA_Design_Language_Reference_v10_%282000-05%29.md) defines circles by layer, diameter and center, and describes keepout IDs and area clearances.

SES import keeps existing routes and skips coincident vertices, repeated straight segments in either direction and repeated vias at board resolution. Matches require the same net, layers and dimensions. Existing routes also match their whole-micrometre DSN representation. New session geometry retains board precision. Refill zones and run DRC after importing a session.

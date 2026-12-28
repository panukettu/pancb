# Fabrication exports

Choose the board stackup and the matching DRC profile before exporting. Use **Fill Copper Pour** after layout edits, then run DRC. In **Manufacturing**, choose **JLCPCB ZIP**, **PCBWay ZIP** or **All export options**. For a generic ZIP, open **All export options**, select **Generic** under **Target** and choose **Export ZIP**.

The vendor ZIPs bundle fabrication and assembly files. Generic omits the assembly CSVs. The desktop also writes loose files. For an unsaved board, choose a folder without any matching ZIP or loose filenames, including the vendor BOM and CPL. A collision stops the entire export before writing. Saved projects can refresh files in their managed `exports/` folder. Use the latest ZIP as the source for one order. Repacking the whole export directory can mix revisions, layer counts, old filenames and vendor files. Keep optional KiCad and IPC-D-356 outputs separate from the manufacturing set.

## Bare board

Use the Gerbers and both Excellon files. Check layer count, order, board dimensions, anchored labels and inner cutouts in an independent viewer. Match the order settings to substrate, thickness, copper weight, finish, mask and silkscreen colors. BOM and placements are for assembly. Paste defines stencil openings and can be ignored for a bare board.

| Files                   | Meaning                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------- |
| `.GTL`, `.GBL`          | Outer copper, top and bottom                                                                       |
| `.G1`, `.G2`            | Four-layer boards only, in the order GTL → G1 → G2 → GBL                                           |
| `.GTS`, `.GBS`          | Mask openings, top and bottom. The X2 file polarity is negative.                                   |
| `.GTO`, `.GBO`          | Top and bottom silkscreen                                                                          |
| `.GTP`, `.GBP`          | Top and bottom solder paste                                                                        |
| `.GKO`                  | Single unplated profile, including board and artwork cutouts. Measure along the stroke centerline. |
| `-PTH.drl`, `-NPTH.drl` | Plated and non-plated holes and G85 slots respectively                                             |

PanCB writes metric RS-274X Gerbers with X2 attributes and 4.6 coordinates. Arcs retain circular interpolation when their center offsets fit that format. Larger offsets use straight segments with the original endpoints. Drills use absolute decimal millimetres. All films, holes and placements use the same board coordinates, with X right and Y up as viewed from above. Changing display units or `meta.datum` does not rebase the output. Bottom footprints mirror local X before rotation. Keep the bottom films registered in the same frame.

Regions with holes use [Gerber cut-ins](https://www.ucamco.com/files/downloads/file_en/554/gerber-layer-format-specification-revision-2026-05_en.pdf#page=98). Each horizontal cut stops at the nearest boundary and retraces the same segment. If two cuts would share an endpoint, PanCB moves the second cut to a different height. Mask and paste margins offset both rims of a polygon pad. Check narrow rings and gaps at the selected margin because an offset can close a void or remove a thin feature.

[JLCPCB's preparation guide](https://jlcpcb.com/help/article/gerber-files-preparation) lists GKO and an alternative inner-layer naming scheme. PanCB uses the Protel inner names and separate drill files documented in [JLCPCB's KiCad guide](https://jlcpcb.com/help/article/how-to-generate-gerber-and-drill-files-in-kicad-9). See also [PCBWay's layer extensions](https://www.pcbway.com/helpcenter/generate_gerber/Gerber_File_Extension_from_Different_Software.html) and [PCBWay's layer order guidance](https://www.pcbway.com/helpcenter/layers_issues/The_layer_order_information_you_filled_online_doesn_t_match_the_name_suffix_in_gerber_file.html). Scripts consuming older exports should switch from G2L/G3L to G1/G2.

Check plated drills against their lands and verify slot ends, non-plated holes and mouse bites. Check mask clearance, legible silk, paste coverage, zone voids and any artwork that removes copper from a pour. Auto-clipping applies to silk around pads when enabled. Light windows clear the two outer copper layers. Keep inner copper away from the window on four-layer boards. Confirm annular copper on plated board slots and mounting holes. Arrange special processes separately. PanCB does not generate a drill map, via-fill instructions, stitching from a count alone or V-score lines from panel metadata.

## JLCPCB mechanical checks

PanCB uses the **Drilling** and **Traces** tables in [JLCPCB’s rigid PCB capabilities](https://jlcpcb.com/capabilities/pcb-capabilities), checked 2026-12-27. The standard and advanced JLCPCB profiles use the board’s actual FR-4 layer count and copper weight. DRC takes the larger of the saved board rule and the applicable limit below. Opening a board leaves the saved values intact. Rerun DRC on older layouts.

| Feature                                     | Two layers                           | Four layers                          |
| ------------------------------------------- | ------------------------------------ | ------------------------------------ |
| Plated through-hole (PTH) radial ring, 1 oz | 0.18 mm minimum, 0.25 mm recommended | 0.15 mm minimum, 0.20 mm recommended |
| PTH radial ring, 2 oz                       | 0.254 mm                             | 0.254 mm                             |
| Plated slot width                           | 0.50 mm                              | 0.35 mm                              |
| Non-plated slot width                       | 1.00 mm                              | 1.00 mm                              |
| Round non-plated hole diameter              | 0.50 mm                              | 0.50 mm                              |
| Non-plated hole (NPTH) to track             | 0.20 mm                              | 0.20 mm                              |
| Pad hole to pad hole                        | 0.45 mm                              | 0.45 mm                              |
| Via hole to via hole                        | 0.20 mm                              | 0.20 mm                              |

Measure NPTH clearance from the drilled edge to the nearest edge of a track on any copper layer. Exactly 0.20 mm passes unless a stricter board, net or edge rule applies. DRC, routing and automatic footprint placement use the same minimum for board and footprint drills, including slot ends. This limit applies only to tracks beside non-plated drills. Plated holes, via lands, pads and pours keep their existing clearances.

The layer-specific PTH values take precedence over the table’s general heading. They cover plated pads, mounting lands and plated slots. DRC measures the narrowest ring, including slot ends, and the distance between drill edges along the complete tool paths, even on a shared terminal. PanCB uses the pad spacing for pairs of plated lands. Mixed pairs and pairs involving non-plated holes keep the board gap because these rows give no separate minimum for them.

JLCPCB specifies a 0.10 mm difference between via land and drill diameters and prefers 0.15 mm. PanCB uses a 0.05 mm radial floor. Standard JLCPCB profiles already require a 0.15 mm via ring and 0.25 mm gap. Advanced profiles require 0.10 mm and 0.20 mm respectively. Routing uses the same via limits. For ring and spacing checks, round copper-only thermal and stitching drills inside a land with a mask opening on the same terminal count as vias. A standalone plated pad still gets the PTH check even if tented.

The recommended 0.50 mm PTH diameter, 0.45 mm annular ring for NPTH pads, preferred 0.20 mm via drill and guidance to make plated slots at least twice as long as wide are design advice. The [checks](../test/jlcpcb-drc.test.ts) enforce the stated minima and board settings. See [generic footprint limits](footprint-geometry.md#through-hole-profile-limits) for affected parts. Check the supplier’s other process conditions separately, including mask color, copper weight, special drills and via filling.

## Electrical test

The optional `.ipc` file targets [IPC-D-356A](https://webstore.ansi.org/standards/ipc/ipc356a1998) with 80-column records in 0.0001 inch units. Surface contacts get a separate `327` record for each copper layer. On a four-layer board a two-sided SMD pad has both `A01` and `A04` records with the same reference, pin and net. Plated through pads, through vias, plated mounting holes and plated board slots use `317` with `A00`.

| Field                             | PanCB export limit                                                                           |
| --------------------------------- | -------------------------------------------------------------------------------------------- |
| Reference, columns 21–26          | Up to six printable ASCII characters without spaces. `VIA` is reserved for vias.             |
| Pin, columns 28–31                | Up to four printable ASCII characters without spaces. An unnamed contact is a mid-net point. |
| Drill diameter and X/Y land sizes | Four digits each, up to 25.39746 mm after rounding                                           |
| X/Y position                      | Six digits per axis plus a sign, up to ±2539.99746 mm after rounding                         |

If a value cannot fit, PanCB stops the requested export and identifies the field. Correct the item or turn off IPC in **All export options** to generate the other files. The IPC slot record describes the tool diameter, land dimensions, center and rotation. The limit includes the copper ring at both ends, so a 30 mm plated slot exceeds the field. Use the plated Excellon G85 move for the exact tool path.

Long or conflicting signal names use five-character `NNAME` aliases. The source name field holds up to 58 characters. Longer names stop IPC export. Characters outside printable ASCII in signal names become underscores.

Rotation follows the [Genesis IPC-D-356A field table](https://web.pa.msu.edu/hep/atlas/l1calo/hub/hardware/components/circuit_board/ipc_356a_net_list.pdf#page=5), counterclockwise from above after bottom-side mirroring. Check an angled rectangular land in the receiving tester because [KiCad’s exporter](https://gitlab.com/kicad/code/kicad/-/blob/master/pcbnew/exporters/export_d356.cpp) negates pad orientation. The mask field in columns 73–74 identifies covered sides.

## Assembly

Extract the BOM and placement files for the corresponding assembly steps. PanCB uses the component origin as the pickup center and reports coordinates to 0.001 mm. Verify off-center and imported footprints. Angles are normalized to [0, 360). PCBWay files give them counterclockwise from above on both sides. JLCPCB files give bottom-side angles counterclockwise as seen from the bottom. Check library zero angles, polarity and pin 1 against the assembler's placement preview before approval.

DNP and mechanical parts are excluded from assembly lists. Their board geometry remains, including any paste layers specified by the footprint. Review stencil openings for unpopulated positions. Check quantities and sourcing for every populated part. Missing manufacturer, MPN or LCSC data can leave a BOM incomplete for turnkey assembly.

Both vendor BOMs use the catalog manufacturer and order code for datasheet devices. DRC flags a conflicting sourcing MPN or a value naming a different catalog device. Board edits and assembly exports reject these conflicts. A descriptive value such as `LED driver` is allowed. Clearing an LCSC number groups that part with otherwise identical parts that have no LCSC number.

- **JLCPCB** uses `bom-jlcpcb.csv` and `cpl-jlcpcb.csv`. The BOM uses canonical manufacturer and exact MPN as Comment for known datasheet devices, uses value for other parts, and groups up to 200 designators per line. Supply sufficient specifications and verify LCSC matches. The CPL combines top, bottom, surface-mount, through-hole and hybrid placements. Rotation adds the footprint's JLCPCB offset, including zero, unless a component override supplies the offset. Check matching references and spacing against [BOM guidance](https://jlcpcb.com/help/article/bill-of-materials-for-pcb-assembly), [placement requirements](https://jlcpcb.com/help/article/pick-place-file-for-pcb-assembly) and [BOM/CPL recommendations](https://jlcpcb.com/help/article/advice-for-bom-and-cpl-files-preparation).
- **PCBWay** uses `bom-pcbway.csv` and the SMD-only `cpl-pcbway.csv`. Rotations use the board angles directly. The separate `tht-pcbway.csv` lists through-hole and hybrid positions for assembly instructions. It replaces the former TXT file, which some readers interpreted as a drill layer. Confirm the assembly method for hybrids, especially connectors with surface contacts and through-hole stakes. Include copper, silk and paste for assembly and complete supplier details for turnkey orders. See [PCBWay's assembly file requirements](https://www.pcbway.com/assembly-file-requirements.html).

## KiCad board legend

The optional `.kicad_pcb` file carries plain silkscreen labels as editable [KiCad board text](https://dev-docs.kicad.org/en/file-formats/sexpr-intro/#_graphical_text). PanCB resolves component anchors, offsets and rotations at export. Moving a footprint later in KiCad leaves those labels in place. Bottom labels use [mirrored text](https://dev-docs.kicad.org/en/file-formats/sexpr-intro/#_text_effects). Reference fields stay hidden so they cannot print over pads or duplicate the authored legend.

Silk lines, rectangles, arcs, polygons and circles stay with the [footprint](https://dev-docs.kicad.org/en/file-formats/sexpr-intro/#_footprint_graphics_items). KiCad uses its own stroke font, so glyphs and spacing can differ. This export omits pill and knockout labels, other board artwork on silk and text inside footprint graphics. Use the native Gerbers for the full legend and any silk clipping.

Checked with [KiCad CLI](https://docs.kicad.org/9.0/en/cli/cli.html) 9.0.4 using `pcb export gerbers` and `pcb drc`. On the [XT30 hub](starter-hardware.md#xt30-power-hub), compare the top plot against the native `.GTO` with the title upright. Look for `5V DC ONLY`, the beveled end at GND −, the pin-one dot below VIN + and a rail and sign for every output pin.

## Preflight and limits

- The UI waits for DRC and blocks export during Pan review, on errors or with unrouted connections. The inspector can preview boards with DRC errors. The desktop reruns DRC before writing the ZIP and counts airwires as errors.
- KiCad footprint import rejects free copper graphics even in lossy mode. Use a pad with the intended net for electrical copper, including custom polygon pads. A placed footprint with a copper graphic triggers a DRC error and blocks Gerber and KiCad board output even with a DRC override.
- Export stops for unfilled zones, copper or keepouts outside the stackup, blind or buried vias, missing footprints and missing through-pad drills. [Recover older two-layer projects on a copy](saving.md#recovering-inner-copper-on-a-two-layer-board). Live DRC flags unknown pin assignments, conflicting nets on a shared land and case-insensitive reference collisions. Vendor exports also reject those collisions and ambiguous assembly references. A stored fill can still be stale. Refill after edits.
- The target selects file formats. It does not change board rules or layer count. The export report warns about a vendor or layer-count mismatch. Built-in profiles are experimental. The desktop and browser show the warning alongside the ZIP path. Select the matching profile in Manufacturing and rerun DRC before ordering.
- New blank boards in Studio use the profile selected in Settings. Starter templates use the two-layer JLCPCB standard profile regardless of that preference. Its defaults include a 0.15 mm base ring, 0.25 mm base hole spacing and silk auto-clipping off. Opening a project preserves its saved rules, including custom limits and clipping.
- The inspector shows the outer surfaces and reads placement arrows from the selected ZIP’s CPL. The PCBWay overlay shows only SMD placements. Generic ZIPs have no CPL. Inspect inner layers and actual CSVs independently. Gerbonara 1.6.3 may require manual assignment of GKO as the outline. Local parsing and DRC cannot confirm vendor acceptance, sourcing or assembly orientation.

Export file guidance checked on 2026-12-17.

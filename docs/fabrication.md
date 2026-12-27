# Fabrication exports

Choose the board stackup and the matching DRC profile before exporting. Use **Fill Copper Pour** after layout edits, then run DRC. In **Manufacturing**, choose **JLCPCB ZIP**, **PCBWay ZIP** or **All export options**. For a generic ZIP, open **All export options**, select **Generic** under **Target** and choose **Export ZIP**.

The vendor ZIPs bundle fabrication and assembly files. Generic omits the assembly CSVs. The desktop also writes loose files. Use the latest ZIP as the source for one order. Repacking the whole export directory can mix revisions, layer counts, old filenames and vendor files. Keep optional KiCad and IPC-D-356 outputs separate from the manufacturing set.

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

PanCB writes metric RS-274X Gerbers with X2 attributes and 4.6 coordinates. Drills use absolute decimal millimetres. All films, holes and placements use the same board coordinates, with X right and Y up as viewed from above. Changing display units or `meta.datum` does not rebase the output. Bottom footprints mirror local X before rotation. Keep the bottom films registered in the same frame.

Regions with holes use [Gerber cut-ins](https://www.ucamco.com/files/downloads/file_en/456/gerber-layer-format-specification-revision-2024-05_en.pdf#page=91). Each horizontal cut stops at the nearest boundary and retraces the same segment. Mask and paste margins offset both rims of a polygon pad. Check narrow rings and gaps at the selected margin because an offset can close a void or remove a thin feature.

[JLCPCB's preparation guide](https://jlcpcb.com/help/article/gerber-files-preparation) lists GKO and an alternative inner-layer naming scheme. PanCB uses the Protel inner names and separate drill files documented in [JLCPCB's KiCad guide](https://jlcpcb.com/help/article/how-to-generate-gerber-and-drill-files-in-kicad-9). See also [PCBWay's layer extensions](https://www.pcbway.com/helpcenter/generate_gerber/Gerber_File_Extension_from_Different_Software.html) and [PCBWay's layer order guidance](https://www.pcbway.com/helpcenter/layers_issues/The_layer_order_information_you_filled_online_doesn_t_match_the_name_suffix_in_gerber_file.html). Scripts consuming older exports should switch from G2L/G3L to G1/G2.

Check plated drills against their lands and verify slot ends, non-plated holes and mouse bites. Check mask clearance, legible silk, paste coverage, zone voids and any artwork that removes copper from a pour. Auto-clipping applies to silk around pads when enabled. Light windows clear the two outer copper layers. Keep inner copper away from the window on four-layer boards. Confirm annular copper on plated board slots and mounting holes. Arrange special processes separately. PanCB does not generate a drill map, via-fill instructions, stitching from a count alone or V-score lines from panel metadata.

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

## Preflight and limits

- The UI waits for DRC and blocks export during Pan review, on errors or with unrouted connections. The inspector can preview boards with DRC errors. The desktop reruns DRC before writing the ZIP and counts airwires as errors.
- Export stops for unfilled zones, routes outside the stackup, blind or buried vias, missing footprints and missing through-pad drills. Vendor exports also reject case-insensitive reference collisions and ambiguous assembly references. A stored fill can still be stale. Refill after edits.
- The target selects file formats. It does not change board rules or layer count. The export report warns about a vendor or layer-count mismatch. Built-in profiles are experimental. The desktop and browser show the warning alongside the ZIP path. Select the matching profile in Manufacturing and rerun DRC before ordering. The default profile applies to new blank desktop boards. Templates supply their own rules.
- The inspector shows the outer surfaces and reads placement arrows from the selected ZIP’s CPL. The PCBWay overlay shows only SMD placements. Generic ZIPs have no CPL. Inspect inner layers and actual CSVs independently. Gerbonara 1.6.3 may require manual assignment of GKO as the outline. Local parsing and DRC cannot confirm vendor acceptance, sourcing or assembly orientation.

Vendor guidance checked on 2026-12-17.

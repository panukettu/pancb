# PanCB studio

For a first board, choose **Guides** (the book icon) and start [Hold to blink](blinker.md). The guide takes you from an empty project to a local Gerber ZIP. You can save the project, undo a step or pause to inspect the board.

For starter boards, check the [power and assembly notes](starter-hardware.md) before choosing parts or connecting a supply.

## Finding tools

Hover over a tool or focus it with **Tab** to see a tip. Move away or press **Esc** to dismiss the tip while keeping your selection and panel open. **Settings → General** controls tool labels, shortcut hints and tips independently. **Settings → Keybindings** lists commands and gestures by context. [Settings](settings.md) covers preferences and custom key assignments.

In a narrow window, opening Pan collapses the side panel. Opening a side panel closes Pan to keep the view controls accessible. Your Pan draft stays available when you reopen it.

Dragging across the canvas or choosing Select All on the board leaves the workspace unhighlighted. Text fields, conversation text and export receipts support selection. The [desktop memory review](memory.md) covers editing, view changes and exports.

| Control             | How to use it                                                                                                                                                                                                  |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Templates           | Open an example board or start a blank design. Use **File → Open** for an existing project.                                                                                                                    |
| Save                | Enter the project folder name on first save on macOS. Later saves use that folder. In a browser, download a JSON copy. An asterisk marks unsaved edits, even when the name is hidden. See [Saving](saving.md). |
| Undo and Redo       | Step through board edits. While reviewing a Pan proposal, accept or discard it first.                                                                                                                          |
| Board and Schematic | Switch between the physical layout and logical circuit. Select a symbol, pad or net to follow it between views.                                                                                                |
| Items               | Filter the board by kind, reference or value. Select an item to locate it, or use its lock control to protect it during layout.                                                                                |
| Parts               | Search for a part number or package. Browse **Devices** for manufacturer parts and board pin maps.                                                                                                             |
| Finish              | Pick the board colours and metal finish. Apply an artwork recipe to silkscreen marks or imported SVGs.                                                                                                         |
| Gerber              | Preview outer layers, drill locations and available assembly placements for the current export target.                                                                                                         |
| Find                | Click **Find** or press **⌘K** on Board to open the command palette. Search for tools, templates and fab profiles, move with the arrow keys and press **Enter**.                                               |
| DRC and Export      | Choose the current board’s fabrication profile, check issues and write fabrication or mechanical files.                                                                                                        |
| Pan AI              | Ask about the board or review a proposed design. Choose a provider before sending. See [Pan and schematic review](pan.md).                                                                                     |
| Sun or moon         | Switch the studio between light and dark. This leaves the manufactured finish unchanged.                                                                                                                       |

## Shape and place

Drag an edge or corner of a rectangular or rounded rectangular board to change its outline. Radius controls are hidden for custom outlines. Click a dimension, type a value in the displayed units and press **Enter**. An unchanged value leaves the board untouched. Length edits round to the nearest nanometre and angles to the nearest millionth of a degree. **Esc** leaves the field. The bottom strip shows the active side, grid spacing, snap, cursor coordinates and units. One mil is 0.0254 mm.

In **Parts**, search across categories by part number, function or package. An exact manufacturer part number comes first. **Devices** lets you browse **Datasheets** and **Board maps** separately. A datasheet part keeps its manufacturer and order code. A board map defines a pin convention without choosing a supplier. Generic footprints remain available in the family categories.

A package search such as `TO-92`, `DIP-8` or `1206` presets the matching controls. Combine a name with a package, as in `2N3904 TO-92 wide` or `1206 resistor`. For [TI narrow SOIC devices](device-catalog.md#ti-narrow-soic), `74HC595 SOIC16` lists the active reel code `SN74HC595DR` first. Use `SN74HC595D SOIC16` for the historical code. Check the preview, pin count, pitch, size and pin 1 against your part drawing. Devices expose only adjustable parameters. The **Parametric Wizard** uses the same catalog and **Embed & Place** finds an open spot on the board.

The `.kicad_mod` importer flattens arcs in footprint and custom pad polygons. Paste-only pads become stencil graphics and add no electrical pins. For a custom polygon the opening includes the anchor, stroke and any specified fill. Following [KiCad’s paste rule](https://docs.kicad.org/doxygen/pad_8cpp_source.html#l02044), paste-only graphics keep their drawn dimensions even when a paste margin is set. Openings with holes are divided into solid polygons to retain the voids. Copper pads receive the specified paste margin. Electrical pads with multiple source contours are flagged as unsupported.

Free copper graphics block import. Model electrical copper as pads. For graphics-only footprints without a courtyard, PanCB derives one from visible geometry and rejects imports with no usable bounds. Use **Embed & Place** for padless marks with visible silk, mask or paste geometry. A courtyard alone cannot be placed. Visible rotated text imports at zero degrees with a warning. Hidden text is skipped. The importer omits reference placeholders with a warning. Use **Marks** to place a reference on the silkscreen.

Select a card to start placement. Reopen **Parts** to adjust the active card. The placement preview follows the last valid parameters while you edit a numeric field. Move the preview, press **R** to rotate or **F** to flip sides, then click to place. Right-click, press **Esc** or select **Cancel** to stop placement. The open card keeps your edits. Searching for another package applies its preset.

To move a placed part, select it and drag its handles. Use **Specs** to change its reference, value, position, rotation, sourcing identifiers and JLCPCB angle correction. Generic footprints start with a family prefix such as **C** for radial capacitors or **D** for LEDs. Duplicating a part gives it a new reference.

References must be unique regardless of case, including on mechanical and DNP parts. DRC flags both parts if a patch or saved project contains a pair such as `R1` and `r1`. Open **Specs** on one of them and give it an unused reference.

A datasheet device keeps its order code. You can give it a descriptive value. If an existing board has a conflicting MPN, use **Restore** in **Specs** to apply the catalog code. This also resets a contradictory value to the device default. **DNP** leaves the footprint on the board and excludes it from assembly lists. Check its paste openings separately.

With nothing selected, the floating bar starts placement previews for parts, mounting holes, slots and silkscreen labels (press **R** to rotate, **F** to flip sides, click to place, **Esc** or right-click to cancel). Selecting a component offers its default silkscreen mark (such as a reference label, Pin 1 pointer, polarity `+`, dial scale or fader scale) plus a **Marks** menu with all available marks, attached so they move, rotate and flip with the part. Flipping transfers each attached mark to the opposite face and preserves its lock. Drag any attached mark directly on the board to reposition it relative to its component, or select it to rotate, **Detach**, or edit its offset, snap side and **Specs**.

For generic LEDs, diodes and polarized axial parts, the default action is **+ Cathode**. The cathode stripe and minus sign follow pad 1. The plus sign follows pad 2. On the CR2032 holder both clips are positive, so the minus sign aligns with the center contact. Named devices use their pin maps.

Turning on plating for a mounting hole adds a copper ring of 0.50 mm on each side of the drill, or the board minimum if larger. Editing the drill preserves the pad diameter. Check the ring again after resizing. Turning plating off removes the land and mask openings. NPTH means non-plated through hole.

**Hanger Tab** extends the top edge at its center. The SDK’s `addHangerTab` projects `x, y` onto the outer edge in the tab’s direction. At 0° it keeps X and extends upward. At −90° it keeps Y and extends right. The full tab width must fit on one straight edge. The two slots flank a row of individual non-plated holes. The default pitch and the space left at each slot account for the active hole clearance. Run DRC after changing the pitch or profile.

Plated board slots have a fixed 0.30 mm ring. DRC checks the full drill path, including the rounded ends, against board material, holes and other slots. Each mouse bite in a panel feature counts as a non-plated drill. A missing or undersized plated land fails the annular ring check. See [JLCPCB mechanical checks](fabrication.md#jlcpcb-mechanical-checks) for layer and copper limits and [footprint geometry](footprint-geometry.md) for mask openings and package limits.

## Artwork and fabrication layers

A finish preset changes the board’s appearance. The artwork recipe determines which fabrication layers form a motif or imported graphic. Check the actual supplier order settings for the intended metal finish, mask and silkscreen.

| Recipe       | Fabrication effect                                                                                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ENIG Gold    | Copper with an opening in the mask. Choose ENIG on the order for the gold finish.                                                                                                      |
| Raised Mask  | Copper covered by solder mask.                                                                                                                                                         |
| Matte        | Copper clearance on the selected side. DRC flags cuts into tracks, pads, vias and copper around plated mounting holes and slots.                                                       |
| Silk         | Printed silkscreen. Check clearance from pads.                                                                                                                                         |
| Light Window | Copper clearance and mask openings on both outer faces. DRC flags cuts into tracks, pads, vias and copper around plated mounting holes and slots. Inspect any inner layers separately. |
| Cutout       | An internal routed profile. DRC applies the board edge clearance to it. Check the minimum router size.                                                                                 |

## Connect and inspect

If DRC reports unknown pins, select the component and choose **Specs → Clear stale pins** to remove only assignments missing from its current footprint. Valid pins and shared aliases stay connected. You can undo the repair.

Pick a pad from its copper face. For a top-mounted hot-swap switch, pick the socket lands from the bottom. CSV and KiCad netlist imports assign all aliases of a shared land together. Conflicting assignments within one import reject the entire batch.

1. Select a pad. The net picker and schematic show the pin name when available. Choose **Net** or enter a new net name and press **Enter**. Assign the other pads that should connect to the same net.
2. Turn on **NETS** to see unrouted connections. Drag from one pad to another on the same net to draw copper. During a valid segment, **E** adds a via and changes layer. Release over the destination to finish or press **Esc** to cancel. On two-layer boards a route can cross a pour. On release, Studio refills both faces. If the route would break a connection or introduce a physical DRC error, Studio leaves the board unchanged and shows the affected net or the issue and its location.
3. Use **Items** to inspect nets and copper layers. **Fill Copper Pour** recalculates existing zones. Refill after edits. For external routing, export a Specctra DSN and import the corresponding SES routing session.
4. Switch to **Schematic** to search by reference or net. Click a symbol or pin, drag to pan, scroll to zoom, or use **Fit**. The routing readout tracks the copper still missing on Board.

Right-drag on the board or drag the view cube to orbit. You can tilt in either direction through the top and bottom views, or choose top, bottom, front or isometric view directly. Use **Shift+Right-drag** or middle-drag to pan, scroll or pinch to zoom, and **0** to fit the top view. **PARTS** hides or shows 3D component bodies to inspect the bare board, **PHOTO** previews the finish, **LED** toggles the backlight preview and **CUTOUTS** shows enclosure tooling. A preview does not simulate electrical behavior.

## Check and export

If an older two-layer board opens read-only with inner copper or keepouts, [recover it on a copy](saving.md#recovering-inner-copper-on-a-two-layer-board).

Selecting a fab profile in Studio or calling the SDK’s `fabProfile` sets the layer count and design rules together. Move or remove inner-layer copper and keepouts before switching to two layers. Run **DRC** and click a violation to find it. Resolve errors and unrouted connections. **JLCPCB ZIP** and **PCBWay ZIP** write local packages. **All export options** includes a generic target, optional KiCad and IPC-D-356 outputs, and STEP modes. Check the ZIP and placement data before ordering. The [fabrication checklist](fabrication.md) explains layers, drill files, BOMs, offsets and limitations.

Use **Export STEP (Shapr3D)** for enclosure fit with cutout tools. The desktop STEP options also support board-only and detailed assembly models. For an unsaved board, select a folder without an existing `<board name>.step` file. Saved boards can refresh the STEP file in the project’s `exports/` folder. Check the reported bounds and placeholders against real parts before machining.

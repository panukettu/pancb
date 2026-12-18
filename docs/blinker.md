# Hold to blink

The guide builds a 50 × 32 mm board with 3 mm corner radii. Hold SW1 to power a self-flashing red LED. Release it to open the circuit. The board needs no firmware or external clock. The design has passed software checks only. Physical fit, startup and flash current still need a prototype.

## Interactive guide

Choose **Guides** (the book icon) from Board or Schematic, **Tools → Guides** on macOS, or **⌘K → Guides** on Board. Select **Start on a new empty board**, then use the action at the bottom of each step. Each action edits the real board. Use **Back** to repeat a step. The panel makes room for other tools when you open them. **Esc** minimizes it outside text editing, routing, placement and dialogs.

Starting creates an unsaved empty project using the configured fab profile. Desktop uses the usual save, discard or cancel prompt for previous edits. For unsaved edits, standalone offers a project copy and requires explicit discard. Minimize to pause. Exit leaves the board in the editor and ends the session. Progress follows undo and redo. After unrelated edits, undo to resume. If you switch projects, exit the guide before starting another.

The nine edits below lead to a DRC check and local Gerber export. The ZIP target follows the board profile. Desktop reports the returned path. You can copy that path and name the project on first Save without losing the completed step or receipt. Standalone requests a browser download and cannot confirm the file reached disk. Export does not save the project or send files to a manufacturer.

## Board operations

Import `blinkerSteps` and type `BlinkerStep` directly from [blinker.ts](../src/shared/guides/blinker.ts).

```ts
interface BlinkerStep {
  id: string;
  title: string;
  instruction: string;
  ops: BoardOp[];
}
declare const blinkerSteps: BlinkerStep[];
```

Start from `createEmptyBoard()` or a new project with `templateId: "empty"`. The default startup template already contains parts. The guide preserves the project's name, stackup and fab rules. Use a standard two-layer profile with 1.6 mm FR-4, 1 oz copper and ENIG.

| Step ID       | Edit                                                | Airwires left |
| ------------- | --------------------------------------------------- | ------------: |
| `outline`     | Round the board corners and set its size            |             0 |
| `holder`      | Place BT1                                           |             0 |
| `switch`      | Place SW1                                           |             0 |
| `led`         | Place D1                                            |             0 |
| `resistor`    | Place R1                                            |             0 |
| `nets`        | Assign all four nets                                |             7 |
| `route-power` | Connect both positive tabs and the lower switch row |             4 |
| `route-led`   | Route the switched supply, LED and return           |             0 |
| `labels`      | Add top silkscreen references and polarity marks    |             0 |

The six silkscreen markings use coordinates relative to their components. Moving a component moves its labels on screen and in the Gerbers. Check the trace endpoints again after moving a part.

Apply each array once, in order, as one `studio.edit(step.ops)`. Check its boolean result, await `studio.flush()` and check for sync errors before advancing. Each step is one undo entry. Keep the step index in sync with undo. The coordinates and IDs are fixed. Moving parts, replacing footprints or replaying operations on a populated board can break the route or cause ID collisions.

Wait until after `labels` to offer export. An empty board also passes DRC. Expect only `unconnected` findings between net assignment and route completion. Check the latest document for zero DRC errors and zero unrouted connections. Save the project or supply an output directory to `exportFab({ target })`. Match `jlcpcb` or `pcbway` to its standard two-layer profile. The guide needs no Pan connection.

## Assembly and pin map

All parts mount on top. Coordinates are in mm from the lower left, viewed from above. The 0.5 mm traces run on top copper with no vias. The embedded footprints derive from PanCB's parametric families. Their 3D bodies are approximate. Keep the embedded pad geometry and numbering.

| Net    | Contacts                                  |
| ------ | ----------------------------------------- |
| `BAT+` | Both BT1 pad 1 tabs and SW1 pins 1 and 2  |
| `SW`   | SW1 pins 3 and 4 and R1 pin 1             |
| `LED+` | R1 pin 2 and D1 pin 2 (anode)             |
| `GND`  | D1 pin 1 (cathode) and BT1 pad 2 (center) |

**BT1** uses the [Keystone 3034 retainer](https://www.keyelco.com/product.cfm/product_id/798) at (15, 16). [Drawing 3034 rev F](https://www.keyelco.com/product-pdf.cfm?p=798) shows a 23.24 mm outer span, two lands at least 1.27 × 5.08 mm and a negative contact at least 3.96 mm square. The guide changes the generic holder lands to 1.8 × 5.6 mm at ±11.25 mm, extending the outer edges by 0.53 mm per side for soldering. The exposed 5 mm square center contact has no paste. Leave it flat and clean. Both positive tabs are wired on the PCB. The pad numbers are guide conventions. Check the clip seating, solder fillets and insertion clearance against the actual part.

Use one fresh [Energizer CR2032](https://energizer.com/wp-content/uploads/2025/01/cr2032.pdf), nominally 3 V, up to 20 mm diameter and 3.2 mm thick. Install it last with the marked positive face up against the clip and the smaller negative face down. The cell is separate from the four BOM items. Keep coin cells away from children and use a secured enclosure. Never recharge or short the cell.

**SW1** uses the [Omron B3F-1000, page 4](https://omronfs.omron.com/en_US/ecb/products/pdf/en-b3f.pdf#page=4) at (38, 8.25). The 6 × 6 mm body has a 4.3 mm actuator height and four 1 mm holes on 6.5 × 4.5 mm centers. The top view reads 4 and 3 across the upper row, 2 and 1 across the lower row. Each row is internally common. Pressing connects the rows. The stock 6 × 6 tactile footprint groups columns, which would bypass the switch with this part. The embedded variant assigns all four physical numbers and routes each pair explicitly.

**D1** uses the [Kitronik 3538-01 red flashing LED](https://resources.kitronik.co.uk/pdf/3538_Red_Flashing_5mm_LED.pdf) at (38, 24). The 5 mm clear lens has a 5.8 mm flange, 8.7 mm height and 2.54 mm lead pitch. The drawing marks the longer lead as the anode. It goes to round pad 2 on the right. The short lead by the flat goes to square pad 1 on the left. The datasheet names the leads, so 1 and 2 are board conventions. The guide enlarges the stock 0.7 mm drills to 1 mm for the 0.54 mm leads and uses 1.7 mm lands.

**R1** uses [Yageo MFR-25FBF52-16R](https://www.digikey.com/en/products/detail/yageo/MFR-25FBF52-16R/9138056), 16 Ω ±1%, ¼ W, at (38, 16). The [MFR-25 drawing, page 3](https://yageogroup.com/content/Resource%20Library/Datasheet/YAGEO-MFR_DATASHEET.pdf#page=3) gives a 6.3 ±0.5 mm long, 2.4 ±0.2 mm diameter body and 0.55 ±0.05 mm leads. Form the axial leads to 10.16 mm pitch for the 0.8 mm holes. Either orientation works.

## Voltage margin and bench checks

D1 generates its own nominal 2 Hz pulses. A plain red LED would stay lit. Kitronik lists 3–5 V and a 20 mA maximum, and [specifically supports a 3 V coin cell without a resistor](https://kitronik.co.uk/products/3538-red-flashing-5mm-water-clear-led-30deg-3500mcd). The added resistor limits current on a fresh cell. Assuming a 3.30 V source and 3.00 V across D1, the minimum resistance gives (3.30 − 3.00) / 15.84 ≈ 18.9 mA before cell sag. At 5 mA the nominal resistor drops 80 mV.

This estimate depends on D1's actual pulsed voltage. The sheet gives no startup threshold, minimum flashing current or current curve. At 3.00 V there is no guaranteed margin for R1 or [cell voltage sag under pulses](https://data.energizer.com/wp-content/uploads/2026/05/Lithium-Coin-app-manual-0526.pdf#page=3). Dim light, erratic flashing or early cutoff are possible with a tired or cold cell. Do not extrapolate battery life from the rated low-drain capacity or substitute a 5 V supply.

Before a fabrication run, check a 1:1 print with the parts and bench-test the series circuit. Check continuity across each switch row and isolation between rows until pressed. Measure the voltage across R1 during pulses, divide by the measured resistance and verify peak current stays below 20 mA. Measure D1 voltage and check repeated startup, sustained flashing while held and extinction on release with the intended cells. Confirm contact pressure, polarity and operation on a prototype before relying on the design.

## Verification

Run `bun test test/blinker.test.ts test/guides.e2e.test.ts`. The tests walk and undo every edit, check all 11 physical pads and export actual ZIPs in disposable projects with Pan auto-connect off. They compare light and dark ZIP bytes per vendor and inspect copper, paste, silk, profile, plated drills and BOM. These are local file checks. They do not establish vendor acceptance, parts availability, automated assembly compatibility or hardware performance.

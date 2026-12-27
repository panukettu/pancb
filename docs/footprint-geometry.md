# Generic footprint geometry

Check the ordered part's land pattern, board thickness and assembly tolerances before fabrication. The generic families use the examples below. A passing DRC checks the placed geometry against the selected rules. It cannot confirm part fit. Saved boards retain their embedded footprints.

## Lands and mask openings

- The 2520 and 3225 molded inductors use [Sumida 252012CDMCD/DS](https://products.sumida.com/products/pdf/252012CDMCDDS%20%28en%29.pdf) and [MCDMCF322520/DS](https://products.sumida.com/products/pdf/MCDMCF322520DS%20%28en%29.pdf#page=2) lands with 1.00 and 1.60 mm gaps. The 4040 uses [Coilcraft XGL4020](https://www.coilcraft.com/getmedia/76c9c081-4945-4c85-9129-9356e1ad6734/xgl4020.pdf#page=3) lands on 2.37 mm centers. These lands stay fixed across courtyard densities.
- Tantalum A and B use [KEMET T491, Table 2](https://content.kemet.com/datasheets/KEM_T2005_T491.pdf#page=15). PanCB L, N and M correspond to KEMET levels C, B and A.
- The 01005 chip lands fall within [Murata GRM02](https://pim.murata.com/asset/pim4/ceramicCapacitorSMD/GRM022D70J104ME05-01A-EN_PDF_CERAMICCAPACITORSMD) capacitor ranges. L, N and M leave 0.20, 0.18 and 0.16 mm between pads. Only L meets 0.20 mm clearance. Check resistor terminations separately.
- MLF-28 uses the 4 × 4 mm body, 0.40 mm pitch, 0.17–0.25 mm lead width and nominal 2.60 mm exposed pad from [Microchip MK](https://ww1.microchip.com/downloads/aemDocuments/documents/package-outline-drawings/c04-00144b.pdf#page=2) as inputs to the land calculation. SOT-89 uses a continuous pin 2 land based on [onsemi 528AH](https://www.onsemi.com/download/package-drawing/pdf/528ah.pdf).
- The 0.40 mm pitch WLCSP uses 0.04 mm radial NSMD mask expansion, following the diameter difference in [Nexperia AN10439, Table 2](https://assets.nexperia.com/documents/application-note/AN10439.pdf). Verify copper size against the specific wafer package. M leaves 0.11 mm of mask, below the PCBWay profile's 0.12 mm. Mask-defined pads leave 0.09–0.11 mm of copper clearance across densities, below the blank board's 0.15 mm.

DRC compares mask openings on their actual sides after applying margins. Copper-only thermal vias add no separate mask openings. Overlapping openings on the same numbered terminal form one opening. Separate openings still need a mask dam, including between pads on the same net. Stitch drills in plated mounting lands remain subject to drill spacing.

## Through-hole profile limits

These are minimum radial rings in millimeters measured on PanCB’s generated through-hole pads with default numeric parameters. Check the actual embedded footprint on saved boards. On [JLCPCB FR-4](fabrication.md#jlcpcb-mechanical-checks) with 1 oz copper, values below 0.18 fail on two layers and values below 0.15 fail on four. At 2 oz every value in this table falls below 0.254.

| Generic footprint                                                                                                  | L     | N     | M     |
| ------------------------------------------------------------------------------------------------------------------ | ----- | ----- | ----- |
| [1.27 mm header](../src/shared/footprints/connectors-header.ts) and [TO-92](../src/shared/footprints/discretes.ts) | 0.185 | 0.160 | 0.135 |
| [JST ZH](../src/shared/footprints/connectors-wire.ts)                                                              | 0.175 | 0.150 | 0.125 |
| [JST PH](../src/shared/footprints/connectors-wire.ts)                                                              | 0.225 | 0.200 | 0.175 |
| [Molex PicoBlade](../src/shared/footprints/connectors-wire.ts)                                                     | 0.175 | 0.175 | 0.175 |

The generic [USB-C and Micro-USB](../src/shared/footprints/connectors-usb.ts) through-hole contacts have a 0.150 mm ring. These limits apply to the generated geometries. Check the mating part’s drawing before changing a hole or land.

## Connectors and switches

- Molex PicoBlade through-hole [53047](https://www.molex.com/content/dam/molex/molex-dot-com/products/automated/en-us/salesdrawingpdf/530/53047/530471010_sd.pdf?inline=) and [53048](https://www.molex.com/content/dam/molex/molex-dot-com/products/automated/en-us/salesdrawingpdf/530/53048/530480710_sd.pdf) use 0.50 mm nominal holes on 1.25 mm centers. The drawings show a 0.8 mm PCB. Check lead projection on thicker boards.
- [USB Type-C Release 2.0, Figures 3-5 and 3-7](https://www.usb.org/sites/default/files/USB%20Type-C%20Spec%20R2.0%20-%20August%202019%5F0.pdf#page=50) give example layouts. Generic 20/24-contact variants use opposing, centered 0.50 mm grids. The reduced contact set, peg locations, shield tabs and mid-mount notch are generic. Match all of these to the exact receptacle drawing.
- The MX hotswap footprint uses the 3.05 mm holes in the [Kailh CPG151101S11 layout, sheet 1](https://www.kailhswitch.com/uploads/15927/files/CPG151101S11.pdf?rnd=729#page=1) and 1.70 mm [Cherry MX locating holes](https://media.digikey.com/pdf/Data%20Sheets/Cherry%20PDFs/MX%20Series.pdf#page=2). The nearest nominal NPTH gap is about 0.465 mm, from 1.27 mm and 2.54 mm center offsets minus both radii. [All seven built-in profiles pass](../test/catalog-drc.test.ts). A saved or custom 0.50 mm hole gap rejects this layout. JLCPCB’s [0.50 mm NPTH minimum](fabrication.md#jlcpcb-mechanical-checks) applies to diameter.
- The [Kailh Choc CPG135001D01 switch](https://www.kailhswitch.com/Content/upload/pdf/201915927/CPG135001D01_-_Red_Linear_Choc.pdf) locates the contacts 5.90 and 3.80 mm from the stem, a 2.10 mm offset. The [CPG135001S30 socket](https://www.kailhswitch.com/Content/upload/pdf/202115927/CPG135001S30-data-sheet.pdf) specifies 2.20 mm between its 3.00 mm bores. Both give 5.00 mm on the other axis. The socket layout omits the switch stem datum. PanCB retains the switch centers for both variants. Confirm the combined layout with Kailh before ordering a hotswap board.

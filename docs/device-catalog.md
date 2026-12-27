# Logic, analog and power devices

Use the exact manufacturer part number with [`search_parts`](pcb-tools.md#pin-evidence). Check `fixedMpn`, then pass the returned `partId` to `inspect_part` for the dated datasheet, pin functions and local pad coordinates. The catalog records package identity independently of current availability.

## TI narrow SOIC

| Package | Manufacturer datasheets                                                                                                                                                                                                                                                                                           |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SOIC-14 | [SN74HC00D](https://www.ti.com/lit/ds/symlink/sn74hc00.pdf), [SN74HC04D](https://www.ti.com/lit/ds/symlink/sn74hc04.pdf), [SN74HC08D](https://www.ti.com/lit/ds/symlink/sn74hc08.pdf), [SN74HC14D](https://www.ti.com/lit/ds/symlink/sn74hc14.pdf), [SN74HC164D](https://www.ti.com/lit/ds/symlink/sn74hc164.pdf) |
| SOIC-16 | [SN74HC138D](https://www.ti.com/lit/ds/symlink/sn74hc138.pdf), [SN74HC165D](https://www.ti.com/lit/ds/symlink/sn74hc165.pdf), [SN74HC595D](https://www.ti.com/lit/ds/symlink/sn74hc595.pdf)                                                                                                                       |

TI lists the five SOIC-14 codes and SN74HC138D as obsolete in the package option addenda reviewed on 2026-12-27. The current addenda omit two historical codes. TI's Logic Cross-Reference identifies [SN74HC165D on page 58](https://www.ti.com/pdfs/logic/logiccrossref.pdf#page=58) and [SN74HC595D on page 105](https://www.ti.com/pdfs/logic/logiccrossref.pdf#page=105) in the TI Orderable Part # column.

The D drawings specify 1.27 mm pitch, a 3.8–4.0 mm body width and a 5.8–6.2 mm span across the leads. The [SN74HC165 mechanical drawing](https://www.ti.com/lit/ds/symlink/sn74hc165.pdf#page=33) resolves the 6.20 mm dimension on the first page. The generator uses a 3.9 mm body and IPC lands. SN74HC595DW has a different, wider body.

## TI plastic DIP

| Package     | Manufacturer datasheets                                                                                           | Maximum body length |
| ----------- | ----------------------------------------------------------------------------------------------------------------- | ------------------- |
| PDIP-8 (P)  | [TLC555CP](https://www.ti.com/lit/ds/symlink/tlc555.pdf)                                                          | 10.16 mm            |
| PDIP-14 (N) | [LM348N](https://www.ti.com/lit/ds/symlink/lm348.pdf)                                                             | 19.69 mm            |
| PDIP-16 (N) | [CD4017BE](https://www.ti.com/lit/ds/symlink/cd4017b.pdf), [TL494CN](https://www.ti.com/lit/ds/symlink/tl494.pdf) | 19.69 mm            |

The generator uses the maximum body length for the courtyard, 7.62 mm rows and 2.54 mm pitch. Allow for lead forming and up to 5.08 mm height. The generic 3D model shows 4.2 mm. On both DIP and SOIC footprints, pin 1 is at upper left and numbering proceeds down the left side in top view.

## Regulator and MOSFET

- [ST L7805ACV](https://www.st.com/resource/en/datasheet/l78.pdf) uses single-gauge TO-220 per Table 27. Viewed from the marked front, the leads run from input through ground to output. The vertical footprint places pin 1 at negative X and the grounded tab toward positive Y. Check heatsink clearance and finished holes against Table 20.
- [Diodes Incorporated DMN3051L-7](https://www.diodes.com/datasheet/download/DMN3051L.pdf) uses SOT-23. Rotate the page 1 top view clockwise 90° to match the footprint. Gate is upper left, source lower left and drain on the right. The IPC lands differ from the suggested layout on page 5.

## Pin coverage

None of these packages has a documented NC terminal. Unused logic outputs may remain open. Give every CMOS logic input a defined level. TLC555CP allows an open CONT pin through its internal divider. For TL494CN, connect both transistor terminals of each channel in use. Pin coverage checks individual connections and cannot infer which channels a circuit needs.

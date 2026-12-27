# Starter board assembly notes

## OLED Handheld

Connect a protected 1S LiPo to J1. Check the cable against the board markings before connection. Pin 1 is positive and pin 2 is ground. The board has no charger, low-voltage cutoff or reverse-polarity protection.

SW_PWR switches VBAT onto VSYS. U2 supplies the OLED and Qwiic from its 3.3 V output. Use 3.7–4.2 V at VSYS under load and budget 100 mA total for both loads at room temperature. This allows headroom for dropout. The LDO cannot boost a discharged cell and the output can fall below 3.3 V. Verify operation at the lowest loaded voltage.

Choose a 3.3 V OLED module with pins GND, VCC, SCL, SDA in order. J2 follows the [SparkFun Qwiic schematic](https://cdn.sparkfun.com/assets/7/d/6/c/3/SparkFun_Qwiic_MultiPort_Schematic.pdf) in the order GND, 3.3 V, SDA, SCL. Use a single rail source. Isolate a separately powered controller’s supply pin and provide I²C pull-ups to 3.3 V on the bus.

## XT30 Power Hub

Supply **regulated 5 V DC only** (4.75–5.25 V) at J1. Never connect a multi-cell pack directly. The hub has no reverse-polarity protection.

Fit **Amass XT30UPB-M30.G.Y** from the top. With the board title upright, align the two bevels in the mating opening with the upper end of the silk outline. The square end with the molded `+` faces the lower pin-one dot. The two holes allow the part to be soldered either way. Check the key and cable polarity before applying power. The [Amass drawing and PCB layout](footprint-geometry.md#amass-xt30) show how to identify the contacts.

| Connector | Position in top view         | Connection                     |
| --------- | ---------------------------- | ------------------------------ |
| J1        | Lower pin 1 at (11, 19.5) mm | VIN +                          |
| J1        | Upper pin 2 at (11, 24.5) mm | GND −                          |
| J2        | Lower pin 1, upper pin 2     | VSW + (5 V through SW1), GND − |
| J3        | Lower pin 1, upper pin 2     | 3V3 + (U1 output), GND −       |
| J4        | Pins 1–4 from left to right  | VSW +, 3V3 +, GND −, GND −     |

The hub's placement file rotates J1 by 90° about (11, 22) mm. Compare the top legend and copper with the plated drill file before ordering. Existing projects keep their embedded footprints. Recheck saved designs that list XT30U-M or have 2.2 mm holes.

Budget 100 mA total on 3.3 V including the indicator at room temperature. At 5.25 V in and 3.3 V out, the regulator dissipates about 0.20 W at this load. Check temperature in the intended enclosure. Size the switched load for the switch, traces and terminals.

## Regulator assembly

Both boards use the [Diodes AP2112K-3.3, SOT25](https://www.diodes.com/datasheet/download/AP2112.pdf) (DS39724, pp. 1–3, 8 and 14). Pins 1 and 3 take the switched input, pin 2 is ground, pin 4 stays open and pin 5 is the output. The recommended input ceiling is 6 V. The 3.3 V version lists 200 mV maximum dropout at 300 mA. The board budgets above are design assumptions pending bench validation.

Fit C1 at the input and C2 at the output with 10 µF 0805 ceramic capacitors, X5R or X7R, rated for at least 10 V. Check the manufacturer's DC bias and tolerance curves for at least 1 µF effective capacitance on each rail.

## MEMS Mic + Audio

Use the bare [INMP441](https://product.tdk.com/system/files/dam/doc/product/sw_piezo/mic/mems-mic/data_sheet/inmp441.pdf) (DS-INMP441-00 Rev. 1.1, Table 6 and Figures 13–16). With the board upright in the editor, align the package dot with the upper-right pin 1 mark. The 4.72 × 3.76 mm package has eight rectangular lands on 1.05 mm pitch. Pin 5 is a ground ring surrounding a 0.50 mm non-plated acoustic hole 1.29 mm left of the package center. Leave the underside open.

The [TDK datasheet, p. 17](https://product.tdk.com/system/files/dam/doc/product/sw_piezo/mic/mems-mic/data_sheet/inmp441.pdf#page=17) recommends a 0.50–1.00 mm sound hole and shows a 0.96 mm ring inner diameter. The starter’s 0.50 mm hole leaves a nominal 0.230 mm radial gap. KiCad 9.0.4 flags about 0.229 mm at the ring and 0.230 mm at the two ground tracks against its default 0.250 mm hole clearance.

Both the Gerber and KiCad exports split the ground ring stencil into two apertures around the acoustic hole. The eight rectangular paste openings measure 0.35 × 0.55 mm, inset 0.025 mm from each edge of the copper lands.

Supply 3.3 V and ground on J2 pins 1 and 2. Supply I²S clock and word select on pins 3 and 4, and read data on pin 5. The microphone uses the left channel with L/R grounded, CHIPEN tied to VDD, a 100 nF X7R bypass between pins 7 and 6 and a 100 kΩ pull-down on SD. The TRS jack and volume control are available for additional circuitry. The board requires an external I²S controller.

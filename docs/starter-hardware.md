# Starter board assembly notes

## OLED Handheld

Connect a protected 1S LiPo to J1. Check the cable against the board markings before connection. Pin 1 is positive and pin 2 is ground. The board has no charger, low-voltage cutoff or reverse-polarity protection.

SW_PWR switches VBAT onto VSYS. U2 supplies the OLED and Qwiic from its 3.3 V output. Use 3.7–4.2 V at VSYS under load and budget 100 mA total for both loads at room temperature. This allows headroom for dropout. The LDO cannot boost a discharged cell and the output can fall below 3.3 V. Verify operation at the lowest loaded voltage.

Choose a 3.3 V OLED module with pins GND, VCC, SCL, SDA in order. J2 follows the [SparkFun Qwiic schematic](https://cdn.sparkfun.com/assets/7/d/6/c/3/SparkFun_Qwiic_MultiPort_Schematic.pdf) in the order GND, 3.3 V, SDA, SCL. Use a single rail source. Isolate a separately powered controller’s supply pin and provide I²C pull-ups to 3.3 V on the bus.

## XT30 Power Hub

Supply **regulated 5 V DC only** (4.75–5.25 V) at J1. Check pin 1 for VIN and pin 2 for ground. Never connect a multi-cell pack directly. SW1 passes the input through to J2 and J4 pin 1 as VSW. U1 feeds J3 and J4 pin 2 at 3.3 V. J4 pins 3 and 4 are ground.

Budget 100 mA total on 3.3 V including the indicator at room temperature. At 5.25 V in and 3.3 V out, the regulator dissipates about 0.20 W at this load. Check temperature in the intended enclosure. Size the switched load for the switch, traces and terminals.

## Regulator assembly

Both boards use the [Diodes AP2112K-3.3, SOT25](https://www.diodes.com/datasheet/download/AP2112.pdf) (DS39724, pp. 1–3, 8 and 14). Pins 1 and 3 take the switched input, pin 2 is ground, pin 4 stays open and pin 5 is the output. The recommended input ceiling is 6 V. The 3.3 V version lists 200 mV maximum dropout at 300 mA. The board budgets above are design assumptions pending bench validation.

Fit C1 at the input and C2 at the output with 10 µF 0805 ceramic capacitors, X5R or X7R, rated for at least 10 V. Check the manufacturer's DC bias and tolerance curves for at least 1 µF effective capacitance on each rail.

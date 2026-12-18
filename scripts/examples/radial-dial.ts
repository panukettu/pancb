import type { BoardBuilder, PolarCell } from "../../src/cli/sdk.ts";

const CENTER = { x: 30, y: 32 };
const LEDS = 11;

function ledNets(cell: PolarCell) {
  return { 1: `LED_K${cell.index + 1}`, 2: "3V3" };
}

function headerNets() {
  const nets = ["ENC_A", "ENC_B", "GND", "ENC_SW", "3V3"];
  const leds = Array.from({ length: LEDS }, (_, i) => `LED_K${i + 1}`);
  return Object.fromEntries([...nets, ...leds].map((net, i) => [String(i + 1), net]));
}

/** Teenage Engineering–style encoder faceplate: 41-tick scale linked to the encoder plus an LED arc. */
export default function build(sdk: BoardBuilder) {
  sdk
    .meta({ name: "Radial Dial" })
    .fabProfile("jlcpcb-2l-std")
    .stackup({ maskColor: "white", silkColor: "black", finish: "enig" })
    .roundedOutline(60, 60, 6)
    .addMountingHole({ x: 4.5, y: 4.5, drillMm: 3.2 })
    .addMountingHole({ x: 55.5, y: 4.5, drillMm: 3.2 })
    .addMountingHole({ x: 55.5, y: 55.5, drillMm: 3.2 })
    .addMountingHole({ x: 4.5, y: 55.5, drillMm: 3.2 })
    .place(
      "ENC1",
      "EC11",
      { familyId: "ec11" },
      {
        ...CENTER,
        pinNets: { A: "ENC_A", B: "ENC_B", C: "GND", S1: "ENC_SW", S2: "GND", MP: "GND" },
      },
    )
    .addRadialDial("ENC1", { innerRadiusMm: 12, count: 41, majorEvery: 10 })
    .placePolar({
      refPrefix: "LED",
      value: "WHITE",
      footprint: { familyId: "smd-led", params: { size: "0603" } },
      count: LEDS,
      center: CENTER,
      radiusMm: 17.5,
      startAngleDeg: 240,
      endAngleDeg: -60,
      rotationOffsetDeg: 90,
      pinNets: ledNets,
    })
    .place(
      "J1",
      "Dial 2x8",
      { familyId: "header", params: { rows: 2, pinsPerRow: 8 } },
      {
        x: 30,
        y: 6,
        rotDeg: 90,
        pinNets: headerNets(),
      },
    )
    .addArt({
      name: "Backlight",
      finishRecipe: "light-window",
      side: "top",
      geometry: {
        kind: "polygon",
        points: [
          { x: 27, y: 52 },
          { x: 33, y: 52 },
          { x: 33, y: 55 },
          { x: 27, y: 55 },
        ],
      },
    });
}

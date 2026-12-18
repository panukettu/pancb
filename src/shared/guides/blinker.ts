import type { BoardOp, EmbeddedFootprint, Point2D } from "../../types.ts";
import { generateFootprint } from "../footprints/catalog.ts";
import { assembleFootprint, COLORS } from "../footprints/ipc7351.ts";
import { roundedRectContour } from "../model/geometry.ts";

export interface BlinkerStep {
  id: string;
  title: string;
  instruction: string;
  ops: BoardOp[];
}

function holder() {
  const fp = generateFootprint("cr2032-holder");
  const pads = fp.pads.map((pad) => {
    if (pad.number === "2") {
      return { ...pad, shape: "rect" as const, widthMm: 5, heightMm: 5 };
    }
    return { ...pad, x: Math.sign(pad.x) * 11.25, widthMm: 1.8, heightMm: 5.6 };
  });
  return assembleFootprint({
    name: "CR2032_Keystone_3034",
    family: fp.family,
    packageKey: "cr2032",
    mount: fp.mount,
    pads,
    body: { size: { w: 23, h: 21 }, height: 4.2, color: COLORS.body },
    courtyardExcess: 0.25,
    detailed: fp.model3d.detailed.filter((part) => !part.name?.startsWith("lead-")),
    cutoutTools: fp.model3d.cutoutTools,
  });
}

function button() {
  const fp = generateFootprint("tact-switch", { variant: "6x6" });
  // Omron B3F top view has 4,3 above 2,1. The generic switch groups columns.
  const pads = fp.pads.map((pad) => {
    const [left, right] = pad.y > 0 ? ["4", "3"] : ["2", "1"];
    return { ...pad, number: pad.x < 0 ? left : right };
  });
  return assembleFootprint({
    name: "SW_Omron_B3F-1000",
    family: fp.family,
    packageKey: "tact-6x6",
    mount: fp.mount,
    pads,
    body: { size: { w: 6, h: 6 }, height: 3.5, color: COLORS.body },
    courtyardExcess: 0.25,
    cutoutTools: fp.model3d.cutoutTools,
  });
}

function flashingLed() {
  const fp = generateFootprint("tht-led", { size: "5mm" });
  return {
    ...fp,
    id: "led-kitronik-3538",
    name: "LED_Kitronik_3538-01",
    pads: fp.pads.map((pad) => ({ ...pad, drillMm: 1, widthMm: 1.7, heightMm: 1.7 })),
  };
}

interface Part extends Point2D {
  ref: string;
  value: string;
  manufacturer: string;
  mpn: string;
}

function place(footprint: EmbeddedFootprint, part: Part): BoardOp[] {
  const { ref, x, y, value, manufacturer, mpn } = part;
  return [
    { op: "upsert-footprint", footprint },
    {
      op: "add-component",
      component: {
        id: ref,
        ref,
        value,
        footprintId: footprint.id,
        mount: footprint.mount,
        x,
        y,
        rotDeg: 0,
        side: "top",
        locked: false,
        dnp: false,
        pinNets: {},
        sourcing: { manufacturer, mpn },
      },
    },
  ];
}

function connect(id: string, pinNets: Record<string, string>): BoardOp {
  return { op: "update-component", id, patch: { pinNets } };
}

function net(id: string): BoardOp {
  return { op: "upsert-net", net: { id, name: id, netClass: "power" } };
}

type XY = [x: number, y: number];

function route(netId: string, [x, y]: XY, ...path: [XY, ...XY[]]): BoardOp[] {
  const tracks: BoardOp[] = [];
  let start = { x, y };
  for (const [nextX, nextY] of path) {
    const end = { x: nextX, y: nextY };
    tracks.push({
      op: "add-track",
      track: {
        id: `trace-${netId}-${nextX}-${nextY}`,
        kind: "line",
        netId,
        layer: "F.Cu",
        widthMm: 0.5,
        start,
        end,
      },
    });
    start = end;
  }
  return tracks;
}

function label(ref: string, text: string, x: number, y: number, id = ref): BoardOp {
  return {
    op: "add-art",
    art: {
      id: `silk-${id}`,
      anchorComponentId: ref,
      side: "top",
      finishRecipe: "silkscreen",
      geometry: { kind: "text", text, x, y, fontSizeMm: 1.2, rotDeg: 0 },
    },
  };
}

export const blinkerSteps: BlinkerStep[] = [
  {
    id: "outline",
    title: "Shape the board",
    instruction: "Draw a 50 × 32 mm board with 3 mm corner radii.",
    ops: [{ op: "set-outline", outline: roundedRectContour(50, 32, 3) }],
  },
  {
    id: "holder",
    title: "Place the CR2032 holder",
    instruction:
      "Put BT1 on the left. Both tabs touch the positive clip. The center pad touches the negative face.",
    ops: place(holder(), {
      ref: "BT1",
      x: 15,
      y: 16,
      value: "CR2032 3V Keystone 3034",
      manufacturer: "Keystone Electronics",
      mpn: "3034",
    }),
  },
  {
    id: "switch",
    title: "Add the pushbutton",
    instruction:
      "Place SW1 at the lower right. Holding it closes the gap between the two rows of pins.",
    ops: place(button(), {
      ref: "SW1",
      x: 38,
      y: 8.25,
      value: "B3F-1000",
      manufacturer: "Omron",
      mpn: "B3F-1000",
    }),
  },
  {
    id: "led",
    title: "Place the flashing red LED",
    instruction:
      "Place D1 above the button. The Kitronik 3538-01 flashes at 2 Hz on its own. Its long lead goes on the right.",
    ops: place(flashingLed(), {
      ref: "D1",
      x: 38,
      y: 24,
      value: "Red flashing 3538-01",
      manufacturer: "Kitronik",
      mpn: "3538-01",
    }),
  },
  {
    id: "resistor",
    title: "Add the series resistor",
    instruction:
      "Put R1 between the switch and LED. Its 16 Ω resistance limits current from a fresh cell.",
    ops: place(generateFootprint("axial", { bodyDiameter: 2.4 }), {
      ref: "R1",
      x: 38,
      y: 16,
      value: "16R",
      manufacturer: "Yageo",
      mpn: "MFR-25FBF52-16R",
    }),
  },
  {
    id: "nets",
    title: "Connect the pins",
    instruction:
      "Define the path from BT1 through SW1, R1 and D1 back to BT1. Airwires show where copper is still missing.",
    ops: [
      net("BAT+"),
      net("SW"),
      net("LED+"),
      net("GND"),
      connect("BT1", { "1": "BAT+", "2": "GND" }),
      connect("SW1", { "1": "BAT+", "2": "BAT+", "3": "SW", "4": "SW" }),
      connect("R1", { "1": "SW", "2": "LED+" }),
      connect("D1", { "1": "GND", "2": "LED+" }),
    ],
  },
  {
    id: "route-power",
    title: "Route battery power",
    instruction: "Join both positive tabs with a 0.5 mm trace and run it to pins 1 and 2 of SW1.",
    ops: [
      ...route("BAT+", [3.75, 16], [3.75, 9], [8.75, 4], [21.25, 4], [26.25, 9], [26.25, 16]),
      ...route("BAT+", [26.25, 9], [29.25, 9], [32.25, 6], [34.75, 6], [41.25, 6]),
    ],
  },
  {
    id: "route-led",
    title: "Complete the loop",
    instruction:
      "Route pins 3 and 4 through R1 to the LED anode. Return the cathode to the center of BT1.",
    ops: [
      ...route("SW", [41.25, 10.5], [34.75, 10.5], [32.92, 12.33], [32.92, 16]),
      ...route("LED+", [43.08, 16], [43.08, 20.19], [39.27, 24]),
      ...route("GND", [15, 16], [23, 24], [36.73, 24]),
    ],
  },
  {
    id: "labels",
    title: "Mark the silkscreen",
    instruction: "Label the four parts and mark the battery and LED polarities for assembly.",
    ops: [
      label("BT1", "BT1 CR2032 + UP", 0, 13),
      label("SW1", "SW1 HOLD", 0, -5.65),
      label("D1", "D1 RED 2HZ", 0, 5),
      label("D1", "-", -4.5, 0, "cathode"),
      label("D1", "+", 4.5, 0, "anode"),
      label("R1", "R1 16R", 0, 3.5),
    ],
  },
];

import type { BoardDocument, EmbeddedFootprint, Point2D } from "../../types.ts";

type InnerLayer = "In1.Cu" | "In2.Cu";

interface StackupConflict {
  id: string;
  layer: InnerLayer;
  point: Point2D | undefined;
}

export const INNER_LAYER_ERROR = "Inner copper or keepouts require a four-layer stackup";

function innerLayer(name: string): name is InnerLayer {
  return name === "In1.Cu" || name === "In2.Cu";
}

function footprintLayer(fp: EmbeddedFootprint) {
  for (const pad of fp.pads) {
    const layer = pad.mount === "smd" && pad.layers.find(innerLayer);
    if (layer) {
      return layer;
    }
  }
  for (const graphic of fp.graphics) {
    if (innerLayer(graphic.layer)) {
      return graphic.layer;
    }
  }
  return undefined;
}

function innerRoute({ tracks, vias, zones }: BoardDocument["routes"]): StackupConflict | undefined {
  for (const { id, layer, start } of tracks) {
    if (innerLayer(layer)) {
      return { id, layer, point: start };
    }
  }
  for (const via of vias) {
    const layer = via.layers.find(innerLayer);
    if (layer) {
      return { id: via.id, layer, point: via };
    }
  }
  for (const { id, layer, outline } of zones) {
    if (innerLayer(layer)) {
      return { id, layer, point: outline[0] };
    }
  }
  return undefined;
}

function innerFeature(doc: BoardDocument): StackupConflict | undefined {
  for (const { id, layer, shape } of doc.keepouts) {
    if (innerLayer(layer)) {
      return { id, layer, point: shape[0] };
    }
  }
  for (const part of doc.components) {
    const fp = doc.footprints[part.footprintId];
    const layer = fp && footprintLayer(fp);
    if (layer) {
      return { id: part.id, layer, point: part };
    }
  }
  return undefined;
}

export function stackupConflict(doc: BoardDocument) {
  if (doc.stackup.layers === 4) {
    return undefined;
  }
  return innerRoute(doc.routes) ?? innerFeature(doc);
}

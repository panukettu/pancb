import type { PanProposalDiff } from "../types.ts";

function countLabel(count: number, noun: string) {
  if (!count) {
    return "";
  }
  return `+${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function proposalAdditions({ addedIds, previewDoc }: PanProposalDiff) {
  const added = new Set(addedIds);
  const parts = previewDoc.components.filter(({ id }) => added.has(id));
  const footprints = addedIds.filter((id) => Object.hasOwn(previewDoc.footprints, id)).length;
  const nets = previewDoc.nets.filter(({ id }) => added.has(id)).length;
  const other = added.size - parts.length - footprints - nets;
  const counts = [
    countLabel(parts.length, "part"),
    countLabel(footprints, "footprint"),
    countLabel(nets, "net"),
    countLabel(other, "board item"),
  ].filter(Boolean);
  return { counts };
}

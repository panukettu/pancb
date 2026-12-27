import type { BoardDocument, BoardOp, DesignRules, FabProfileId } from "../../types.ts";

const standard: Omit<DesignRules, "profileId"> = {
  qualified: "experimental",
  effectiveDate: "2026-12-15",
  minTrackWidthMm: 0.15,
  minClearanceMm: 0.15,
  minViaDiameterMm: 0.6,
  minViaDrillMm: 0.3,
  minAnnularRingMm: 0.15,
  minHoleDiameterMm: 0.3,
  minHoleToHoleMm: 0.25,
  minCopperToEdgeMm: 0.3,
  minMaskSliverMm: 0.1,
  minSilkWidthMm: 0.15,
  minSilkToPadMm: 0.15,
  autoClipSilk: false,
};
const fine = {
  ...standard,
  minTrackWidthMm: 0.1,
  minClearanceMm: 0.1,
  minViaDiameterMm: 0.4,
  minViaDrillMm: 0.2,
  minAnnularRingMm: 0.1,
  minHoleDiameterMm: 0.2,
  minHoleToHoleMm: 0.2,
  minSilkWidthMm: 0.12,
};
export const FAB_PROFILES: Record<FabProfileId, DesignRules> = {
  "jlcpcb-2l-std": { ...standard, profileId: "jlcpcb-2l-std" },
  "jlcpcb-2l-adv": { ...fine, profileId: "jlcpcb-2l-adv" },
  "jlcpcb-4l-std": {
    ...standard,
    profileId: "jlcpcb-4l-std",
    minTrackWidthMm: 0.12,
    minClearanceMm: 0.12,
  },
  "jlcpcb-4l-adv": {
    ...fine,
    profileId: "jlcpcb-4l-adv",
    minTrackWidthMm: 0.09,
    minClearanceMm: 0.09,
    minViaDiameterMm: 0.35,
    minViaDrillMm: 0.15,
  },
  "pcbway-2l-std": { ...standard, profileId: "pcbway-2l-std", minMaskSliverMm: 0.12 },
  "pcbway-4l-std": {
    ...standard,
    profileId: "pcbway-4l-std",
    minTrackWidthMm: 0.13,
    minClearanceMm: 0.13,
    minMaskSliverMm: 0.12,
  },
  "generic-2l": {
    ...standard,
    profileId: "generic-2l",
    minTrackWidthMm: 0.2,
    minClearanceMm: 0.2,
    minCopperToEdgeMm: 0.4,
  },
};
export function getFabProfile(id: FabProfileId): DesignRules {
  return { ...FAB_PROFILES[id] };
}

export function fabProfileLayers(id: FabProfileId) {
  return id.includes("-4l-") ? 4 : 2;
}

export function fabProfileOps(fabProfileId: FabProfileId): BoardOp[] {
  return [
    { op: "set-meta", meta: { fabProfileId } },
    { op: "set-rules", rules: getFabProfile(fabProfileId) },
    { op: "set-stackup", stackup: { layers: fabProfileLayers(fabProfileId) } },
  ];
}

export function mechanicalRules({ rules, stackup }: BoardDocument) {
  const { minAnnularRingMm: ring, minHoleToHoleMm: gap, minHoleDiameterMm: hole } = rules;
  if (!rules.profileId.startsWith("jlcpcb-") || stackup.substrate !== "fr4") {
    return {
      pthRing: ring,
      viaRing: ring,
      padGap: gap,
      viaGap: gap,
      holeGap: gap,
      npthTrackGap: rules.minClearanceMm,
      platedSlot: hole,
      nonPlatedSlot: hole,
      nonPlatedHole: hole,
    };
  }
  const twoLayer = stackup.layers === 2;
  const oneOzRing = twoLayer ? 0.18 : 0.15;
  return {
    pthRing: Math.max(ring, stackup.copperOz === 2 ? 0.254 : oneOzRing),
    viaRing: Math.max(ring, 0.05),
    padGap: Math.max(gap, 0.45),
    viaGap: Math.max(gap, 0.2),
    holeGap: gap,
    npthTrackGap: Math.max(rules.minClearanceMm, 0.2),
    platedSlot: Math.max(hole, twoLayer ? 0.5 : 0.35),
    nonPlatedSlot: Math.max(hole, 1),
    nonPlatedHole: Math.max(hole, 0.5),
  };
}

import { useMemo } from "react";

import {
  assignmentLabel,
  componentChanges,
  previousNet,
  type ComponentChange,
} from "../../shared/electrical.ts";
import { pinRouting } from "../../shared/pin-routing.ts";
import { computeConnectivity } from "../../shared/routing/index.ts";
import type { Net, PanProposalDiff } from "../../types.ts";
import { proposalAdditions } from "../proposal.ts";
import { studio, useStudioStore } from "../store.ts";

interface PartProps {
  change: ComponentChange;
  proposal: PanProposalDiff;
  routing: ReturnType<typeof pinRouting>;
}

function Part({ change, proposal, routing }: PartProps) {
  const { component, kind, pins } = change;
  const { id, ref, value, footprintId } = component;
  const name = proposal.previewDoc.footprints[footprintId]?.name;
  const label = value.trim() && value !== name ? value : name?.replaceAll("_", " ");
  const previous = kind === "modified" ? change.previous.pins : [];
  const prior = new Map(previous.map((pin) => [pin.number, pin]));
  const status = routing.get(id);
  return (
    <section className="proposal-part">
      <header>
        <span>
          <strong>{ref}</strong> · {label}
        </span>
        <small>{kind === "added" ? "Added" : "Modified"}</small>
      </header>
      <table aria-label={`${ref} pins`}>
        <tbody>
          {pins.map((pin) => (
            <tr key={pin.number}>
              <th scope="row">{pin.number}</th>
              <td>{assignmentLabel(pin.net, previousNet(pin, prior.get(pin.number)))}</td>
              <td>{status?.get(pin.number)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function netRenames(before: Net[], after: Net[]) {
  const prior = new Map(before.map((net) => [net.id, net.name]));
  return after.flatMap(({ id, name }) => {
    const old = prior.get(id);
    return old !== undefined && old !== name
      ? [
          <div key={id}>
            Net {old} → {name}
          </div>,
        ]
      : [];
  });
}

interface ChangesProps {
  proposal: PanProposalDiff;
}
function ProposalChanges({ proposal }: ChangesProps) {
  const original = useStudioStore((s) => s.reviewBase ?? s.project.document);
  const { previewDoc, movedIds, removedIds } = proposal;
  const changes = useMemo(() => componentChanges(original, previewDoc), [original, previewDoc]);
  const routing = useMemo(() => pinRouting(previewDoc), [previewDoc]);
  const { counts } = proposalAdditions(proposal);
  if (movedIds.length) {
    counts.push(`${movedIds.length} changed`);
  }
  if (removedIds.length) {
    counts.push(`−${removedIds.length} removed`);
  }
  return (
    <div role="region" aria-label="Board changes" className="proposal-changes">
      {counts.length > 0 && <div className="diff-counts">{counts.join(" · ")}</div>}
      {netRenames(original.nets, previewDoc.nets)}
      {changes.map(
        (change) =>
          change.kind !== "removed" && (
            <Part key={change.component.id} change={change} proposal={proposal} routing={routing} />
          ),
      )}
    </div>
  );
}
export function Proposal() {
  const p = useStudioStore((s) => s.pendingProposal);
  const unrouted = useMemo(() => (p ? computeConnectivity(p.previewDoc).unroutedCount : 0), [p]);
  const canUndoPan = useStudioStore((s) => Boolean(s.undoStack?.pan));
  if (!p) {
    return canUndoPan ? (
      <button type="button" onClick={() => studio.undo()}>
        Undo Pan edit
      </button>
    ) : null;
  }
  return (
    <div className="proposal">
      <div className="diff-head">
        <strong>Preview</strong>
        <span className={p.drcAfter > p.drcBefore ? "error" : ""}>
          DRC {p.drcBefore} → {p.drcAfter} · {unrouted} unrouted
        </span>
      </div>
      <ProposalChanges proposal={p} />
      <div className="row">
        <button type="button" className="primary" onClick={() => studio.acceptProposal()}>
          Accept
        </button>
        <button type="button" onClick={() => studio.discardProposal()}>
          Discard
        </button>
      </div>
    </div>
  );
}

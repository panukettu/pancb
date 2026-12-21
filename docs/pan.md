# Pan AI and schematic review

Open a project, choose a starter in **Templates**, or open **Pan AI** and choose **New board** for a blank design. Use **⌘L** to expand the floating prompt. In Pan settings, choose a provider, then a model and effort if available. If the provider disappears, Pan keeps your draft. Select a provider and send again. If a model or effort expires during reconnection, review the updated settings and send again.

**Ask** focuses on inspecting the board and explaining the result. **Design** proactively edits the draft. Both modes share the same PCB tools and in-memory draft workflow on saved and unsaved boards, while read-only boards remain inspection-only. Live draft updates stream to **Board** and **Schematic** with routed-net counts, remaining airwires, and pending or current DRC while conflicting edits, Undo, Redo, and fabrication exports stay paused. Only **Accept** changes the project.

Follow-ups use the same Pan agent across mode changes and the first Save. Stopping a turn, changing provider settings or clearing the conversation starts a fresh session on the next message. If the connection drops, send again to start a new session. See [Pan MCP sessions](pan-mcp.md) for the connection and tool contract.

## Inspect a proposal

Pan derives the frozen preview patch from validated operations against the captured base board. The card lists changed parts, pin assignments, design rule check (DRC) totals before and after the edit, and the number of unrouted connections in the proposed board. Proposals that still have unresolved issues are marked **Incomplete** with their remaining blockers. Scroll the list to inspect more pins.

Switch between **Board** and **Schematic** while reviewing. The views share the same selection and proposal. Each remembers its own camera. Click a symbol, a pin or a net label to highlight its counterpart. In Schematic, drag to pan, use the wheel or zoom controls, and choose **Fit** to see the whole sheet. Search by reference or net name. Expand a prototyping grid with its **+** control.

Schematic shows the logical connections on one sheet. Pins on the same net connect across the sheet. When a pin moves between nets with the same name, the review shows the two net IDs. Hover over a shortened label to read it in full. Open pin markers show unassigned pins. Each pad number appears once per component, even if the footprint repeats it. Parts without a recognized symbol use numbered blocks. Use Board for manual edits and routing.

## Check the copper

A net assignment alone leaves the copper path unresolved. The pin status describes physical connectivity to other pins of that net.

| Status     | Meaning                                                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------- |
| Unrouted   | No pad of this pin reaches another logical pin.                                                      |
| Partial    | Some pads of this pin reach another logical pin.                                                     |
| Connected  | Every pad of this pin reaches another logical pin. The net may still have other disconnected groups. |
| Single pin | The net contains only one logical pin.                                                               |

For example, adding two four-pin JST-SH connectors to the Pico template with GND and 3V3 on pins 1 and 2 leaves pins 3 and 4 free on each. With placement alone, the board has four unrouted connections. Check the DRC count separately.

## Finish the review

**Accept** applies a proposal as one undoable edit. **Discard** returns to the previous design and selection. **Undo Pan edit** reverses the accepted change in both views. The conversation records the preview as proposed. Check the current board for the accepted state.

Pan saves conversation history separately for each saved project. If **Clear conversation** fails, messages stay visible. Restore access to storage and retry the same action.

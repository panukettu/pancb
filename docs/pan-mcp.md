# Pan MCP sessions

The desktop needs a local Pan daemon with app MCP support. Use a daemon with private app events on `/ws?events=none` (Pan `2df24b3` or later). This subscription omits public traffic. The authenticated WebSocket must advertise `hello.appMcp === true` before pancb creates the listener or sends a start request. A missing flag produces an upgrade error.

## One binding per conversation

The bridge keeps the opening WebSocket, provider session ID, temporary working directory and loopback listener together. A binding matches the conversation ID, profile, model, effort and daemon identity. The conversation ID survives the first Save. Saved history can seed a fresh start. Follow-ups include the current board name, revision, selection, review outcome and mode instructions.

For both saved and unsaved projects, each binding starts in a fresh, empty, owner-only temporary directory. Provider files such as `.remember` stay there across sends. Failure, disconnection or release removes the directory and its contents. The desktop replaces the current project directory with `[project]` in prompt text, board context and replayed history before sending them to Pan.

- Start one agent with `readOnly: true`, `worktree: "none"`, `permissions: "ask"`, the shared `systemPrompt` and an `appMcp` endpoint named `pancb`. Pan isolates the provider filesystem and disables its general bridge.
- Send follow-ups with `send({ ids: [sessionId], text })` on the same socket. Both calls can also carry a temporary viewport image. Pan can deliver events before replying to either call.
- A failed attachment, failed follow-up, provider exit or lost socket retires the binding. The bridge never retries a message whose delivery is uncertain.
- Stop and the two-minute idle timeout abort outstanding tools, interrupt a known active session and release it. Matching output and tool work extend the idle deadline. Heartbeats only establish connection health.

## Desktop integration

Begin a draft before calling `bridge.sendPrompt(document, request, callbacks)`. Supply `request.conversationId` for saved and unsaved boards and pass the current draft's tools in `request.tools`. When available, set `request.reviewOutcome` to `accepted`, `discarded` or `invalidated`. The bridge calls `onStart(sessionId)` and streams `onChunk(chunk)`. Its result contains `sessionId`, optional `answer` and optional `error`. Read the frozen review from the draft manager. Assistant text never creates a proposal.

Use `await bridge.cancelSession(sessionId)` for Stop. Call `bridge.reset()` after successful Clear, on a project switch or when provider settings change. Failed Clear preserves the session. Call `bridge.close()` at shutdown. Both cleanup methods revoke access immediately. Only reset allows another turn.

## Direct tools

The Bun listener serves stateless Streamable HTTP at an ephemeral IPv4 loopback address. Each binding has an independent random bearer secret. Keep the URL and credential confined to the start request and live transport. Never write them to history, settings, logs or instructions.

Pan probes the endpoint before each turn. The provider can discover tools independently. Each request requires authentication. POST supports initialization, notifications, ping, tool discovery and tool calls. DELETE ends a client exchange without affecting other clients. GET returns 405. A tool call outside an active turn fails.

The injected `PanTools` interface provides `list()` with each tool's name, description and input schema, and `call(name, args, signal?)` returning a promise of MCP text or image content with optional `isError`. Honor the abort signal and check the draft ID and version before publishing work. Return correctable validation failures as tool results so the agent can repair them. Both modes receive the same tools. Only the desktop can accept a review.

## Correcting a draft

The agent inspects the active draft, assigns verified pins and creates necessary nets with `connect_pins`. On a two-layer design it routes the non-plane nets with `route_all` before pouring ground on F.Cu and B.Cu. It refills both planes, checks whether ground groups need stitching, then refills and validates again after edits. Final counts come from inspection and checks. A physically clean board can still have unassigned required pins or unknown functions.

The agent receives indexed input errors and validation blockers. It should correct them before submitting. The bridge watches two kinds of repeated results within each turn.

- A rejected tool call repeats when the same tool returns the same error codes, batch indices and field paths. A successful call to that tool resets its failures.
- A blocked validation repeats when the blocker codes, affected IDs, occurrence counts and number of unassigned pins match. Report order and draft version changes do not count as progress. Changed results start a new comparison. Ordinary edits and inspection calls consume no validation retries.

The first unsuccessful retry starts a fixed two-minute deadline independent of the idle watchdog. The second adds `correction.stop: true` and `reason: "no_progress"` to the tool result alongside its original errors or blockers. The agent can report blockers and attempted fixes and submit a valid partial draft. The third unsuccessful retry or deadline expiry interrupts the turn and drops unfinished work. A clean validation or successful submission clears the correction counters. The bridge never submits or accepts automatically.

Run `bun test test/pan.e2e.test.ts test/pan-parts.test.ts test/pcb-tools.test.ts` to exercise private events, loopback HTTP calls through the controller, malformed batches, stalled validation, incomplete reviews and a [complete TP4057 charger review](pcb-tools.md#replaying-the-charger-through-tools). The daemon fixture simulates the provider. Real provider behavior needs separate integration testing.

# Pan MCP sessions

The desktop needs a local Pan daemon with app MCP support. An authenticated WebSocket must advertise `hello.appMcp === true` before pancb creates the listener or sends a start request. A missing flag produces an upgrade error.

## One binding per conversation

The bridge keeps the opening WebSocket, provider session ID and loopback listener together. A binding matches the conversation ID, profile, model, effort and daemon identity. The conversation ID survives the first Save. Saved history can seed a fresh start. Follow-ups include the current board name, revision, selection, review outcome and mode instructions.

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

Run `bun test test/pan.e2e.test.ts test/pan-parts.test.ts` for the loopback transport and placement fixtures. The transport fixture uses a fake daemon and injected tools. Real provider behavior needs separate integration testing.

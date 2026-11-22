# Stress tests

These are **not** part of the regular `node:test` suite. They open real TCP
sockets against a running server and try to break it. Run them by hand when
you want to verify the server's robustness, or in CI on a dedicated runner
pointed at a disposable server.

## Why these are separate

- They need a **live server** listening on a TCP port. The unit tests run
  in-process with a `FakeSocket`; these can't.
- They can be destructive (intentionally). A misconfigured run will saturate
  your local socket buffers and look like a DDoS to anyone on the same
  network.
- They are gated by the `MP_STRESS=1` env var so a stray `node tests/...`
  invocation can't accidentally trigger them.

## Prerequisites

1. Build the server: `npm run build` (or run it in dev mode with `npm run dev`).
2. Start it on the default port (`12345`) or whichever port you want to test
   against.
3. Make sure you are running a **local** server. Pointing these at a public
   instance is rude.

## Tests

### `slowConsumerFreeze.ts` — *the actual reproducer for the production crash*

Reproduces the failure mode from `New Text Document (4).txt` and
`New Text Document (5).txt`: a client that completes the protocol handshake
and then never reads. Without backpressure handling, the server stalls the
event loop trying to write to a full kernel buffer; with the fix in
`src/socket/socketSend.ts` it stays responsive and force-closes the dead
consumer once its outgoing queue exceeds 8 MiB.

```bash
MP_STRESS=1 npx tsx tests/stress/slowConsumerFreeze.ts
```

Knobs:
- `SLOW_CLIENTS=10` — number of unresponsive peers
- `STRESS_FOR_MS=30000` — how long to hold the stress
- `ENVELOPES_PER_SECOND=100` — outgoing traffic rate per active lobby
- `LOBBY_HOST_COUNT=1` — number of lobbies driving traffic

Pass = probe handshake stays under 1 s.

### `oversizedMessage.ts` — protocol v2 size-cap verification

Sends protocol v2 envelopes of increasing size and verifies the server
closes the connection in under 2 s for each. The current cap is
`MAX_INCOMING_MESSAGE_BYTES` from `src/socket/socketLimits.ts` (~4.5 MiB).

```bash
MP_STRESS=1 npx tsx tests/stress/oversizedMessage.ts
```

Knobs:
- `FAST=1` — skip the 16 MiB and 64 MiB cases (the 64 MiB case may OOM the
  *test client* before the server has a chance to react, on a 32-bit Node or
  a machine with a small heap)

Pass = every size closes within budget and the reason is not `TIMEOUT`.

## Adding new tests

A new stress test should:

1. Live in this directory.
2. Be a standalone script invoked with `npx tsx`. Don't use `node:test`.
3. Refuse to run unless `MP_STRESS=1` is set.
4. Default the target to `127.0.0.1:12345` and allow override via `HOST` /
   `PORT` env vars.
5. Exit `0` on pass, `1` on fail, `2` if the safety gate was not set.
6. Print a `PASS:` / `FAIL:` summary on the last line.

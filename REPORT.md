# Call4Me Engineering Report

## Guesses and Cuts (Read First)

- **Simulated telephony & accelerated clock:** Per project requirements, zero live PSTN calls, zero external carrier accounts, and zero live API keys are used. All dialing, DTMF menus, AI bot negotiations, hold music, auth walls, and hangups execute inside `server/harness/phoneTrees.ts` via `SimulatedCarrierAdapter` (`server/core/telephony.ts`). Simulated call durations (including the 2-hour = `7200s` hold vigil cap) advance a simulated clock (`simAdvanceSec`) across fast step timers (`420ms` in interactive UI, `12ms` in automated tests) so multi-hour hold vigils can be verified end-to-end in seconds.
- **WebRTC audio bridge simulation:** Browser-side WebRTC peer connection (`bridgeToWebRtc` in `server/core/telephony.ts`) negotiates a simulated ICE/DTLS/Opus descriptor and streams live redacted captions, Web Audio ring chime, mute toggle, live voice-utterance input, and private DTMF keypad entry without requiring a TURN/STUN media server or real microphone PSTN media relay.
- **Audio classification heuristic:** In the simulated harness, `HOLD_MUSIC`, `AGENT_VOICE`, `HUMAN_VOICE`, `DTMF_MENU`, `AUTH_WALL`, and `HANGUP` arrive as typed stream frames backed by regex auth-wall detection in `server/core/fighter.ts`. Swapping to a live carrier requires plugging a real VAD/STT/music-classifier into the `TelephonyAdapter` event stream.
- **Stripe TEST MODE & Bitcoin testnet pattern:** Both paywall shapes (`$5.00` pre-authorize/capture/void and `$8.99/mo` 180-minute fair-use pool) run in a self-contained Stripe test-mode engine (`pi_test_*` records in `server/core/paywall.ts`) with no live Stripe secret key required. Bitcoin checkout generates `tb1q...` testnet addresses and BIP21 URIs with a manual test confirmation button (no on-chain node or real funds).
- **Persistence & ephemeral transcripts:** Accounts (`username + scrypt PIN + scrypt recovery code`), Shortcut Book measurements, payment authorizations, and redacted end-of-call reports persist to `data/call4me-store.json` (or in-memory `storePath: null` during tests). Session Bearer tokens live in server memory and client React memory (`never` in `localStorage`). Live call transcripts live strictly in `ephemeralTranscripts` in server memory and are overwritten and deleted at call end.
- **25-company Shortcut Book seed:** Support phone numbers, departments, and menu paths for 25 major companies are seeded in `server/data/directorySeed.ts` and explicitly marked `UNVERIFIED` (`measuredCalls: 0`, `lastVerifiedAt: null`). Real-world IVR paths change frequently; verification flips only when a measured simulated call reaches a human.

---

## Automated Test Results

Command executed: `npm test` (`tsx --test tests/call4me.test.ts`)

```text
TAP version 13
ok 1 - 1. Shortcut Book seeds 25 major support lines all UNVERIFIED & Truth Table starts empty (63.13ms)
ok 2 - 2. Minimal account registration, PIN login, and recovery code PIN reset (no email/name) (436.04ms)
ok 3 - 3. Fighter vs dtmf-tree: navigates menus, discloses, connects WebRTC bridge, captures $5, verifies Shortcut Book (190.96ms)
ok 4 - 4. Fighter vs voice-ai-tree: AI agent resists then yields to escalation, mandatory disclosure delivered (179.89ms)
ok 5 - 5. Fighter vs auth-wall-tree: hard stop, bridges user early, voids $5 authorization when no human reached (135.31ms)
ok 6 - 6. Fighter vs infinite-hold-tree: enforces 2h (7200s) vigil cap, reports no human reached, voids $5 hold (177.75ms)
ok 7 - 7. Fighter vs hangup-tree: detects remote hangup, reports honestly, voids $5 hold (148.25ms)
ok 8 - 8. Redaction test: planted fake PIN & account number never reach transcript, logs, or storage (103.92ms)
ok 9 - 9. Transcript-deletion test: transcript exists during call and is permanently deleted at call end (179.72ms)
ok 10 - 10. Monthly metered pool, Bitcoin testnet checkout, and per-account concurrency limit (188.74ms)
ok 11 - 11. Forbidden terminology check: "phone service" and "telemarketing" appear nowhere in product files (3.60ms)
1..11
# tests 11
# pass 11
# fail 0
```

### Verification Summary by Requirement

- **Fighter vs all 5 scripted trees:**
  - `dtmf-tree`: Navigated multi-level DTMF menu -> held -> detected `Marcus Vance, Billing Specialist` -> delivered mandatory disclosure -> bridged WebRTC -> captured `$5.00` -> updated Wells Fargo to `VERIFIED`.
  - `voice-ai-tree`: Disclosed automated assistant status on first utterance -> handled 2 AI agent deflections -> applied escalation playbook -> held -> detected `Elena Rostova, Senior Support` -> delivered mandatory disclosure to the new human -> captured `$5.00`.
  - `auth-wall-tree`: Detected PIN/account request -> enforced hard stop (`auth_wall_bridge`) -> bridged user early -> ended call -> voided `$5.00` hold (`$0.00`).
  - `infinite-hold-tree`: Progressed through hold vigil until `7200s` (2h) cap -> terminated gracefully -> reported `"No human answered"` -> voided `$5.00` hold.
  - `hangup-tree`: Caught remote `HANGUP` frame -> terminated gracefully -> reported `"No human was reached"` -> voided `$5.00` hold.
- **Redaction test (`test 8`):** Planted `PIN 849201` and `account #9988776655` into `fighter.appendRedactedTranscriptLine(...)` and verified neither string appears in the HTTP transcript endpoint, timeline, or persisted end-of-call report.
- **Transcript deletion test (`test 9`):** Confirmed `GET /api/calls/:id/transcript` returns `200 OK` while the call is active, and returns `404` (`{ deleted: true }`) immediately after hangup with `fighter.getEphemeralTranscript(callId) === null`.
- **Paywall capture/void & pool tests (`tests 3, 5, 6, 7, 10`):** Verified `$5.00` pre-authorization captures only on confirmed human connect and voids on auth-wall exit, hangup, and vigil-cap stop; verified `$8.99/mo` 180-minute fair-use pool metering and Bitcoin testnet invoice lifecycle.

---

## Architecture Note: Swapping the Carrier by Config Only

The orchestration core (`server/core/fighter.ts`), redaction filter (`server/core/redaction.ts`), paywall (`server/core/paywall.ts`), directory/truth table (`server/core/store.ts`), and web frontend depend solely on the `TelephonyAdapter` interface defined in `server/core/telephony.ts`:

```ts
export interface TelephonyAdapter {
  readonly providerName: CarrierProvider;
  dial(params: DialParams): Promise<void>;
  sendDtmf(callId: string, digits: string): Promise<void>;
  speak(callId: string, text: string): Promise<void>;
  bridgeToWebRtc(callId: string, peerId: string): Promise<WebRtcBridgeDescriptor>;
  hangup(callId: string, initiatedBy: 'fighter' | 'user' | 'cap'): Promise<void>;
  onEvent(callId: string, handler: (event: TelephonyStreamEvent) => void): () => void;
}
```

### How to swap carriers without modifying core logic

1. **Implement `TelephonyAdapter` for the target carrier** (for example `TwilioCarrierAdapter` or `TelnyxCarrierAdapter`) translating carrier media webhooks/WebSockets into `TelephonyStreamEvent` frames (`DTMF_MENU`, `AGENT_VOICE`, `HOLD_MUSIC`, `AUTH_WALL`, `HUMAN_VOICE`, `HANGUP`) and mapping `bridgeToWebRtc` to the carrier's SIP/WebRTC client token flow.
2. **Register it inside `createTelephonyAdapter(config: CarrierConfig)`** in `server/core/telephony.ts`.
3. **Flip configuration only:** Set `CALL4ME_CARRIER=twilio` (or `telnyx` / `vonage`) and supply the carrier's server environment variables (`CALL4ME_CALLBACK_NUMBER`, carrier credentials).

Because `CallFighterOrchestrator` never imports any carrier SDK directly, mandatory disclosure, auth-wall hard stops, PIN redaction, ephemeral transcript deletion, vigil caps, and Stripe capture/void semantics remain unchanged across carriers.

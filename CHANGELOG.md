# Changelog

## Unreleased

### Changed

- The refund errors of the API (`refund_*`, `payment_intent_not_settled`,
  `payer_blacklisted`, `usdc_paused`) are in the catalog: the validation ones
  raise `ValidationError` instead of the generic `CoatiPaySDKError`.
- `@lacasoft/coatipay-protocol` ^0.3.0. Its `WebhookEvent` type is now a union
  that includes the refund events (`refund.*`).

## 0.2.2 — 2026-11-30

### Added

- `paymentIntents.summary({ from, to, interval?, timezone? })`: totals, outcomes,
  series by hour or day, and activity of a period.
- `paymentIntents.list` accepts `ending_before`, `offset`, `status`,
  `created_gte` and `created_lt`.
- `webhooks.listDeadLetters` accepts `starting_after` and `ending_before`.
- Types `ListCursors`, `ListPaymentIntentsParams`, `PaymentSummary`,
  `PaymentSummaryAmounts` and `PaymentSummaryParams`.

### Changed

- **The API no longer lists charges with a publishable key (`pk_…`)**, nor
  returns `client_secret` to one: `list` and `summary` need the secret key.
  This is the API's behavior with any SDK version.
- **An unknown cursor is now a 400 `invalid_request`**; the API used to return
  an empty list. Also with any SDK version.

## 0.2.1 — 2026-11-19

Security fixes. **Upgrade if you use `x402.middleware()` with Fastify, or pass
a payment id that you did not get from the API to `retrieve`, `cancel` or
`submitAuthorization`.**

### Security

- **`x402.middleware()` now stops the request in Fastify.** Up to 0.2.0 the
  hook returned a Web `Response`; Fastify ignores the value an async hook
  returns, so the protected route ran without payment (no `X-PAYMENT`, or one
  the API rejected). The hook now answers the 402 through `reply` and returns
  it. Called without a Fastify `reply` (e.g. as Express middleware) it throws
  instead of letting the request through; for Web `Request` handlers use
  `x402.handler()`, which was not affected. Tested inside a real Fastify, as
  the README registers it.
- **Payment ids are validated and encoded before going into a request
  path.** `paymentIntents.retrieve`, `cancel` and `submitAuthorization` put the
  id into `/payment_intents/<id>…` as given: an id such as `../webhooks` sent
  the request, with the merchant's secret key, to another API route. Now an id
  that is not `pi_` followed by letters, digits, `_` or `-` throws `TypeError`
  without making the request, and the id is URL-encoded. The rule is the
  shared vector `ids.json` of `@lacasoft/coatipay-protocol` 0.2.1, the same in
  the three SDKs.

### Added

- `isPaymentIntentId(id)` and `PAYMENT_INTENT_ID_PATTERN`, re-exported from
  the protocol.
- Types `X402HookRequest` and `X402HookReply`: what the hook uses of
  Fastify's request and reply (structural; the SDK does not depend on Fastify).

### Changed

- Depends on `@lacasoft/coatipay-protocol` ^0.2.1.
- Bundle size limit raised to 24 KB ESM / 27 KB CJS (see
  `07-bundle-size.test.ts`).

## 0.2.0 — 2026-10-25

For the SettlementHub of ADR-009. **Breaking**: an authorization signed with
0.1.x does not settle on the new hub, nor one signed with 0.2.0 on the old one.

### Changed

- **The nonce carries the merchant's wallet.** The on-chain id of a payment —
  and so the nonce the payer signs — is now
  `keccak256(abi.encode(merchant, keccak256(utf8(id))))`, the same as
  `SettlementHub.intentIdOf`: the payer's signature fixes who gets paid.
  `buildReceiveAuthorizationTypedData` / `signReceiveAuthorization` (and the
  `paymentIntents` methods that wrap them) take a new required **`merchant`**:
  the `merchant_wallet` of the PaymentIntent. A missing, malformed or zero
  wallet throws `TypeError`.
- Depends on `@lacasoft/coatipay-protocol` ^0.2.0 (shared vectors, format 2).

### Removed

- **`intentIdToBytes32`**: with the new hub it would produce a nonce that does
  not settle. Use **`intentIdOf(merchant, id)`**, or **`intentRef(id)`** for the
  old half (`keccak256(utf8(id))`).

## 0.1.6 — 2026-10-06

### Added

- **`webhooks.rotateSecret(id, { keepPreviousFor })`**: rotates an endpoint's
  signing secret (`POST /v1/webhooks/:id/rotate_secret`) and returns the new
  one, once. The previous secret keeps signing next to it for `keepPreviousFor`
  seconds — 24 h by default, up to 7 days — and `verify` accepts either, so the
  secret can be changed without dropping a delivery. `keepPreviousFor: 0`
  retires the previous secret at once, for one that leaked. Exports the
  `RotatedWebhookSecret` type.

### Docs

- README: rotating a webhook secret. The workaround of registering a second
  endpoint is no longer needed.

## 0.1.5 — 2026-09-29

### Changed

- **One rule for the API's response, shared by every CoatiPay SDK** (vectors in
  `@lacasoft/coatipay-protocol/vectors/errores.json`, `respuestas`):
  - A body that is not JSON — a proxy's HTML 502, an empty 503, even a 2xx —
    throws `NetworkError` with its `status`. It used to throw a `SyntaxError`.
  - An error response that is not a CoatiPay error (no `error.code`, such as
    Fastify's default error) throws `NetworkError` too. It used to throw a
    `TypeError` from reading `code` of `undefined`.
  - A CoatiPay error without `doc_url` gets the code's page; without `param`,
    `null`.
- **`NetworkError` is now a `CoatiPaySDKError`** (code `network_error`, from
  `@lacasoft/coatipay-protocol` 0.1.6), with `status`: the HTTP status, or
  `null` when there was no response. One `catch` covers every call. **If you
  check `instanceof CoatiPaySDKError` before `instanceof NetworkError`, network
  failures now take the first branch: check `NetworkError` first.**

### Docs

- README: error handling, `idempotency_key`, webhook failure reasons, the dead-
  letter queue, and how to change a webhook secret today (the API does not
  rotate secrets yet).

## 0.1.4 — 2026-09-28

### Changed

- **`webhooks.verify` follows the rules shared by every CoatiPay SDK**
  (vectors in `@lacasoft/coatipay-protocol/vectors/webhooks.json`):
  - valid if **any** `v1` matches, so a signing secret can be rotated without
    dropping deliveries (it used to check only the first one);
  - `t` must be all digits and appear once; spaces around parts are ignored;
  - the fourth argument also takes `{ tolerance, now }` — a number still sets
    the tolerance;
  - it throws `WebhookSignatureError` with a `reason`: `malformed_header`,
    `timestamp_out_of_tolerance` or `no_matching_signature`. It is still an
    `Error`, with the same messages.
- **`intentIdToBytes32` rejects a whitespace-only id**, as it already did an
  empty one: its hash is a nonce that looks valid and belongs to no intent.
- **`webhooks.register` takes `WebhookEventType[]`.** Passing an event that
  does not exist (such as `payment_intent.failed`) no longer type-checks.

### Added

- `webhooks.listDeadLetters({ limit })` and `webhooks.replayDeadLetter(id)`:
  deliveries that exhausted their retries, and sending one again.
- Exports `PaymentError` (x402 payment errors were already classified as such,
  but the class was not exported), `WebhookSignatureError`, and the
  `PaymentIntentStatus` and `WebhookEventType` types.
- Tests against the shared vectors: the authorization nonce, the full
  ERC-3009 authorization per network (domain, message, digest, signature and
  API body), the 21 webhook cases and every error class.

## 0.1.3 — 2026-09-28

### Changed

- **`@lacasoft/coatipay-protocol` 0.1.2: the error codes match what the API
  returns.** `CoatiPayErrorCode` is derived from the new `ERROR_CATALOG` (every
  code with the HTTP status it always comes with). It no longer lists
  `amount_too_small`, `amount_too_large`, `chain_not_supported`,
  `intent_expired` or `no_nodes_available` — the API never returned them — and
  now includes every code it does. `classifyError` maps more codes to their
  class: every validation reason to `ValidationError`, `invalid_session` and
  `invalid_token` to `AuthError`.

  Published `0.1.2` of this SDK already resolves protocol `0.1.2` on a fresh
  install (`^0.1.0`); this bumps the floor and the lockfile.

### Added

- `RateLimitError` (for `rate_limited`, HTTP 429) and `ERROR_CATALOG`,
  re-exported from the protocol package.

## Withdrawn versions — 2026-09-27

**0.1.0 and 0.1.1 cannot complete a payment**: they sign with a random nonce, and the API
and the SettlementHub reject any authorization whose nonce is not the intent id (see 0.1.2
below). Both are **deprecated on npm** with a message pointing here. Use **0.1.2 or later**.

The old `@lacasoft/openrelay-sdk` package (the name before the rebrand) has the same problem
and is deprecated too.

## 0.1.2 — 2026-09-01

### ⚠️ Breaking: `intentId` is now required when signing

The SettlementHub now requires the ERC-3009 authorization nonce to equal the
intent id. **Signatures produced by 0.1.1 and earlier are rejected on-chain**,
so upgrading is not optional if you are signing payments.

```diff
- const nonce = generateNonce()
- const typed = buildReceiveAuthorizationTypedData({ payer, amount, nonce, ... })
+ const typed = buildReceiveAuthorizationTypedData({ payer, amount, intentId, ... })
```

Pass the **textual** intent id (`pi_…`) exactly as the API returns it. The SDK
derives the on-chain nonce itself; you do not need to hash anything. `intentIdToBytes32` is
exported if you want to verify the derivation.

The random-nonce generator has been **removed**. There is no migration path that
keeps it: a random nonce is precisely the defect this release fixes.

### Why

A signed authorization was not bound to any particular intent. Because USDC
enforces `msg.sender == to`, the signed `to` is always the hub and can never
name a merchant — so the payment destination was decided by calldata that the
routing node controls. A malicious node could redirect a payment and keep
**997 of every 1000 USDC**.

Reported externally and fixed in ADR-004. Full write-up:
https://github.com/lacasoft/coatipay-protocol/blob/master/audits/adr/004-auth-binding-y-retirada-de-disputas.md

### Also

- Protocol fee is now **1.5%** (ADR-005), split 70/30 as before: 1.05% to the
  routing node, 0.45% to the treasury.

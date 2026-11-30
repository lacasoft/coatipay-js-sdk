import type { CreatePaymentIntentParams, PaymentIntent } from '@lacasoft/coatipay-protocol'
import { isPaymentIntentId, MAX_BATCH_SIZE } from '@lacasoft/coatipay-protocol'
import type { Address, Hex } from 'viem'
import {
  splitSignature as _splitSignature,
  type AuthorizationTypedData,
  type BuildAuthorizationParams,
  buildReceiveAuthorizationTypedData,
  type SignedAuthorization,
  signReceiveAuthorization,
} from '../lib/eip712'
import type { CoatiPayConfig } from '../lib/types'
import { consulta, request } from '../lib/types'

export interface SubmitAuthorizationResponse {
  /** Echoed intent id. */
  intent_id: string
  /** Server-side estimate of when the operator will submit it on-chain. */
  estimated_settlement_at: string | null
  /** Authorization persisted server-side, awaiting operator pickup. */
  status: 'queued'
}

export interface SubmitAuthorizationBatchResponse {
  /** Per-authorization queueing result. Order matches the input. */
  results: Array<{ intent_id: string; status: 'queued' | 'rejected'; reason?: string }>
  queued: number
  rejected: number
}

/** Cursors of a paginated list. Use one of them, not both. */
export interface ListCursors {
  /** How many per page, up to 100. */
  limit?: number | undefined
  /** Id of the last item you have: the next page (older). */
  starting_after?: string | undefined
  /** Id of the first item you have: the previous page (newer). */
  ending_before?: string | undefined
}

export interface ListPaymentIntentsParams extends ListCursors {
  /**
   * How many to skip, to jump to a page by its number (up to 100000). Not with
   * the cursors. New charges shift the rows: fix `created_lt`, or walk the list
   * with `starting_after`.
   */
  offset?: number | undefined
  status?: PaymentIntent['status'] | undefined
  /** Created at or after this instant (Unix seconds). */
  created_gte?: number | undefined
  /** Created before this instant (Unix seconds). */
  created_lt?: number | undefined
}

export interface PaymentSummaryParams {
  /** Start, included (Unix seconds). */
  from: number
  /** End, not included (Unix seconds). */
  to: number
  /** `hour` (up to 31 days) or `day` (up to 366; default). */
  interval?: 'hour' | 'day' | undefined
  /** IANA zone where days and hours are cut (default `UTC`). */
  timezone?: string | undefined
}

/** Amounts in USDC base units (6 decimals). */
export interface PaymentSummaryAmounts {
  gross: number
  fees: number
  /** What reached the merchant's wallet: `gross - fees`. */
  net: number
  settled_count: number
}

export interface PaymentSummary {
  from: number
  to: number
  interval: 'hour' | 'day'
  timezone: string
  /** Payments settled in the period. */
  totals: PaymentSummaryAmounts & {
    /** From creation to settlement; includes the time the payer took. */
    median_settlement_seconds: number | null
  }
  /** Charges created in the period, by their current status. */
  outcomes: Record<PaymentIntent['status'], number>
  /** In order and without gaps; adds up to `totals`. */
  series: Array<PaymentSummaryAmounts & { start: number }>
  /** Settled payments by weekday (1 = Monday … 7) and hour, in `timezone`. */
  activity: Array<{ weekday: number; hour: number; settled_count: number }>
}

export class PaymentIntents {
  constructor(private config: CoatiPayConfig) {}

  /**
   * Create a new payment intent.
   *
   * @example
   * const intent = await relay.paymentIntents.create({
   *   amount: 1000,      // $0.001000 USDC (6 decimals)
   *   currency: 'usdc',
   *   chain: 'base',
   *   metadata: { orderId: 'order_123' }
   * })
   */
  async create(params: CreatePaymentIntentParams): Promise<PaymentIntent> {
    const { idempotency_key, ...body } = params
    return request<PaymentIntent>(this.config, {
      method: 'POST',
      path: '/payment_intents',
      body,
      ...(idempotency_key ? { idempotencyKey: idempotency_key } : {}),
    })
  }

  /**
   * Retrieve a payment intent by ID.
   *
   * @throws TypeError if `id` is not a payment intent id (`pi_…`); no request is made.
   */
  async retrieve(id: string): Promise<PaymentIntent> {
    return request<PaymentIntent>(this.config, {
      method: 'GET',
      path: rutaDelCobro(id),
    })
  }

  /**
   * Cancel a payment intent (only valid while it is in 'created' state).
   *
   * @throws TypeError if `id` is not a payment intent id (`pi_…`); no request is made.
   */
  async cancel(id: string): Promise<PaymentIntent> {
    return request<PaymentIntent>(this.config, {
      method: 'POST',
      path: `${rutaDelCobro(id)}/cancel`,
    })
  }

  /**
   * List payment intents, newest first. `has_more`: there are more in the
   * direction you asked for. Secret key.
   *
   * @example
   * const page = await relay.paymentIntents.list({ limit: 50, status: 'settled' })
   */
  async list(params: ListPaymentIntentsParams = {}): Promise<{
    data: PaymentIntent[]
    has_more: boolean
  }> {
    return request(this.config, {
      method: 'GET',
      // `limit: 0` siempre fue «sin límite propio».
      path: `/payment_intents?${consulta({ ...params, limit: params?.limit || undefined })}`,
    })
  }

  /**
   * Totals of a period: amounts, what happened to the charges, a series by hour
   * or day, and activity by weekday and hour. USDC only. Secret key.
   */
  async summary(params: PaymentSummaryParams): Promise<PaymentSummary> {
    return request(this.config, {
      method: 'GET',
      path: `/payment_intents/summary?${consulta(params)}`,
    })
  }

  // ── Gasless settlement (ERC-3009 / ADR-003) ────────────────────────

  /**
   * Build the EIP-712 typed-data structure for `ReceiveWithAuthorization`
   * that USDC verifies on `payIntentWithAuthorization`. Hand the result to
   * a wallet (viem `walletClient.signTypedData`, `window.ethereum`, etc.)
   * to obtain a signature client-side.
   *
   * For server-side signing with a private key, prefer `signAuthorization`.
   *
   * @example (browser/wallet flow)
   * const intent = await relay.paymentIntents.retrieve('pi_...')
   * const typed = relay.paymentIntents.buildAuthorizationTypedData({
   *   payer: '0xPayer...',
   *   amount: BigInt(intent.amount),               // USDC base units (6 decimals)
   *   settlementHub: '0xHub...',
   *   chain: 'base-sepolia',
   *   intentId: intent.id,
   *   merchant: intent.merchant_wallet,            // goes into the nonce (ADR-009)
   * })
   * const signature = await walletClient.signTypedData(typed)
   * await relay.paymentIntents.submitAuthorization(intentId, {
   *   payer: typed.message.from,
   *   validAfter: typed.message.validAfter,
   *   validBefore: typed.message.validBefore,
   *   nonce: typed.message.nonce,
   *   signature, // raw sig — works for EOA (65-byte) AND ERC-1271 smart wallets
   * })
   */
  buildAuthorizationTypedData(params: BuildAuthorizationParams): AuthorizationTypedData {
    return buildReceiveAuthorizationTypedData(params)
  }

  /**
   * Server-side convenience: build + sign the `ReceiveWithAuthorization`
   * message in one call. Returns everything needed for `submitAuthorization`.
   *
   * @example
   * const auth = await relay.paymentIntents.signAuthorization(
   *   {
   *     payer,
   *     amount: BigInt(intent.amount),
   *     settlementHub,
   *     chain: 'base-sepolia',
   *     intentId: intent.id,
   *     merchant: intent.merchant_wallet,
   *   },
   *   privateKey,
   * )
   * await relay.paymentIntents.submitAuthorization(intentId, auth)
   */
  async signAuthorization(
    params: BuildAuthorizationParams,
    privateKey: Hex,
  ): Promise<SignedAuthorization> {
    return signReceiveAuthorization(params, privateKey)
  }

  /**
   * Submit a signed authorization for a registered intent. The API queues
   * it for the assigned operator to settle on-chain (via
   * `SettlementHub.payIntentWithAuthorization`).
   *
   * The endpoint is implemented in Phase B3; this client method targets
   * the documented path so SDK + API can be developed in parallel.
   */
  async submitAuthorization(
    intentId: string,
    auth: SignedAuthorization,
  ): Promise<SubmitAuthorizationResponse> {
    return request<SubmitAuthorizationResponse>(this.config, {
      method: 'POST',
      path: `${rutaDelCobro(intentId)}/authorize`,
      body: serializeAuthorization(auth),
    })
  }

  /**
   * Submit multiple signed authorizations in one HTTP request. The operator
   * may settle them via `SettlementHub.payIntentBatchWithAuthorization`
   * (skip-on-failure). Useful for x402 micropayment flows where many small
   * payments are aggregated.
   *
   * Hard cap: `MAX_BATCH_SIZE` (matches `SettlementHub.MAX_BATCH_SIZE`,
   * imported from `@lacasoft/coatipay-protocol` SSOT — never hardcode the literal).
   */
  async submitAuthorizationBatch(
    items: Array<{ intent_id: string; authorization: SignedAuthorization }>,
  ): Promise<SubmitAuthorizationBatchResponse> {
    if (items.length === 0) {
      return { results: [], queued: 0, rejected: 0 }
    }
    if (items.length > MAX_BATCH_SIZE) {
      throw new Error(
        `Batch too large: ${items.length} authorizations (max ${MAX_BATCH_SIZE}, see SettlementHub.MAX_BATCH_SIZE)`,
      )
    }
    return request<SubmitAuthorizationBatchResponse>(this.config, {
      method: 'POST',
      path: '/payment_intents/batch/authorize',
      body: {
        items: items.map((it) => ({
          intent_id: it.intent_id,
          authorization: serializeAuthorization(it.authorization),
        })),
      },
    })
  }

  /**
   * Helper to split a 65-byte signature (e.g. from `walletClient.signTypedData`)
   * into the {v, r, s} triple that `submitAuthorization` expects.
   */
  splitSignature(signature: Hex): { v: number; r: Hex; s: Hex } {
    return _splitSignature(signature)
  }
}

// ── Wire helpers ────────────────────────────────────────────────────────

/**
 * La ruta de un cobro. El id va dentro de la ruta, así que se comprueba su
 * forma (`pi_…`, vectores compartidos `ids.json`) antes de hacer la petición, y
 * se codifica: con `/`, `?` o `..` la petición, con la clave del comercio,
 * llegaría a otra ruta de la API.
 */
function rutaDelCobro(id: string): string {
  if (!isPaymentIntentId(id)) {
    throw new TypeError(`Invalid payment intent id (expected pi_…): ${JSON.stringify(String(id).slice(0, 64))}`)
  }
  return `/payment_intents/${encodeURIComponent(id)}`
}

/** Convert SignedAuthorization (with bigint fields) to JSON-safe shape. */
function serializeAuthorization(auth: SignedAuthorization): {
  payer: Address
  valid_after: string
  valid_before: string
  nonce: Hex
  signature: Hex
} {
  return {
    payer: auth.payer,
    valid_after: auth.validAfter.toString(),
    valid_before: auth.validBefore.toString(),
    nonce: auth.nonce,
    signature: auth.signature,
  }
}

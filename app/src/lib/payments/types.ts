// /app/src/lib/payments/types.ts
//
// The provider-neutral payment seam.
//
// Before this existed, "take a card payment" meant "call the Stripe SDK", and
// that call was duplicated across four checkout sites plus the webhook and the
// refund path. Adding a second processor would have meant touching all of them.
//
// The shape below is derived from what the Stripe integration ACTUALLY does in
// this codebase — not from a generic payments abstraction. Every method here
// has a real call site today. Nothing speculative (saved cards, subscriptions,
// multi-currency, split tender) is modelled, because nothing in Holt does it.
//
// Capabilities, not assumptions
// -----------------------------
// Processors differ in kind, not just in API. A provider therefore DECLARES
// what it supports and only implements those methods, and callers check
// `capabilities` before dispatching. That is what lets a third processor arrive
// later supporting readers but not hosted checkout, or the reverse, without
// reshaping this file. Card readers are driven from the server on both
// processors (send the payment to the reader, then ask for the result), so one
// shape serves them: see "Card-present" below.

/**
 * Registered processors. Adding one means: a new id here, a module implementing
 * `PaymentProvider`, an entry in `INTEGRATION_PROVIDERS` (credential fields),
 * and a case in the registry. Nothing else in the app should learn its name.
 */
export type PaymentProviderId = "stripe" | "square";

export interface ProviderCapabilities {
  /** Redirect/link checkout hosted by the processor (invoice + order pay links). */
  hostedCheckout: boolean;
  /** Card-present payments on a physical reader at a register. */
  terminal: boolean;
  /** Refunding a previously captured payment through the processor. */
  refunds: boolean;
}

/** Amounts crossing this seam are in MAJOR units (dollars), matching Payment.paymentAmount.
 *  Each provider converts to its own wire format (both Stripe and Square use minor
 *  units) so no caller has to remember which processor wants cents. */
export interface CheckoutRequest {
  amount: number;
  currency: string;
  /** Line-item label the customer sees, e.g. "Invoice INV-1042 — Riverbend Home". */
  description: string;
  customerEmail?: string;
  /** Echoed back on the webhook. Holt routes structurally off Payment rows, so
   *  this is a cross-check, never the source of truth. */
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
}

export interface CheckoutResult {
  /** Where to send the payer. */
  url: string;
  /** Stored on Payment.processorTxnId; the webhook and refunds key off it. */
  providerTxnId: string;
}

/**
 * Everything a provider might need to authenticate a webhook. Deliberately the
 * whole header map plus the request URL rather than a single signature string:
 * Stripe signs the body against one header, Square HMACs the notification URL
 * concatenated with the body. A narrower shape would have leaked Stripe's
 * mechanism into the interface.
 */
export interface WebhookVerifyRequest {
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
  secret: string;
  /** Absolute URL the processor delivered to — required by Square, ignored by Stripe. */
  requestUrl?: string;
}

/** Opaque, provider-specific parsed event. Only the owning provider interprets it. */
export interface VerifiedWebhookEvent {
  providerId: PaymentProviderId;
  type: string;
  raw: unknown;
}

/**
 * The provider-neutral "this payment succeeded" fact, extracted from whatever
 * event shape the processor sent. Null from `extractCompletion` means the event
 * was authentic but not a completion (a processor sends many event types).
 */
export interface PaymentCompletion {
  /** Matches Payment.processorTxnId written at checkout-creation time. */
  providerTxnId: string;
  metadata: Record<string, string>;
  cardLast4?: string;
  cardBrand?: string;
  /** Provider-shaped extras persisted to Payment.processorData. */
  processorData?: Record<string, unknown>;
}

/**
 * The provider-neutral "this hosted checkout was abandoned, not paid" fact —
 * extracted from a webhook event that reports expiration/cancellation rather
 * than completion. Null means the event isn't an expiration (same
 * null-means-"not this kind of event" convention as `extractCompletion`).
 *
 * Deliberately its own type rather than a flag on `PaymentCompletion`: an
 * expiration carries no card/processor detail to persist, only the id
 * needed to find the PENDING row and fail it (see completePayment's sibling,
 * expirePendingPayment, in paymentService.ts).
 */
export interface PaymentExpiration {
  /** Matches Payment.processorTxnId written at checkout-creation time. */
  providerTxnId: string;
}

/**
 * Post-redirect status poll. The payer lands back on the success page before
 * the webhook has necessarily arrived, so the UI asks the processor directly
 * whether the money actually moved. Distinct from the webhook path: this is a
 * read, carries no authority, and never posts to the ledger.
 *
 * Deliberately carries NO customer detail. The only caller is a public,
 * rate-limited polling endpoint, and processor session ids travel client-side —
 * so returning an email or order reference here would let any visitor read
 * another customer's data by guessing an id. Keeping PII off this type means a
 * future provider implementation cannot reintroduce that leak by accident.
 */
export interface SessionStatus {
  /** Processor-neutral outcome. "open" means still awaiting payer action. */
  status: "open" | "complete" | "expired";
  paid: boolean;
}

export interface RefundRequest {
  /** Whatever the ORIGINAL payment stored — a Stripe checkout session id, a
   *  Square payment id. Each provider hides its own indirection (Stripe must
   *  resolve session → payment intent first; Square refunds the id directly). */
  providerTxnId: string;
  amount: number;
  reason?: string;
  /**
   * The same key for every attempt at one refund (`holt-refund-<Payment.id>`
   * of the PENDING refund row), so a retry after a crash or a timeout can
   * never refund twice. Stripe honours a key for 24 hours, so a retry is only
   * offered within that window (lib/paymentService.ts REFUND_RETRY_WINDOW_MS).
   */
  idempotencyKey: string;
}

/**
 * The most one HTTP request of a refund may take, per try. A refund runs inside the
 * transaction that holds the payment's refund lock (lib/paymentService.ts REFUND_CALL_TX, five
 * minutes), and the lock must outlast every request: a lock freed mid-call lets the refund be
 * voided while the processor pays it out. Square's is a whole-request deadline (an abort
 * signal): two requests, one minute at most. Stripe's is the SDK's `timeout`, which drops a
 * connection that goes this long with nothing arriving: two requests, each tried twice, so
 * about two minutes when the processor stops answering, though a response still trickling in
 * isn't cut off.
 */
export const REFUND_REQUEST_TIMEOUT_MS = 30_000;

export interface RefundResult {
  /** The processor's refund id, stored on the refund Payment row. Null when the
   *  provider completed no remote call (e.g. nothing to refund upstream). */
  refundId: string | null;
}

export interface ConnectionTestResult {
  ok: boolean;
  message: string;
}

// ---------------------------------------------------------------------------
// Card-present: a payment sent to a reader at a register, and the reader's own
// setup (lib/payments/cardReaders.ts is the only caller).
// ---------------------------------------------------------------------------

export interface TerminalCheckoutRequest {
  amount: number;
  currency: string;
  /** Processor-side reader identifier, from the register's CardReader row. */
  deviceId: string;
  referenceId?: string;
  metadata?: Record<string, string>;
}

export type TerminalCheckoutStatus = "PENDING" | "COMPLETED" | "CANCELED" | "FAILED";

export interface TerminalCheckoutResult {
  providerTxnId: string;
  status: TerminalCheckoutStatus;
  /** FAILED only: why, in words a cashier can read to the customer. */
  message?: string;
  cardLast4?: string;
  cardBrand?: string;
  processorData?: Record<string, unknown>;
}

/** A place readers are registered to at the processor (a store's address). */
export interface ReaderLocation {
  id: string;
  name: string;
}

export interface ReaderLocationInput {
  name: string;
  line1: string;
  city: string;
  state: string;
  postalCode: string;
  /** Two-letter country code. Never defaulted: it is the store's own fact. */
  country: string;
}

export interface RegisterReaderRequest {
  /** The code the reader shows on its screen, typed in by the person setting it up. */
  registrationCode: string;
  label: string;
  locationId: string;
}

/** What a test card presented to a simulated reader should do. */
export type TestCardOutcome = "approve" | "decline";

/** A reader as the processor knows it. */
export interface ProcessorReader {
  id: string;
  label: string;
  deviceType: string | null;
  serialNumber: string | null;
  locationId: string | null;
  /** Null when the processor does not say. */
  online: boolean | null;
}

/**
 * One processor's implementation. Optional members are gated by `capabilities`
 * — call `assertCapability` (see ./index) rather than testing for the function,
 * so a misconfiguration fails with an operator-readable message instead of
 * "x is not a function".
 */
export interface PaymentProvider {
  readonly id: PaymentProviderId;
  readonly displayName: string;
  readonly capabilities: ProviderCapabilities;

  createCheckout?(req: CheckoutRequest): Promise<CheckoutResult>;
  /** Poll a hosted checkout's outcome by the id stored in Payment.processorTxnId. */
  retrieveSession?(providerTxnId: string): Promise<SessionStatus>;
  verifyWebhook?(req: WebhookVerifyRequest): Promise<VerifiedWebhookEvent>;
  extractCompletion?(event: VerifiedWebhookEvent): Promise<PaymentCompletion | null>;
  /**
   * Optional: only implemented by a provider whose webhook stream carries a
   * distinct "this checkout expired/was abandoned" event. Stripe fires
   * `checkout.session.expired`; Square's Payment Links API has no equivalent
   * (see squareProvider.ts) and simply omits this method — callers must
   * treat a missing implementation as "this provider never signals
   * expiration," not as an error, and fall back to the age-based sweeper
   * (stalePendingSweep.sweepStalePendingPayments) to close those rows out.
   */
  extractExpiration?(event: VerifiedWebhookEvent): Promise<PaymentExpiration | null>;
  refund?(req: RefundRequest): Promise<RefundResult>;

  /** Send a payment to a reader. Returns at once, PENDING: the customer has yet to present a card. */
  createTerminalCheckout?(req: TerminalCheckoutRequest): Promise<TerminalCheckoutResult>;
  /** Ask the processor where a reader payment stands. A read: it changes nothing there. */
  getTerminalCheckout?(providerTxnId: string, deviceId?: string): Promise<TerminalCheckoutResult>;
  /**
   * Stop a reader payment: clear the reader and cancel the payment at the
   * processor. Best effort by nature (a card being authorized cannot be
   * stopped), so it never throws for "too late": the caller asks
   * getTerminalCheckout afterwards and believes that.
   */
  cancelTerminalCheckout?(providerTxnId: string, deviceId?: string): Promise<void>;

  listReaderLocations?(): Promise<ReaderLocation[]>;
  createReaderLocation?(input: ReaderLocationInput): Promise<ReaderLocation>;
  registerReader?(req: RegisterReaderRequest): Promise<ProcessorReader>;
  /** Null when the processor no longer has the reader. */
  getReader?(readerId: string): Promise<ProcessorReader | null>;
  removeReader?(readerId: string): Promise<void>;
  /**
   * Test mode only: present a test card to a simulated reader. With no outcome
   * the processor's default card is presented, which is approved.
   */
  simulateCardPresented?(readerId: string, outcome?: TestCardOutcome): Promise<void>;

  testConnection(): Promise<ConnectionTestResult>;
  /**
   * Do the credentials this processor's client needs resolve (Settings first,
   * then env)? No network call -- it asks the same resolver that taking a
   * payment does, so "configured" here and "not configured" at the register
   * cannot disagree. testConnection is the network check.
   */
  isConfigured(): Promise<boolean>;
}

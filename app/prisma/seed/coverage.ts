// /app/prisma/seed/coverage.ts
//
// THE SEED COVERAGE MANIFEST — one row per model in schema.prisma, no exceptions.
//
// A demo seed rots silently. A module stops running, a model is added and never
// wired up, and nobody notices because an empty table looks exactly like a
// feature nobody clicked. This file is the declaration of what SHOULD be true;
// `npm run seed:coverage` measures a seeded database against it and fails on any
// disagreement, in either direction:
//
//   seeded  — the demo seed populates this. If it comes up empty, that is a
//             REGRESSION and the check fails.
//   skipped — deliberately never seeded, and the reason says why. Integration
//             payloads, runtime logs, auth tokens, secrets, PII.
//   todo    — a known gap, assigned to a tranche. If it comes up POPULATED, the
//             manifest is stale and the check fails: move it to `seeded`.
//
// The `tranche` is the unit of delegation. One tranche is one self-contained
// piece of work: "seed the geography-delivery tranche" is a complete brief on
// its own, and `npm run seed:coverage` tells you when it is done.
//
// GENERATED ONCE, MAINTAINED BY HAND. Adding a model to schema.prisma without
// adding it here fails __tests__/seedCoverage.test.ts — which is the point: a
// new table cannot slip in unclassified.
//
// See docs/domains/seed-data.md for how to take a tranche.

export type SeedStatus = "seeded" | "skipped" | "todo";

/** Which seeder populates a model. `setup.sh` runs all three; CI runs --no-cms. */
export type Seeder = "demo" | "cms" | "roles";

export interface SeedCoverageEntry {
  status: SeedStatus;
  /**
   * Which seeder owns this, when it is not the demo seed. A model owned by a
   * seeder that did not run is not a regression, and the check must be able to
   * tell those apart -- CI seeds with --no-cms, so without this the CMS tables
   * would report as three false regressions on every run.
   */
  seeder?: Seeder;
  /** Required for `skipped`: why this must never be seeded. */
  reason?: string;
  /** Required for `todo`: the delegable unit of work this belongs to. */
  tranche?: string;
}

export const SEED_COVERAGE: Record<string, SeedCoverageEntry> = {
  CacheGeneration: {
    status: "skipped",
    reason:
      "Runtime counters, not data: a write that changes a cached table bumps its row so every app process reloads (lib/cacheGeneration.ts). They appear as a side effect (the roles seed bumps one); there is nothing to seed, and a missing row reads as generation 0.",
  },
  RateLimitWindow: {
    status: "skipped",
    reason:
      "Runtime request counts per client and window (lib/rateLimit.ts), written by live requests and deleted when they expire. Seeding them would only lock someone out.",
  },
  BoxNote: {
    status: "skipped",
    reason: "Runtime floor notes, written when a handheld scans boxes; the demo has scanned none.",
  },
  SmsOptOut: {
    status: "skipped",
    reason: "Written when a real number replies STOP to a text. The demo texts nobody.",
  },
  SmsQueue: {
    status: "skipped",
    reason:
      "Runtime queue of texts. The demo has no provider and texts none of its invented customers.",
  },
  StockCount: {
    status: "skipped",
    reason: "Runtime floor counts, made on a handheld; the demo has counted nothing.",
  },
  StockCountLine: {
    status: "skipped",
    reason: "Lines of a StockCount, which the demo does not seed.",
  },
  VendorNumberPrefix: { status: "seeded" },
  AdapterOrderFlag: {
    status: "skipped",
    reason:
      "Per-order state written by a source adapter at import time, or by an operator overriding one of its heuristics. Seeding it would invent an override nobody made.",
  },
  Account: { status: "todo", tranche: "money-detail" },
  AccountGroup: { status: "seeded" },
  AppSettings: { status: "seeded" },
  AutoImportLog: {
    status: "skipped",
    reason: "Runtime log. Written by the importer as it runs.",
  },
  AvailabilityWindow: { status: "seeded", seeder: "demo" },
  BlogComment: { status: "todo", tranche: "crm-pipeline" },
  Booking: { status: "seeded", seeder: "demo" },
  // One closed buy, rebuilt from received stock orders through
  // lib/historicalPoImport.ts (demo/buyerDrafts.ts), so its performance page opens.
  BuyerDraftBuy: { status: "seeded" },
  BuyerDraftItem: { status: "seeded" },
  BuyerDraftPoRealPoLink: { status: "seeded" },
  BuyerDraftPurchaseOrder: { status: "seeded" },
  CalendarBlock: { status: "seeded", seeder: "demo" },
  CampaignTarget: { status: "todo", tranche: "crm-pipeline" },
  CardReader: {
    status: "skipped",
    reason:
      "a reader is a device registered on the store's own card processor account; a seeded row would name one that does not exist there, and the register would send card payments to nothing",
  },
  Category: { status: "seeded" },
  EdiDocument: {
    status: "skipped",
    reason:
      "a file exchanged with a real vendor's system, written when a buyer writes a purchase order as an EDI file or reads a vendor's back in (lib/edi/ediDocuments.ts); the demo's vendors are invented and trade no files",
  },
  Collection: { status: "todo", tranche: "catalog-depth" },
  CommissionPayout: { status: "seeded" },
  CommissionPayoutEdit: { status: "todo", tranche: "commission-completeness" },
  CommissionPlan: { status: "seeded" },
  CommissionPlanRule: { status: "todo", tranche: "commission-completeness" },
  CommissionPlanTier: { status: "seeded" },
  CommissionRuleTier: { status: "todo", tranche: "commission-completeness" },
  CommissionTier: { status: "todo", tranche: "commission-completeness" },
  ConfigChangeLog: {
    status: "skipped",
    reason: "Runtime audit log. Written when config changes; seeding it invents an audit trail.",
  },
  ConsignmentItem: { status: "seeded" },
  ClientProfile: { status: "seeded", seeder: "demo" },
  ConsignmentPaymentBatch: { status: "seeded" },
  ConsignmentReceipt: { status: "seeded" },
  ConsignmentSale: { status: "todo", tranche: "buying-consignment" },
  ConsignmentSaleLine: { status: "todo", tranche: "buying-consignment" },
  ConsignmentVendorReturn: { status: "todo", tranche: "buying-consignment" },
  Customer: { status: "seeded" },
  CustomerAddress: { status: "seeded" },
  ReferralSource: { status: "seeded", seeder: "demo" },
  ReorderPoint: { status: "seeded" },
  CustomerCreditTransaction: { status: "seeded" },
  CustomerExternalId: { status: "todo", tranche: "catalog-depth" },
  CustomerInteraction: { status: "seeded", seeder: "demo" },
  CustomerLedgerEntry: { status: "seeded" },
  CustomerMessage: {
    status: "skipped",
    reason:
      "Runtime log of automatic customer messages (GAP-13), written by the email-queue cron. The demo has them switched on, but only what happens after seeding sends, so a fresh seed has none.",
  },
  CustomerMessageSetting: { status: "seeded" },
  AutomationSetting: { status: "seeded" },
  EmailWording: { status: "seeded" },
  AuditEntry: { status: "seeded" },
  DailyReconciliationLog: { status: "todo", tranche: "money-detail" },
  DeliveryRun: { status: "seeded", seeder: "demo" },
  DeliveryStop: { status: "seeded", seeder: "demo" },
  DeliveryZone: { status: "seeded", seeder: "demo" },
  DeliveryZoneZip: { status: "seeded", seeder: "demo" },
  Department: { status: "seeded" },
  EmailQueue: {
    status: "skipped",
    reason: "Outbound queue drained by a worker. Seeding it would send mail on first boot.",
  },
  EmailQueueAttachment: {
    status: "skipped",
    reason: "Belongs to a queued EmailQueue row, which is skipped: nothing to attach it to.",
  },
  EmailTemplate: { status: "seeded", seeder: "demo" },
  ErrorEvent: {
    status: "skipped",
    reason:
      "Runtime log. Written by the app in the act of failing; seeding it fakes an incident history.",
  },
  FabricCatalog: { status: "todo", tranche: "catalog-depth" },
  GLAccount: { status: "seeded" },
  GiftCard: { status: "seeded" },
  GiftCardPreset: { status: "seeded", seeder: "demo" },
  GiftCardTransaction: { status: "seeded" },
  ImportDefinition: { status: "todo", tranche: "imports" },
  ImportFieldMapping: { status: "todo", tranche: "imports" },
  ImportValueMapping: { status: "todo", tranche: "imports" },
  Installer: { status: "seeded", seeder: "demo" },
  IntegrationCredential: {
    status: "skipped",
    reason:
      "Encrypted third-party secrets. Never seed; a shipped credential is a leaked credential.",
  },
  InventoryException: { status: "seeded", seeder: "demo" },
  InventoryFreeze: { status: "seeded", seeder: "demo" },
  InventoryFreezeItem: { status: "seeded", seeder: "demo" },
  InventoryPosition: { status: "seeded" },
  InventorySnapshot: { status: "seeded", seeder: "demo" },
  InventoryTransfer: { status: "seeded", seeder: "demo" },
  Invoice: { status: "seeded" },
  // The lines of the one authored draft invoice (demo/authoredInvoices.ts). The
  // seeded order invoices still carry none.
  InvoiceLineItem: { status: "seeded" },
  JournalEntry: { status: "seeded" },
  JournalEntryLine: { status: "seeded" },
  LabelTemplate: { status: "seeded", seeder: "demo" },
  Lead: { status: "seeded", seeder: "demo" },
  LegacyImportLog: {
    status: "skipped",
    reason: "POS import staging — a source system's history, not this product's data.",
  },
  LegacyOrder: {
    status: "skipped",
    reason: "POS import staging — a source system's history, not this product's data.",
  },
  LegacyOrderLine: {
    status: "skipped",
    reason: "POS import staging — a source system's history, not this product's data.",
  },
  MailchimpActivity: {
    status: "skipped",
    reason: "Mailchimp integration data. Arrives from a sync, not from using the product.",
  },
  MailchimpCampaign: {
    status: "skipped",
    reason: "Mailchimp integration data. Arrives from a sync, not from using the product.",
  },
  MailchimpCampaignStats: {
    status: "skipped",
    reason: "Mailchimp integration data. Arrives from a sync, not from using the product.",
  },
  MailchimpSyncLog: {
    status: "skipped",
    reason: "Mailchimp integration data. Arrives from a sync, not from using the product.",
  },
  MediaAsset: { status: "todo", tranche: "catalog-depth" },
  Menu: { status: "seeded", seeder: "cms" },
  MonthlySalesPercentage: { status: "todo", tranche: "commission-completeness" },
  // Seeded by the order tools (GAP-07): adding a flag or a disclaimer writes
  // the row staff's would. Price and line changes are still unseeded history.
  OrderChangeLog: { status: "seeded" },
  OrderDisclaimer: { status: "seeded" },
  OrderFlag: { status: "seeded" },
  // GAP-07: a handover through lib/fulfilment/handover.ts records one. The demo
  // writes its past deliveries' deliveredAt directly, so it has none, and its
  // delivered orders can't be undone until it hands them over properly.
  OrderHandover: { status: "todo", tranche: "fulfilment-history" },
  OrderLineItem: { status: "seeded" },
  Organization: { status: "seeded" },
  Page: { status: "seeded", seeder: "cms" },
  PasswordResetToken: {
    status: "skipped",
    reason: "Short-lived auth token. Created by asking for a reset.",
  },
  PayPeriodConfirmation: { status: "todo", tranche: "commission-completeness" },
  PayPeriodIssue: { status: "todo", tranche: "commission-completeness" },
  Payment: { status: "seeded" },
  PaymentApplication: { status: "todo", tranche: "money-detail" },
  PhysicalInventoryCount: { status: "seeded", seeder: "demo" },
  PickList: { status: "seeded", seeder: "demo" },
  PickListItem: { status: "seeded", seeder: "demo" },
  Post: { status: "seeded", seeder: "cms" },
  PriceDimensionTier: { status: "seeded", seeder: "demo" },
  PriceList: { status: "seeded", seeder: "demo" },
  Printer: { status: "seeded", seeder: "demo" },
  Product: { status: "seeded" },
  ProductAxisPrice: { status: "todo", tranche: "special-order-pricing" },
  ProductGradePrice: { status: "todo", tranche: "special-order-pricing" },
  ProductOptionOverride: { status: "todo", tranche: "special-order-pricing" },
  ProductPairing: { status: "todo", tranche: "catalog-depth" },
  ProductPriceChange: { status: "seeded", seeder: "demo" },
  Sale: { status: "seeded", seeder: "demo" },
  SaleItem: { status: "seeded", seeder: "demo" },
  ProductSource: { status: "seeded", seeder: "demo" },
  ProductSpeciesPrice: { status: "todo", tranche: "special-order-pricing" },
  ProductVariant: { status: "todo", tranche: "catalog-depth" },
  Proposal: { status: "seeded", seeder: "demo" },
  ProposalItemImage: { status: "todo", tranche: "crm-pipeline" },
  ProposalLineItem: { status: "seeded", seeder: "demo" },
  PurchaseOrder: { status: "seeded" },
  PurchaseOrderCharge: { status: "todo", tranche: "buying-consignment" },
  PurchaseOrderItem: { status: "seeded" },
  ReceivingLog: { status: "seeded" },
  ReceivingRecord: { status: "seeded" },
  Reconciliation: { status: "todo", tranche: "money-detail" },
  Register: { status: "seeded" },
  Return: { status: "seeded" },
  // Owned by the built-in role reconcile, not the demo seed: the migration that
  // creates these tables inserts the eight roles, src/instrumentation.ts
  // reconciles them at every server start, and `npm run seed:roles` does the
  // same by hand, because a database with the tables and no roles is one where
  // nobody can do anything. Marked so `--without roles` exempts them
  // instead of reporting a regression that is really just a seeder that was
  // never asked to run.
  Role: { status: "seeded", seeder: "roles" },
  RolePermission: { status: "seeded", seeder: "roles" },
  SEComponent: { status: "todo", tranche: "special-order-pricing" },
  SalesGoal: { status: "seeded", seeder: "demo" },
  SalesGoals: { status: "todo", tranche: "commission-completeness" },
  SalesOrder: { status: "seeded" },
  SalesOrderDisclaimer: { status: "seeded" },
  SalesOrderFlag: { status: "seeded" },
  Service: { status: "seeded", seeder: "demo" },
  ServiceAppointment: { status: "seeded", seeder: "demo" },
  ServiceCase: { status: "seeded" },
  ServiceCaseNote: { status: "seeded" },
  ServiceCasePriority: { status: "seeded" },
  ServiceCaseStatus: { status: "seeded" },
  ServiceCaseType: { status: "seeded" },
  ServiceChecklist: { status: "seeded" },
  ServiceChecklistStep: { status: "seeded" },
  ServiceEmail: { status: "seeded", seeder: "demo" },
  ServiceTask: { status: "seeded", seeder: "demo" },
  Session: {
    status: "skipped",
    reason: "NextAuth session state. Created by signing in.",
  },
  StaffMember: { status: "seeded" },
  StaffShift: { status: "seeded" },
  StockLocation: { status: "seeded" },
  StockAction: {
    status: "skipped",
    reason:
      "Runtime retry log. One row per handheld action as it is done; seeding it would mark actions done that never ran.",
  },
  // Written by every stock movement the demo seed posts through the ledger.
  StockMovement: { status: "seeded" },
  StoreLocation: { status: "seeded" },
  StyleAxisPrice: { status: "todo", tranche: "special-order-pricing" },
  StyleGradePrice: { status: "seeded", seeder: "demo" },
  StyleOptionOverride: { status: "seeded", seeder: "demo" },
  StyleSpeciesPrice: { status: "todo", tranche: "special-order-pricing" },
  SystemGLMapping: { status: "seeded" },
  TaxDistrict: { status: "seeded" },
  TaxDistrictZipCode: { status: "seeded", seeder: "demo" },
  TaxExemptReason: { status: "seeded" },
  TaxGroup: { status: "seeded" },
  TaxRule: { status: "seeded" },
  Tender: { status: "seeded", seeder: "demo" },
  Ticket: { status: "seeded" },
  TicketAttachment: { status: "todo", tranche: "content-comms" },
  TicketMessage: { status: "seeded" },
  Till: { status: "seeded" },
  TillCount: { status: "seeded" },
  TimeEntry: { status: "seeded" },
  TradeTier: { status: "seeded", seeder: "demo" },
  // Was skipped, on the grounds that the columns carried one vendor's brand.
  // They stopped doing so in #127 (axperStoreName -> sourceStoreName), and the
  // dashboard's first screen reads zero without this, so the demo seeds two
  // years of it. The traffic API falls back to these rows whenever the live
  // counter is unreachable -- see lib/traffic/recordedTraffic.ts.
  TrafficSnapshot: { status: "seeded", seeder: "demo" },
  TrafficSyncLog: {
    status: "skipped",
    reason:
      "Axper traffic-counter data — one vendor's feed, and the column names still carry its brand.",
  },
  Type: { status: "seeded" },
  UnidentifiedScan: { status: "seeded", seeder: "demo" },
  UpBoardEntry: { status: "seeded", seeder: "demo" },
  Upc: { status: "todo", tranche: "catalog-depth" },
  User: { status: "seeded" },
  Vehicle: { status: "seeded", seeder: "demo" },
  Vendor: { status: "seeded" },
  VendorAlias: { status: "seeded", seeder: "demo" },
  VendorContact: { status: "seeded", seeder: "demo" },
  VendorOption: { status: "seeded", seeder: "demo" },
  VendorOptionGroup: { status: "seeded", seeder: "demo" },
  VendorPriceDimension: { status: "seeded", seeder: "demo" },
  VendorProgram: { status: "todo", tranche: "special-order-pricing" },
  VendorStyle: { status: "seeded", seeder: "demo" },
  VerificationToken: {
    status: "skipped",
    reason: "Short-lived auth token. Created by the verification flow.",
  },
  WindfallEnrichment: {
    status: "skipped",
    reason:
      "Third-party wealth enrichment keyed to real named people. Never seed this; holt is a PUBLIC repo.",
  },
};

/** Every tranche named above, in the order a newcomer should take them. */
export const SEED_TRANCHES: readonly string[] = [
  "imports",
  "catalog-depth",
  "special-order-pricing",
  "crm-pipeline",
  "commission-completeness",
  "money-detail",
  "buying-consignment",
  "content-comms",
  "fulfilment-history",
];

export function modelsInTranche(tranche: string): string[] {
  return Object.entries(SEED_COVERAGE)
    .filter(([, e]) => e.tranche === tranche)
    .map(([m]) => m)
    .sort();
}

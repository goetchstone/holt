// /app/src/lib/auth/permissionCatalog.ts
//
// The permission vocabulary — the MECHANISM half of holt's authorization.
// Which roles hold which of these is DATA (Role + RolePermission rows, seeded
// from a config preset and editable per deployment); this file only declares
// what is grantable. Same split as INTEGRATION_PROVIDERS/IntegrationCredential
// and MODULES/AppSettings.features, and the same rule as docs/DECISIONS.md #13:
// policy is data, code is mechanism.
//
// Why this exists at all. Authorization used to be three disagreeing systems:
//   - `NavPermission` rows, which only hid menu items and were consulted by no
//     API guard anywhere — an operator who unchecked "Sales" for DESIGNER had
//     revoked nothing, which is worse than no permissions UI at all;
//   - hardcoded role arrays on each route, unanswerable in aggregate ("what
//     can a DESIGNER actually do?" required a grep);
//   - hand-rolled `getServerSession` role checks in the rest, several reading
//     the role off the session (stale after a role change, blind to isActive),
//     and at least one — issuing card refunds — checking no role at all.
//
// A permission is a CAPABILITY, not a job title. Routes ask "may you refund a
// payment", never "are you a MANAGER". That indirection is what lets a
// deployment say "our designers cannot discount" without forking, and what
// lets a deployment invent a "Floor Lead" role holding exactly the capabilities
// it needs.
//
// NAMING: `domain.action`, lowercase, dot-separated, both halves kebab-case.
// Keep it stable — a permission key is persisted in RolePermission rows and in
// committed config presets, so renaming one is a migration, not an edit.

/** Grouping for the admin UI; also the unit an operator reasons about. */
export interface PermissionDomain {
  key: string;
  label: string;
  /** Why this domain is separable — helps whoever builds a custom role. */
  description: string;
}

export interface PermissionDef {
  key: string;
  domain: string;
  label: string;
  /** What holding this actually lets someone do, in an operator's terms. */
  description: string;
  /**
   * Marks a capability that moves money, changes what money means, grants
   * power to others, or reveals the store's money, customers' wealth or
   * customer lists in bulk. The admin UI warns before granting these. This is
   * a presentation and review aid — enforcement is identical for every
   * permission.
   *
   * Outside the Owner, Administrator, General Manager and Manager, a built-in
   * role holds one only where it is that job's own work (Buyer, Department Head
   * and Data Entry change pricing; People Operations manages staff and runs
   * commission) or to keep what the role could do before the key existed:
   * Register and Warehouse hold Refund returns, and Marketing holds See wealth
   * data and See customer lists.
   */
  sensitive?: boolean;
}

export const PERMISSION_DOMAINS: PermissionDomain[] = [
  { key: "sales", label: "Sales", description: "Quotes, orders, proposals, the up-board." },
  { key: "pos", label: "Point of Sale", description: "Register, tenders, tills, drawer." },
  { key: "payment", label: "Payments", description: "Taking, refunding and voiding money." },
  { key: "customer", label: "Customers", description: "Customer records, credit, interactions." },
  { key: "catalog", label: "Catalog", description: "Products, categories, vendors, pricing." },
  {
    key: "inventory",
    label: "Inventory",
    description: "On-hand, counts, adjustments, transfers, stores and stock locations.",
  },
  { key: "purchasing", label: "Purchasing", description: "Purchase orders and receiving." },
  { key: "warehouse", label: "Warehouse", description: "Pick lists, dispatch, deliveries." },
  { key: "service", label: "Service", description: "Tickets, service cases, installer dispatch." },
  { key: "accounting", label: "Accounting", description: "Journals, AR, reconciliation, close." },
  { key: "reporting", label: "Reporting", description: "Reports and data export." },
  { key: "marketing", label: "Marketing", description: "Leads, campaigns, list sync." },
  { key: "staff", label: "Staff", description: "People, roles, time, commission." },
  { key: "admin", label: "Administration", description: "Settings, integrations, configuration." },
];

/**
 * Every grantable capability. Additive changes are safe; a REMOVAL orphans
 * RolePermission rows and must be paired with a migration.
 *
 * The read/write split is deliberate and shallow: most domains need only
 * "can look" versus "can change". Extra verbs appear ONLY where the action is
 * genuinely separable in a real shop — refunding is not merely writing a
 * payment, and discounting is not merely writing an order. Resist adding a
 * verb until someone can name the person who should hold one but not the other.
 *
 * Keys commented "Role-list sweep" stand in for hardcoded lists of staff enum
 * roles (requireAuthWithRole, roleProcedure, requirePage role lists,
 * `role === "X"` checks), which a store could not change. Each starts on for
 * exactly the built-in roles its lists let through (a list naming ADMIN also let
 * the Owner through), so moving to the key changed nobody's access; the owner
 * ticks or unticks it in Roles. Migration 20261121120000 grants each to the
 * built-in roles a deployment has edited, which the deploy seeder never touches.
 */
export const PERMISSIONS: PermissionDef[] = [
  // --- Sales -------------------------------------------------------------
  {
    key: "sales.read",
    domain: "sales",
    label: "View orders",
    description:
      "See quotes and orders, and the till screens. B2B proposals are Work B2B proposals.",
  },
  {
    key: "sales.write",
    domain: "sales",
    label: "Write orders",
    description: "Create and edit quotes and orders. B2B proposals are Work B2B proposals.",
  },
  {
    key: "sales.discount",
    domain: "sales",
    label: "Apply discounts",
    description: "Reduce a line or order price below list.",
    sensitive: true,
  },
  {
    key: "sales.cancel",
    domain: "sales",
    label: "Cancel orders",
    description:
      "Cancel an order or line after it is written, and delete a quote with no money on it.",
    sensitive: true,
  },
  {
    key: "sales.cancel-acknowledged",
    domain: "sales",
    label: "Cancel with an acknowledged PO",
    description:
      "Cancel a sale or line a vendor has acknowledged: say the vendor agreed, or keep the piece as stock.",
    sensitive: true,
  },
  {
    key: "sales.reassign",
    domain: "sales",
    label: "Reassign salesperson",
    description: "Change who is credited for a sale — moves commission.",
    sensitive: true,
  },
  {
    key: "sales.undo-handover",
    domain: "sales",
    label: "Undo a handover",
    description:
      "Reopen an order recorded as delivered, collected or taken by mistake — its stock comes back on the books.",
    sensitive: true,
  },

  {
    key: "sales.lead",
    domain: "sales",
    label: "Work leads",
    description: "Create and work leads and the sales pipeline, before there is an order.",
  },
  {
    key: "sales.clients.manage",
    domain: "sales",
    label: "Manage client books",
    description:
      "Open any salesperson's client book, and assign clients nobody owns to someone. See every salesperson's Pipeline (the all-staff view, one salesperson's board, and search across every open quote), and archive or restore anyone's quotes, one at a time or in bulk. It never changes who a sale is credited to.",
  },
  {
    key: "sales.return",
    domain: "sales",
    label: "Take returns",
    description:
      "Start a return and bring the goods back in. Giving the money back is Refund payment.",
  },
  // Role-list sweep: the MANAGER/ADMIN role lists on the two B2B proposal pages
  // (/app/sales/proposals and its detail) and the eight /api/proposals routes,
  // while View orders and Write orders claimed proposals in their descriptions.
  // On for Manager. General Manager and custom roles (enum DESIGNER) never
  // passed those lists.
  {
    key: "sales.proposal",
    domain: "sales",
    label: "Work B2B proposals",
    description:
      "Build, price, send and delete business-development (B2B) proposals, with each line's images and the proposal PDF, and turn an accepted one into an order. A proposal sets its own cost and retail on every line, and the order it becomes is written at those prices, outside discount approval.",
    sensitive: true,
  },

  // --- Point of sale -----------------------------------------------------
  {
    key: "pos.operate",
    domain: "pos",
    label: "Operate register",
    description: "Ring sales and take tenders at a register.",
  },
  {
    key: "pos.till.manage",
    domain: "pos",
    label: "Open and close tills",
    description: "Open, close and count a till.",
  },
  {
    key: "pos.till.adjust",
    domain: "pos",
    label: "Adjust till counts",
    description:
      "Correct a counted till after close, which changes recorded cash, and reconcile a closed till, approving its variance.",
    sensitive: true,
  },

  // --- Payments ----------------------------------------------------------
  {
    key: "payment.take",
    domain: "payment",
    label: "Take payment",
    description: "Record a payment against an order.",
  },
  {
    key: "payment.refund",
    domain: "payment",
    label: "Refund payment",
    description: "Return money to a customer.",
    sensitive: true,
  },
  // Role-list sweep: the SUPER_ADMIN/MANAGER/ADMIN/REGISTER/WAREHOUSE role list
  // on /api/returns/[id]/refund. That route takes this key or Refund payment, so
  // Register and Warehouse keep paying out returns without being able to refund
  // any other payment (General Manager reaches it through Refund payment). On for
  // Manager, Register and Warehouse: sensitive, and held by two floor roles only
  // because they did this before the key existed.
  {
    key: "payment.return-refund",
    domain: "payment",
    label: "Refund returns",
    description:
      "Pay out a return: back to a payment on the original order or to the customer's store credit, with its restocking fee. Refund payment allows this too; this key is for staff who refund returns and no other payment.",
    sensitive: true,
  },
  {
    key: "payment.void",
    domain: "payment",
    label: "Void payment",
    description: "Void a recorded or stuck pending payment.",
    sensitive: true,
  },
  {
    key: "payment.giftcard.issue",
    domain: "payment",
    label: "Issue gift cards",
    description: "Create or load a gift card — creates a liability.",
    sensitive: true,
  },

  // --- Customers ---------------------------------------------------------
  {
    key: "customer.read",
    domain: "customer",
    label: "View customers",
    description: "See customer records and history.",
  },
  {
    key: "customer.write",
    domain: "customer",
    label: "Edit customers",
    description:
      "Create and edit customer records and interactions. Addresses are Edit customer addresses; a trade account and tax exemption are Set trade accounts and tax exemptions.",
  },
  // Role-list sweep: the DESIGNER/MANAGER/ADMIN/WAREHOUSE/MARKETING role list on
  // /api/customers/[id]/addresses. On for those roles. Custom roles passed it
  // too, because their staff carry the enum DESIGNER, so migration
  // 20261121120000 grants it to every custom role as well. Not sensitive: it
  // moves no money and reveals no wealth or bulk customer data.
  {
    key: "customer.address",
    domain: "customer",
    label: "Edit customer addresses",
    description:
      "Add, change and remove a customer's addresses: where their orders are delivered and where vendors drop ship. The rest of the customer record is Edit customers.",
  },
  // Role-list sweep: the MANAGER/ADMIN role list on /api/customers/[id]/trade.
  // DECISIONS 61 kept it on that list because no key covered a standing
  // discount together with a tax exemption; this is that key. On for Manager.
  {
    key: "customer.trade",
    domain: "customer",
    label: "Set trade accounts and tax exemptions",
    description:
      "Make a customer a trade account, give them a trade tier (a standing discount on every eligible line of their later sales, with no manager's PIN) and set or clear their tax exemption. Each change is recorded.",
    sensitive: true,
  },
  {
    key: "customer.credit.adjust",
    domain: "customer",
    label: "Adjust store credit",
    description: "Grant or remove store credit.",
    sensitive: true,
  },
  // Role-list sweep: every ADMIN/MARKETING wealth check (the Owner passed each):
  // the Wealth Insights page and procedure, WEALTH_ROLES in routers/reports.ts
  // and /api/customers/[id], and the checks by role name in the Pipeline and
  // Leads routes and on the customer and Pipeline screens. On for Marketing, and
  // never Manager by default (docs/domains/staff-auth.md, Wealth Data
  // Visibility). Checked like View cost: lib/auth/wealthVisibility.ts.
  {
    key: "customer.wealth",
    domain: "customer",
    label: "See wealth data",
    description:
      "See customers' wealth data from the wealth-data import (wealth tier, net worth, lifestyle and life-event signals): the Wealth Insights report, the wealth column and wealth-based lists in Opportunities, and the wealth badge and profile on the customer page, the Pipeline and the Leads board. Without it those screens leave wealth out.",
    sensitive: true,
  },

  // --- Catalog -----------------------------------------------------------
  {
    key: "catalog.read",
    domain: "catalog",
    label: "View catalog",
    description: "See products, categories, vendors.",
  },
  {
    key: "catalog.write",
    domain: "catalog",
    label: "Edit catalog",
    description: "Create and edit products, categories, types, departments, vendors.",
  },
  {
    key: "catalog.pricing",
    domain: "catalog",
    label: "Change pricing",
    description: "Edit cost and price, run price imports.",
    sensitive: true,
  },
  // SEC-14 (owner decision Q3, PLAN.md). Seeing cost is one switch, not a
  // ride-along on whatever key opens the screen; it is applied screen by
  // screen, and the description names exactly which screens it covers. It
  // starts on for every built-in role that already saw cost on some screen
  // (all but DISPATCH, CUSTOMER_SERVICE and INSTALLER; BUILT_IN_ROLES below),
  // so the switch took cost from nobody until the owner unticks it. Migration
  // 20261001120000 grants it to edited and custom roles on the same rule. Not
  // sensitive: it neither moves money nor grants power, and it is held well
  // below the privileged tier.
  {
    key: "catalog.cost",
    domain: "catalog",
    label: "View cost",
    description:
      "See what the store pays. Today this covers inventory valued at cost (the Inventory hub's on-hand totals and Summary Details, and the Inventory Health report), purchase-order cost (the purchase order list and detail, receiving records, the inbound dashboard and Open PO Gaps), cost and margin in Open Orders, Sales by Salesperson (with its export), the Designer Dashboard, Gross Margin, Top & Bottom Sellers (ranked by revenue or units only without it), Sales Explorer, PO Sell-Through and the Buyers Report (with its export), and consignment: each rug's cost (the consignment list and item page, the count and return scanners, receiving gaps and returns history, which keep their tag prices, fixed multiples of cost) and what is owed and paid to consignors (payment batches, PO Management, unpaid sales, credits owed and the Consignment Summary report, where a batch can still be created and credits applied): without it those screens show quantities, sales, retail values and tag prices only. It also covers the query builder's cost columns and totals, which are left out without it. Cost elsewhere still follows each screen's own key until it moves under this switch: products, proposals, purchase-order imports, the vendor order tools and the buyer workbench. By design, \"Destructive data operations\" (backups, full data exports and the import tools, such as the consignment rebuild's outstanding total) include cost as complete copies of the data, journal entries keep cost of goods sold under View accounting, and an uploaded file still shows its own costs in the import preview.",
  },

  // --- Inventory ---------------------------------------------------------
  {
    key: "inventory.read",
    domain: "inventory",
    label: "View inventory",
    description: "See on-hand and inventory reports.",
  },
  {
    key: "inventory.count",
    domain: "inventory",
    label: "Run counts",
    description: "Generate snapshots, scan and reconcile physical counts.",
  },
  {
    key: "inventory.adjust",
    domain: "inventory",
    label: "Adjust inventory",
    description: "Change on-hand outside a count or a sale.",
    sensitive: true,
  },
  {
    key: "inventory.transfer",
    domain: "inventory",
    label: "Transfer stock",
    description: "Move stock between locations.",
  },
  // SEC-15. Store and stock-location setup is its own switch, replacing
  // "Transfer stock" plus hardcoded MANAGER/ADMIN checks in the routes (store
  // writes, stock-location create) and "Adjust inventory" (stock-location
  // edit/delete). One switch cannot split those two audiences, so it starts on
  // for their union and nobody loses a setup action: ADMIN (derived),
  // SUPER_ADMIN (wildcard), MANAGER, and GENERAL_MANAGER, who could already
  // edit stock locations. Not WAREHOUSE: its staff could view locations but
  // not create or change them. Migration 20260930120000 applies the same union
  // to edited and custom roles.
  {
    key: "inventory.locations.manage",
    domain: "inventory",
    label: "Set up stores and stock locations",
    description:
      "Add, edit and remove stores, warehouses and the stock locations inside them: where deliveries are received, and which locations hold stock already promised to customers (stock there is not offered for sale). Moving stock between locations is Transfer stock.",
  },

  // --- Purchasing --------------------------------------------------------
  {
    key: "purchasing.read",
    domain: "purchasing",
    label: "View purchasing",
    description: "See purchase orders and buyer drafts.",
  },
  {
    key: "purchasing.write",
    domain: "purchasing",
    label: "Write purchase orders",
    description: "Create and edit purchase orders.",
  },
  {
    key: "purchasing.receive",
    domain: "purchasing",
    label: "Receive stock",
    description: "Receive against a purchase order — creates inventory.",
  },

  // --- Warehouse ---------------------------------------------------------
  {
    key: "warehouse.read",
    domain: "warehouse",
    label: "View warehouse",
    description: "See pick lists and dispatch schedules.",
  },
  {
    key: "warehouse.operate",
    domain: "warehouse",
    label: "Operate warehouse",
    description: "Pick, stage, dispatch and mark delivered.",
  },

  // --- Service -----------------------------------------------------------
  {
    key: "service.read",
    domain: "service",
    label: "View service",
    description: "See tickets and service cases.",
  },
  {
    key: "service.write",
    domain: "service",
    label: "Work service",
    description: "Create and update tickets, cases and appointments.",
  },
  // Role-list sweep: the MANAGER/ADMIN role lists on the delivery-zone,
  // installer, case-setting (types, statuses, priorities) and email-template
  // routes. Their screens stay on Change settings or Manage configuration, so a
  // Manager makes these changes by API only, as before. On for Manager.
  // Sensitive: a delivery zone's fee is charged on orders.
  {
    key: "service.setup",
    domain: "service",
    label: "Set up service",
    description:
      "Add and change how service is set up: installers, delivery zones with their fees and ZIP codes, service case types, statuses and priorities, and email templates. A zone's fee is what an order is charged for delivery there. The setup screens themselves open on Change settings (installers, delivery zones) or Manage configuration (case settings, email templates).",
    sensitive: true,
  },

  // --- Accounting --------------------------------------------------------
  {
    key: "accounting.read",
    domain: "accounting",
    label: "View accounting",
    description:
      "See journals, AR and reconciliation. Invoices you bill directly are Bill customers directly.",
  },
  {
    key: "accounting.post",
    domain: "accounting",
    label: "Post journals",
    description: "Post a journal entry, mark it exported, and delete a draft one.",
    sensitive: true,
  },
  {
    key: "accounting.close",
    domain: "accounting",
    label: "Close periods",
    description: "Lock a period against further change.",
    sensitive: true,
  },
  // Role-list sweep: BILLING_ROLES on the billing router (routers/billing.ts),
  // PORTAL_ROLES on clientPortal.generateLink, and the MANAGER/ADMIN role lists
  // on the four Invoices pages: the Owner, Administrator and Manager. The
  // invoice PDF route moved here from View accounting, which also let General
  // Manager download a PDF from screens it could not open. On for Manager.
  {
    key: "accounting.invoice",
    domain: "accounting",
    label: "Bill customers directly",
    description:
      "Open the Invoices screens: draft, edit, delete, issue, void and email invoices that bill a customer directly, download them as PDFs, send a card pay link or a client-hub link, and record payments against them. Issuing puts the invoice on the books.",
    sensitive: true,
  },
  // Role-list sweep: the MANAGER/ADMIN role lists on the five chart-of-accounts
  // routes (account groups, GL accounts, system GL mappings). The Chart of
  // Accounts screen stays on Manage configuration, so a Manager makes these
  // changes by API only, as before. On for Manager.
  {
    key: "accounting.chart.manage",
    domain: "accounting",
    label: "Set up the chart of accounts",
    description:
      "Add, edit and remove GL accounts and account groups, and choose which GL account each payment type and system line (sales tax, over/short, fees, receivables) posts to: every journal generated afterwards books by these choices. Seeing the chart is View accounting; the Chart of Accounts screen itself opens on Manage configuration.",
    sensitive: true,
  },

  // --- Reporting ---------------------------------------------------------
  {
    key: "reporting.read",
    domain: "reporting",
    label: "View reports",
    description: "Run reports on screen, including sales and margin figures.",
  },
  // Every built-in role holds it (SEC-13): the traffic figures went to every
  // signed-in staff member before the key existed, and the owner chose a
  // switch that starts on (owner decision Q1, PLAN.md). Migration
  // 20260924120000 grants it to edited and custom roles too, which the deploy
  // seeder never touches.
  {
    key: "reporting.traffic",
    domain: "reporting",
    label: "View store traffic",
    description:
      "See door-counter visitor counts per store on the home page: entries today, the same day last year, and how many people are in now.",
  },
  {
    key: "reporting.export",
    domain: "reporting",
    label: "Export data",
    description: "Download report data and customer lists.",
    sensitive: true,
  },
  {
    key: "reporting.adhoc",
    domain: "reporting",
    label: "Build your own reports",
    description:
      "Use the query builder to list and total sales, purchasing, products, customers, consignment, service cases and transfers. It shows customer names and contact details. Cost also needs View cost, and downloading also needs Export data.",
    sensitive: true,
  },
  // Starts on for exactly who saw everyone before: the built-in Manager (and
  // Administrator and Owner, which hold every key). The old gate was a hardcoded
  // list of staff enum roles (MANAGER, ADMIN, SUPER_ADMIN) in the reports
  // router; migration 20261118120000 grants it to an edited Manager or
  // Administrator, which the deploy seeder never touches.
  //
  // Sales by Salesperson and its export joined it in the role-list sweep.
  // Their old list (PRIVILEGED_ROLES in lib/salesBySalesperson.ts)
  // also let MARKETING choose anyone; that report alone takes this key or See
  // customer lists, so Marketing keeps it there without gaining the other three.
  {
    key: "reporting.all-salespeople",
    domain: "reporting",
    label: "See every salesperson's numbers",
    description:
      "On Monthly Performance, Salesperson Detail, Designer Dashboard and Sales by Salesperson (with its export), choose any salesperson. Without it (or, on Sales by Salesperson, See customer lists) a person sees only their own numbers.",
  },
  // Role-list sweep: MANAGER_ADMIN and PIPELINE_ROLES in routers/reports.ts and
  // the MANAGER/ADMIN role lists on the 17 report pages it names. On for Manager.
  // General Manager was refused every one, and custom roles never passed.
  // Sensitive: store-wide margin and inventory value, and the Dormant Customers
  // and Cross-Sell customer lists.
  {
    key: "reporting.management",
    domain: "reporting",
    label: "View management reports",
    description:
      "Open the store-wide management reports: Comparative Sales, Sales Explorer, Gross Margin, Top & Bottom Sellers, Returns Analysis, Inventory Health, Aged Stock, Inventory Value, PO Sell-Thru, the Buyers Report, Service KPIs, Store Traffic, Pipeline Opportunity, Dormant Customers, Cross-Sell, Unclassified Returns and Unmapped Payments. Cost and margin on them also need View cost.",
    sensitive: true,
  },
  // Role-list sweep: the ADMIN-only role lists on these four reports and on the
  // balanceAging and staleQuotes procedures (Balance Due Aging and Stale Quote
  // Cleanup were deliberately narrowed to ADMIN). No operating role holds it:
  // only the Administrator (derived) and the Owner (wildcard).
  {
    key: "reporting.financial",
    domain: "reporting",
    label: "View financial reports",
    description:
      "Open Balance Due Aging (unpaid balances on open orders, by age), Stale Quote Cleanup (old quotes and their value), Consignment Summary (what is owed and paid to consignors) and Open PO Gaps (purchase orders missing a delivery date or acknowledgement). Cost on Consignment Summary and Open PO Gaps also needs View cost.",
    sensitive: true,
  },

  // --- Marketing ---------------------------------------------------------
  {
    key: "marketing.read",
    domain: "marketing",
    label: "View marketing",
    description:
      "See leads and campaign state, the exact lead score beside the lead tier (on the customer page, the Pipeline and the Leads board), and the Leads board's needs-attention counts.",
  },
  {
    key: "marketing.write",
    domain: "marketing",
    label: "Run marketing",
    description:
      "Manage leads, campaigns and list sync. That includes assigning, pinning and deleting leads on the Leads board, and recalculating customer levels.",
  },
  // Role-list sweep: ADMIN_MARKETING and OPP_DRILL_ROLES in routers/reports.ts
  // (the Customer Report and the Opportunities lists), and Marketing's place in
  // Sales by Salesperson's old PRIVILEGED_ROLES. On for Marketing. OPP_TILE_ROLES
  // also let Managers fetch the Opportunities tile counts, by API only (the page
  // refused them); that ends.
  {
    key: "marketing.lists",
    domain: "marketing",
    label: "See customer lists",
    description:
      "Open the Customer Report (every customer's contact details, order history, spend and store credit) and the Opportunities lists (customers worth contacting this week), and download them. On Sales by Salesperson it also lets the holder choose any salesperson, as Marketing could before this key. Wealth columns and wealth-based lists also need See wealth data.",
    sensitive: true,
  },

  // --- Staff -------------------------------------------------------------
  {
    // THE BASELINE. Declared here so the admin UI can name it and describe it,
    // but it is never grantable — see BASELINE_PERMISSIONS below.
    key: "staff.self",
    domain: "staff",
    label: "Use your own account",
    description:
      "Clock yourself in and out, see your own shifts and time entries, see the list of stores and pick which one you are working from, use the up-board, and send feedback. Everyone has this. Editing someone ELSE's time is Manage time.",
  },
  {
    key: "staff.read",
    domain: "staff",
    label: "View staff",
    description: "See the staff list and schedules.",
  },
  {
    key: "staff.time",
    domain: "staff",
    label: "Manage time",
    description: "See and edit everyone's time entries and shifts, and log time for someone else.",
  },
  {
    key: "staff.manage",
    domain: "staff",
    label: "Manage staff",
    description:
      "Create and edit staff records. Assigning roles and changing how someone signs in (email, active status, password) need an admin.",
    sensitive: true,
  },
  {
    key: "staff.commission",
    domain: "staff",
    label: "Run commission",
    description: "Edit plans and run payouts.",
    sensitive: true,
  },
  // Owner tier, like admin.impersonate (OWNER_ONLY_PERMISSIONS): only the Owner
  // holds it until a store grants it to a role. The old gate on these screens'
  // data was the enum SUPER_ADMIN alone, so nobody's access changed.
  {
    key: "staff.commission-pay",
    domain: "staff",
    label: "See and run commission and pay",
    description:
      "Open Commission and Pay Period Sales, run and lock payouts, edit commission plans, and assign a staff member's plan. Owner only until a store grants it.",
    sensitive: true,
  },

  // --- Administration ----------------------------------------------------
  {
    key: "admin.settings",
    domain: "admin",
    label: "Change settings",
    description:
      "Edit organization settings and feature modules. Also lets the holder View the app as another role, as Impersonate does.",
    sensitive: true,
  },
  {
    key: "admin.integrations",
    domain: "admin",
    label: "Manage integrations",
    description: "Configure credentials for external services.",
    sensitive: true,
  },
  {
    key: "admin.config",
    domain: "admin",
    label: "Manage configuration",
    description: "Apply config presets and mappings.",
    sensitive: true,
  },
  {
    key: "admin.impersonate",
    domain: "admin",
    label: "Impersonate",
    description: "View the app as another role. Change settings allows this too.",
    sensitive: true,
  },
  {
    key: "admin.data",
    domain: "admin",
    label: "Destructive data operations",
    description: "Backups, restores, bulk deletes, imports.",
    sensitive: true,
  },
  {
    key: "admin.audit",
    domain: "admin",
    label: "See the audit trail",
    description: "See who did what across the store: refunds, deletes, price and access changes.",
    sensitive: true,
  },
  {
    key: "admin.automations",
    domain: "admin",
    label: "Run scheduled jobs",
    description:
      "Trigger the nightly jobs by hand: reconciliation, AR-drift checks, stale-payment expiry, Mailchimp and traffic syncs, lead housekeeping. The scheduler itself runs with a service key and does not need this.",
    sensitive: true,
  },
];

export const PERMISSION_KEYS: readonly string[] = PERMISSIONS.map((p) => p.key);

/**
 * The owner tier: held by SUPER_ADMIN through the wildcard and by no other
 * built-in role, ADMIN included. ADMIN's grant list is every key except these,
 * and the seeder writes that list, so it is the one place the tier is defined.
 * A store may still grant one to a role of its own in Roles.
 */
export const OWNER_ONLY_PERMISSIONS: readonly string[] = [
  "admin.impersonate",
  "staff.commission-pay",
];

const PERMISSION_BY_KEY = new Map(PERMISSIONS.map((p) => [p.key, p]));

export function isPermissionKey(key: string): boolean {
  return PERMISSION_BY_KEY.has(key);
}

export function getPermission(key: string): PermissionDef | undefined {
  return PERMISSION_BY_KEY.get(key);
}

// ---------------------------------------------------------------------------
// The baseline — the floor under every role
// ---------------------------------------------------------------------------

/**
 * Capabilities EVERY role holds, always. Not a default, not a suggestion: a
 * floor. They are never stored as RolePermission rows, and they can be neither
 * granted nor revoked — not by the admin GUI, not by a config preset, not by a
 * hand-written SQL statement, because nothing anywhere reads a stored row to
 * decide them.
 *
 * (ADMIN's declared grant list happens to contain the key, because that list is
 * derived from PERMISSIONS. Harmless: the seeder strips it before writing, and
 * every other role holds it just the same without it being listed.)
 *
 * WHY IMPLICIT RATHER THAN A CHECKBOX. `staff.self` covers the things a person
 * must be able to do to hold a shift at all: clock in, clock out, see their own
 * hours, set the store they are standing in, read the up-board, send feedback.
 * Make it grantable and the failure mode is inevitable and awful: someone
 * building a tightly-scoped "Seasonal Help" role unchecks a box labelled with
 * words they did not read closely, and the next morning six people cannot clock
 * in. The error they get says "forbidden"; the person who unchecked it has no
 * reason to connect the two, and the shop's answer is to hand everybody
 * Manager. A permission whose only realistic use is to break the install is not
 * a policy choice — so it is not offered as one. There is no code path that can
 * remove it, which is why the GUI does not have to remember not to.
 *
 * It is still DECLARED in PERMISSIONS so the admin UI can render it in the
 * Staff domain, described in an operator's words, shown as always-on and
 * disabled rather than mysteriously absent. `GET /api/admin/roles` returns this
 * array as `baseline` for exactly that purpose.
 *
 * Growing this list is a deliberate, reviewed act. The bar: a capability whose
 * absence breaks a person's ability to do their own job, where no deployment
 * could sanely want it withheld. Anything a deployment might reasonably scope —
 * viewing other people's schedules, editing time — stays grantable.
 */
export const BASELINE_PERMISSIONS: readonly string[] = ["staff.self"];

const BASELINE_SET = new Set(BASELINE_PERMISSIONS);

export function isBaselinePermission(key: string): boolean {
  return BASELINE_SET.has(key);
}

/**
 * Add the floor to a grant list. Every EVALUATION path — anything deciding what
 * a role may do — goes through this, so no caller has to remember the floor
 * exists (CLAUDE.md rule 42: one shared function on every path that needs it).
 * Order-preserving and idempotent.
 */
export function withBaselinePermissions(keys: Iterable<string>): string[] {
  const out = [...keys];
  for (const key of BASELINE_PERMISSIONS) {
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

/**
 * Drop the floor from a grant list. Every STORAGE path — the built-in role
 * seeder, the admin GUI's create/update, a config preset that carries roles —
 * goes through this before writing RolePermission rows.
 *
 * A stored baseline row is not merely redundant. It reads in the GUI as a grant
 * someone made, which invites someone to un-make it; and it would make a role's
 * stored grants disagree with its effective grants, which is how "why can this
 * person clock in" stops having an answer. Silently dropped rather than
 * rejected: a client that sends the baseline back in a PUT is echoing what the
 * catalog told it, not attempting anything, and erroring on it would make the
 * GUI's obvious implementation wrong.
 */
export function stripBaselinePermissions(keys: Iterable<string>): string[] {
  return [...keys].filter((key) => !BASELINE_SET.has(key));
}

/**
 * Built-in roles. These SHIP with the product and cannot be deleted — a
 * deployment would otherwise be able to lock itself out — but every one of
 * them can be re-permissioned, and a deployment can add roles of its own.
 *
 * The grants below are chosen to reproduce today's behaviour, so introducing
 * the permission layer changes nothing on day one. If a mapping here is wrong,
 * that is a bug to fix against observed behaviour, not a policy decision to
 * re-argue.
 *
 * `rank` exists ONLY to stop impersonation escalating (see roleDecision.ts).
 * Unranked roles are lateral — different jobs, not rungs — and may be
 * impersonated freely by anyone who can impersonate at all.
 */
export interface BuiltInRoleDef {
  key: string;
  name: string;
  description: string;
  rank?: number;
  /** "*" means every permission, including ones added in future releases. */
  permissions: readonly string[] | "*";
}

export const BUILT_IN_ROLES: BuiltInRoleDef[] = [
  {
    key: "SUPER_ADMIN",
    name: "Owner",
    description: "Unrestricted. Holds every permission, including ones added by future releases.",
    rank: 3,
    permissions: "*",
  },
  {
    key: "ADMIN",
    name: "Administrator",
    description: "Everything except the owner-only tier.",
    rank: 2,
    permissions: PERMISSIONS.map((p) => p.key).filter((k) => !OWNER_ONLY_PERMISSIONS.includes(k)),
  },
  // ── The operating roles ────────────────────────────────────────────────
  //
  // These describe JOBS a furniture retailer actually staffs, not tiers of
  // seniority. Rank stays out of it deliberately (see roleDecision.ts: "MANAGER
  // outranks WAREHOUSE is not true in any useful sense"); a Buyer is not a
  // junior Manager, they do different work and need different capabilities.
  //
  // Every grant below is the LEAST that lets the job be done. Where a job needs
  // something occasionally -- a Customer Service rep issuing a refund -- the
  // grant is deliberately withheld and the case escalates to someone who holds
  // it, because "they might need it one day" is how a role ends up holding
  // everything.
  //
  // Supervisors are NOT separate roles. A supervising Buyer is a Buyer whose
  // Role row has been given one or two extra permissions by an operator. That is
  // what the Role/RolePermission tables are for, and inventing BUYER_SUPERVISOR
  // would double the roster to express a difference of two grants.
  {
    key: "GENERAL_MANAGER",
    name: "General Manager",
    description:
      "Runs the business end to end: sales, stock, purchasing, people and the books. Holds no system administration -- imports, integrations and configuration stay with the Administrator, because running a store and changing how the software works are different jobs with different blast radii.",
    permissions: [
      "reporting.traffic",
      "sales.read",
      "sales.write",
      "sales.discount",
      "sales.cancel",
      "sales.cancel-acknowledged",
      "sales.reassign",
      "sales.undo-handover",
      "sales.lead",
      "sales.clients.manage",
      "sales.return",
      "pos.operate",
      "pos.till.manage",
      "pos.till.adjust",
      "payment.take",
      "payment.refund",
      "payment.void",
      "payment.giftcard.issue",
      "customer.read",
      "customer.write",
      "customer.credit.adjust",
      "catalog.read",
      "catalog.cost",
      "catalog.write",
      "catalog.pricing",
      "inventory.read",
      "inventory.count",
      "inventory.adjust",
      "inventory.transfer",
      "inventory.locations.manage",
      "purchasing.read",
      "purchasing.write",
      "purchasing.receive",
      "warehouse.read",
      "warehouse.operate",
      "service.read",
      "service.write",
      "accounting.read",
      "accounting.post",
      "accounting.close",
      "reporting.read",
      "reporting.export",
      "marketing.read",
      "marketing.write",
      "staff.self",
      "staff.read",
      "staff.time",
      "staff.manage",
      "staff.commission",
    ],
  },
  {
    key: "DEPARTMENT_HEAD",
    name: "Department Head",
    description:
      "Owns one merchandise department: what it stocks, what it costs, how it sells. Reads sales to judge the department; cannot write orders, take money, or touch another department's people.",
    permissions: [
      "reporting.traffic",
      "staff.self",
      "catalog.read",
      "catalog.cost",
      "catalog.write",
      "catalog.pricing",
      "inventory.read",
      "inventory.count",
      "purchasing.read",
      "sales.read",
      "reporting.read",
    ],
  },
  {
    key: "BUYER",
    name: "Buyer",
    description:
      "Buys the goods: vendors, purchase orders, receiving, and the cost side of the catalog. Reads inventory to know what to order; holds nothing on the selling or money side.",
    permissions: [
      "reporting.traffic",
      "staff.self",
      "purchasing.read",
      "purchasing.write",
      "purchasing.receive",
      "catalog.read",
      "catalog.cost",
      "catalog.write",
      "catalog.pricing",
      "inventory.read",
      "reporting.read",
    ],
  },
  {
    key: "DATA_ENTRY",
    name: "Data Entry",
    description:
      "Loads the paperwork: vendor invoices, price lists, catalog files. Holds the import and write side of the catalog and purchasing WITHOUT the authority to approve, receive against, or pay any of it -- the person typing the invoice is not the person who agrees to it.",
    permissions: [
      "reporting.traffic",
      "staff.self",
      "catalog.read",
      "catalog.cost",
      "catalog.write",
      "catalog.pricing",
      "purchasing.read",
      "purchasing.write",
      "inventory.read",
    ],
  },
  {
    key: "HR",
    name: "People Operations",
    description:
      "Staff records, hours and commission. Deliberately holds nothing on sales, stock or money beyond what commission requires -- the person who edits a payroll record has no business editing the orders it is calculated from.",
    permissions: [
      "reporting.traffic",
      "staff.self",
      "staff.read",
      "staff.time",
      "staff.manage",
      "staff.commission",
      "reporting.read",
      "catalog.cost",
    ],
  },
  {
    key: "DISPATCH",
    name: "Delivery & Dispatch",
    description:
      "Schedules and runs deliveries. Reads the order to know what is going out and the customer to reach them on the day; cannot change either.",
    permissions: [
      "reporting.traffic",
      "staff.self",
      "warehouse.read",
      "warehouse.operate",
      "service.read",
      "service.write",
      "sales.read",
      "customer.read",
    ],
  },
  {
    key: "CUSTOMER_SERVICE",
    name: "Customer Service",
    description:
      "Owns the customer after the sale: cases, tickets and returns. Can start a return but NOT refund it -- moving money is a separate decision that escalates, which is the whole point of splitting sales.return from payment.refund.",
    permissions: [
      "reporting.traffic",
      "staff.self",
      "service.read",
      "service.write",
      "customer.read",
      "customer.write",
      "sales.read",
      "sales.return",
    ],
  },
  {
    key: "MANAGER",
    name: "Manager",
    description: "Runs the store day to day: money, people, stock, and the books they touch.",
    rank: 1,
    permissions: [
      "reporting.traffic",
      "sales.read",
      "sales.write",
      "sales.discount",
      "sales.cancel",
      "sales.cancel-acknowledged",
      "sales.reassign",
      "sales.undo-handover",
      "sales.lead",
      "sales.clients.manage",
      "sales.return",
      "sales.proposal",
      "pos.operate",
      "pos.till.manage",
      "pos.till.adjust",
      "payment.take",
      "payment.refund",
      "payment.return-refund",
      "payment.void",
      "payment.giftcard.issue",
      "customer.read",
      "customer.write",
      "customer.address",
      "customer.trade",
      "customer.credit.adjust",
      "catalog.read",
      "catalog.cost",
      "catalog.write",
      "catalog.pricing",
      "inventory.read",
      "inventory.count",
      "inventory.adjust",
      "inventory.transfer",
      "inventory.locations.manage",
      "purchasing.read",
      "purchasing.write",
      "purchasing.receive",
      "warehouse.read",
      "warehouse.operate",
      "service.read",
      "service.write",
      "service.setup",
      "accounting.read",
      // Post journals: Managers post, mark exported and delete the daily
      // journal from the Journal Entries page, which was a MANAGER/ADMIN role
      // list before this key.
      "accounting.post",
      "accounting.invoice",
      "accounting.chart.manage",
      "reporting.read",
      "reporting.management",
      "reporting.all-salespeople",
      "reporting.export",
      "marketing.read",
      "marketing.write",
      "staff.read",
      "staff.time",
      "staff.commission",
    ],
  },
  {
    key: "DESIGNER",
    name: "Designer",
    description:
      "Sells: writes orders and works customers. No refunds, no pricing, no discounts by default.",
    permissions: [
      "reporting.traffic",
      "sales.read",
      "sales.write",
      "sales.lead",
      "customer.read",
      "customer.write",
      "customer.address",
      "catalog.read",
      "catalog.cost",
      "inventory.read",
      "purchasing.read",
      "service.read",
      "service.write",
      "reporting.read",
    ],
  },
  {
    key: "REGISTER",
    name: "Register",
    description:
      "Counter staff: rings sales, takes payment, brings returned goods back in. Handing the money back is a Manager job by default.",
    permissions: [
      "reporting.traffic",
      "sales.read",
      "sales.write",
      "sales.return",
      "pos.operate",
      "pos.till.manage",
      "payment.take",
      // Refund returns, and no other payment: the till paid out returns through
      // a role list that named REGISTER before the key existed.
      "payment.return-refund",
      "customer.read",
      "customer.write",
      "catalog.read",
      "catalog.cost",
      "inventory.read",
    ],
  },
  {
    key: "WAREHOUSE",
    name: "Warehouse",
    description: "Receives, moves and dispatches stock.",
    permissions: [
      "reporting.traffic",
      "sales.read",
      "catalog.read",
      "catalog.cost",
      "inventory.read",
      "inventory.count",
      "inventory.transfer",
      "purchasing.read",
      "purchasing.receive",
      "warehouse.read",
      "warehouse.operate",
      "sales.return",
      // Refund returns, and no other payment: the returns desk paid out returns
      // through a role list that named WAREHOUSE before the key existed.
      "payment.return-refund",
      "customer.read",
      "customer.address",
      "service.read",
      "service.write",
    ],
  },
  {
    key: "INSTALLER",
    name: "Installer",
    description: "Delivers and services in the field.",
    permissions: [
      "reporting.traffic",
      "sales.read",
      "customer.read",
      "warehouse.read",
      "warehouse.operate",
      "service.read",
      "service.write",
    ],
  },
  {
    key: "MARKETING",
    name: "Marketing",
    description: "Campaigns, leads and list sync.",
    permissions: [
      "reporting.traffic",
      "customer.read",
      "customer.address",
      "customer.wealth",
      "catalog.read",
      "catalog.cost",
      "marketing.read",
      "marketing.write",
      "marketing.lists",
      "reporting.read",
    ],
  },
];

/**
 * Resolve a built-in role's grants, expanding the "*" wildcard and adding the
 * baseline floor.
 *
 * This is an EVALUATION answer — "what may a holder of this role do" — so the
 * baseline is in it. Storage paths want stripBaselinePermissions() around the
 * result; the seeder does exactly that.
 *
 * An unrecognised key still gets the baseline rather than an empty list. It
 * reaches here through requirePermission's StaffRole fallback, i.e. a real
 * staff member on a real shift whose role the catalog does not define; giving
 * them nothing at all would mean they cannot clock in, which is the case the
 * floor exists for. It grants nothing else — an unknown role is still an
 * unknown role.
 */
export function permissionsForBuiltInRole(roleKey: string): string[] {
  const def = BUILT_IN_ROLES.find((r) => r.key === roleKey);
  if (!def) return [...BASELINE_PERMISSIONS];
  return withBaselinePermissions(def.permissions === "*" ? PERMISSION_KEYS : def.permissions);
}

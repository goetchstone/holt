// /app/src/lib/help/catalog.ts
//
// The help center (GAP-30, DECISIONS 54): how-to articles for store staff, read inside
// the app only. Each article's words live in app/help/<slug>.md, so a release's help
// ships with the screens it describes. This list says what each one is called and
// which screens it explains, so the "?" on a screen opens the right one.
//
// Pure: the screen imports it too. __tests__/helpCatalog.test.ts checks every slug has
// a file, every file is listed, and every screen named here is a real page.

export interface HelpArticle {
  slug: string;
  title: string;
  summary: string;
  /** Page routes as app/src/lib/auth/pagePermissions.ts names them, `[id]` and all. */
  screens: string[];
}

export const HELP_ARTICLES: HelpArticle[] = [
  {
    slug: "writing-a-quote",
    title: "Writing a quote and turning it into a sale",
    summary:
      "Write a quote with catalog, custom and configured items, hold floor stock for the customer, find it again, and make it an order with a payment.",
    screens: ["/app/sales/quotes/new", "/app/sales/orders"],
  },
  {
    slug: "selling-at-the-register",
    title: "Selling at the register",
    summary:
      "Ring up a sale, take cash, check, card, gift card or store credit, take a payment on an earlier order, and open, close and reconcile a till.",
    screens: ["/app/sales/pos", "/app/sales/till", "/app/sales/till/[id]"],
  },
  {
    slug: "receiving-a-purchase-order",
    title: "Receiving a purchase order",
    summary:
      "See what's coming in, receive a vendor's delivery into stock with its condition and tags, and take back a receipt booked in by mistake.",
    screens: [
      "/app/purchasing/orders/[id]/receive",
      "/app/purchasing/receiving",
      "/app/warehouse/inbound",
    ],
  },
  {
    slug: "customer-returns",
    title: "Customer returns",
    summary:
      "Start a return, refund it to the original payment or store credit, pick the piece up and inspect it, and put it back on sale or write it off.",
    screens: [
      "/app/sales/returns",
      "/app/sales/returns/new",
      "/app/sales/returns/[id]",
      "/app/warehouse/returns",
      "/app/warehouse/pickups",
    ],
  },
  {
    slug: "deliveries",
    title: "Deliveries",
    summary:
      "See what's waiting to go out, plan runs on the dispatch board, load the truck, and complete each stop on the driver's screen.",
    screens: [
      "/app/warehouse/awaiting-delivery",
      "/app/dispatch",
      "/app/dispatch/planner",
      "/app/dispatch/ready-to-deliver",
      "/app/dispatch/run/[id]",
      "/app/dispatch/pick-list/[id]",
      "/app/dispatch/driver",
    ],
  },
  {
    slug: "importing-a-price-book",
    title: "Importing a vendor's price book",
    summary:
      "Bring a vendor's wholesale prices into Holt from a PDF, CSV or spreadsheet, and replace them when a new book comes out.",
    screens: ["/app/admin/pricing/import"],
  },
  {
    slug: "cancelling-and-changing-a-sale",
    title: "Cancelling or changing a sale",
    summary:
      "Add a line, cancel a whole sale or one line, replace a line, and what happens to the money and any purchase order.",
    screens: ["/app/sales/orders/[id]"],
  },
  {
    slug: "purchase-journal",
    title: "The purchase journal",
    summary:
      "Match each delivery to the vendor's invoice, post its journal and export it for your books, and send goods back to a vendor.",
    screens: ["/app/admin/accounting/purchase-journal"],
  },
  {
    slug: "build-your-own-reports",
    title: "Building your own reports",
    summary:
      "List or total sales, purchasing, products, customers and more, grouped and pivoted the way you need, then export them.",
    screens: ["/app/tools/query-builder"],
  },
  {
    slug: "audit-trail",
    title: "Finding who did what",
    summary:
      "The audit trail lists refunds, deletes, price changes, access changes and exports, with who did each and when.",
    screens: ["/app/admin/audit"],
  },
  {
    slug: "changing-prices",
    title: "Changing many prices at once",
    summary:
      "Reprice products from cost and markup, by a percent or to an amount, mark them down, lock their prices, and read a product's price history.",
    screens: ["/app/inventory/mass-price-change"],
  },
  {
    slug: "scheduled-sales",
    title: "Scheduling a sale",
    summary:
      "Give products a sale price for a run of days, change or end the sale, and print the sale tags on and the regular tags back.",
    screens: ["/app/inventory/sales"],
  },
  {
    slug: "trade-pricing",
    title: "Trade pricing",
    summary:
      "Give trade customers a tier that takes a percent off retail, choose which vendors and sale items it covers, and how it prices sales and quotes.",
    screens: ["/app/admin/setup/trade-tiers"],
  },
  {
    slug: "sending-a-purchase-order",
    title: "Sending a purchase order to a vendor",
    summary:
      "Print or email a purchase order, record the vendor's acknowledgment, and trade both as EDI files with a vendor that works that way.",
    screens: ["/app/purchasing/orders/[id]"],
  },
  {
    slug: "card-readers",
    title: "Card readers",
    summary:
      "Put a card reader at a register, take a card on it, cancel a payment that is waiting, and try it all with a test reader.",
    screens: ["/app/admin/setup/card-readers"],
  },
  {
    slug: "settings",
    title: "Settings",
    summary:
      "How Settings is laid out, how each area saves on its own, and what to set first for a new store.",
    screens: [
      "/app/admin/settings",
      "/app/admin/settings/[area]",
      "/app/admin/settings/modules",
      "/app/admin/settings/modules/[module]",
      "/app/admin/settings/integrations",
      "/app/admin/settings/configuration",
    ],
  },
];

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function helpArticle(slug: unknown): HelpArticle | undefined {
  if (typeof slug !== "string" || !SLUG.test(slug)) return undefined;
  return HELP_ARTICLES.find((a) => a.slug === slug);
}

/** Does a page route (`/app/sales/orders/[id]`) cover this path (`/app/sales/orders/42`)? */
export function screenMatches(screen: string, pathname: string): boolean {
  const want = screen.split("/");
  const got = pathname.replace(/\/+$/, "").split("/");
  if (want.length !== got.length) return false;
  return want.every((part, i) => (/^\[[^\]]+\]$/.test(part) ? got[i] !== "" : part === got[i]));
}

/** Articles holding every word of the query, in any case, among the words given for each. */
export function matchingArticles<T extends { title: string; summary: string; text: string }>(
  articles: T[],
  query: string,
): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return articles;
  return articles.filter((a) => {
    const haystack = `${a.title} ${a.summary} ${a.text}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** The article for the screen at this path, or undefined when it has none yet. */
export function helpForScreen(pathname: unknown): HelpArticle | undefined {
  if (typeof pathname !== "string") return undefined;
  return HELP_ARTICLES.find((article) =>
    article.screens.some((screen) => screenMatches(screen, pathname)),
  );
}

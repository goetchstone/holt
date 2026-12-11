// /app/src/app/(dashboard)/app/admin/setup/page.tsx
//
// Setup Tools hub -- App Router port of the legacy admin/setup/index, on Manage
// configuration. A card shows only to a viewer holding the key of the page it
// opens (lib/auth/hubCards.ts); hrefs are unchanged so existing links keep
// working. Chrome from the (dashboard) layout.

import { requirePage } from "@/lib/auth/requirePage";
import { hubCardKeys, visibleHubCards } from "@/lib/auth/hubCards";
import CardGrid, { type CardGridItem } from "@/components/layout/CardGrid";

const ITEMS: CardGridItem[] = [
  {
    title: "Store Locations",
    description: "Manage stores, warehouses, and their addresses.",
    href: "/app/admin/setup/stores",
  },
  {
    title: "Staff Members",
    description: "Manage designers, register staff, and managers for the up-board rotation.",
    href: "/app/admin/staff",
  },
  {
    title: "Printers",
    description: "Manage Zebra and other label printers.",
    href: "/app/admin/setup/printers",
  },
  {
    title: "Registers",
    description: "Manage POS registers at each store location.",
    href: "/app/admin/setup/registers",
  },
  {
    title: "Card Readers",
    description: "Register a card reader and say which register it takes payments at.",
    href: "/app/admin/setup/card-readers",
  },
  {
    title: "Label Templates",
    description: "Design and edit label layouts.",
    href: "/app/admin/setup/labels",
  },
  {
    title: "Tax Configuration",
    description: "Manage tax districts, groups, exempt reasons, and tax rules.",
    href: "/app/admin/setup/tax",
  },
  {
    title: "Chart of Accounts",
    description: "Manage GL accounts and account group mappings for QuickBooks export.",
    href: "/app/admin/setup/accounting",
  },
  {
    title: "Journal Entries",
    description: "Generate and export daily sales journal entries for QuickBooks.",
    href: "/app/admin/accounting/journal-entries",
  },
  {
    title: "Purchase Journal",
    description:
      "Match each delivery to the vendor's invoice, then post and export the purchase journal.",
    href: "/app/admin/accounting/purchase-journal",
  },
  {
    title: "Payment Types",
    description:
      "Add the ways customers pay beyond the built-in ones: finance companies, Zelle, trade-ins.",
    href: "/app/admin/setup/payment-types",
  },
  {
    title: "Referral Sources",
    description:
      "How customers hear of you: a friend, Instagram, a designer. Staff pick one on each customer.",
    href: "/app/admin/setup/referral-sources",
  },
  {
    title: "Order Flags",
    description:
      "Your own flags for orders: Call before delivery, Fragile, VIP. A flag can warn whoever opens the order.",
    href: "/app/admin/setup/order-flags",
  },
  {
    title: "Disclaimers",
    description:
      "Your own disclaimers to print on an order: Sold as-is, Special order. Staff add them per order.",
    href: "/app/admin/setup/disclaimers",
  },
  {
    title: "Customer messages",
    description:
      "Messages Holt sends customers by itself: their furniture arrived, their delivery is scheduled, a reminder, a review invitation. Each in your words, on or off.",
    href: "/app/admin/setup/customer-messages",
  },
  {
    title: "Email look and wording",
    description: "How every email Holt sends looks, and what each one says.",
    href: "/app/admin/setup/email-look",
  },
  {
    title: "Gift Card Presets",
    description: "Configure quick codes for gift card sales (GC, GC25, GC50).",
    href: "/app/admin/setup/gift-cards",
  },
  {
    title: "Database Backup",
    description: "Download a database backup or restore from a previous backup file.",
    href: "/app/admin/setup/database",
  },
  {
    title: "Service Settings",
    description: "Configure case types, statuses, and priorities.",
    href: "/app/admin/setup/service",
  },
  {
    title: "Installers",
    description: "Manage in-house and third-party installer roster.",
    href: "/app/admin/service/installers",
  },
  {
    title: "Delivery Zones",
    description: "Configure delivery zones, pricing, and ZIP code assignments.",
    href: "/app/admin/service/delivery-zones",
  },
  {
    title: "Vehicles",
    description: "Manage delivery trucks and vans.",
    href: "/app/admin/service/vehicles",
  },
  {
    title: "Email Templates",
    description: "Manage email templates for customer and team communication.",
    href: "/app/admin/setup/email-templates",
  },
  {
    title: "Roles",
    description:
      "Create roles and choose what each one can do. Clone a role that already works, then take away what it should not have.",
    href: "/app/admin/setup/roles",
  },
  {
    title: "Trade Tiers",
    description: "Configure discount tiers for trade program customers.",
    href: "/app/admin/setup/trade-tiers",
  },
  {
    title: "Product Pairings",
    description:
      "Define which product categories belong together. Powers the Missing Pieces tile on the Opportunities hub.",
    href: "/app/admin/setup/product-pairings",
  },
];

export default async function SetupToolsHubPage() {
  const { holds } = await requirePage(undefined, {
    permission: "admin.config",
    also: hubCardKeys(ITEMS),
  });
  return <CardGrid title="Setup Tools" items={visibleHubCards(ITEMS, holds)} />;
}

"use client";

// /app/src/app/(dashboard)/app/sales/orders/[id]/OrderDetailView.tsx
//
// Sales order detail. App Router port of the legacy sales/orders/[id] body
// (minus MainLayout chrome, which the (dashboard) layout supplies). Reads +
// writes the shared /api/sales/orders/:id REST endpoints (status, line-items,
// salesperson, changelog), plus /api/stripe/send-payment-link and
// /api/portal/generate-link, which all stay REST. The id arrives as a prop from
// the server page (params awaited there), with whether the viewer holds the key
// each guarded control's route requires, so a control shows exactly when its
// route would let it through.

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useCallback } from "react";
import axios from "axios";
import { toast } from "react-toastify";
import Link from "next/link";
import { format } from "date-fns";
import { parseLocalDate } from "@/lib/dateUtils";
import { Button } from "@/components/ui/button";
import { Printer, FileText, Plus, X, RefreshCw, Clock, UserCog, Search, Copy } from "lucide-react";
import Modal from "@/components/ui/Modal";
import { useMoneyFormatter } from "@/components/branding/BrandingProvider";
import { getErrorMessage } from "@/lib/toastError";
import { type CustomerTradeTier, tradeLabel } from "@/lib/pricing/tradeTier";
import { useCustomerSearch } from "@/hooks/useCustomerSearch";
import { computeTotalPaid, signedPaymentAmount } from "@/lib/paymentBalance";
import { openCheckoutFrom } from "@/lib/openCheckoutPrompt";
import { ApplyStoreCredit } from "./ApplyStoreCredit";
import { PaymentActions } from "./RefundPayment";
import { DeliveryFeePanel } from "./DeliveryFeePanel";
import { QuoteLineHold } from "./QuoteLineHold";
import { useQuoteHoldPolicy } from "@/components/sales/useQuoteHoldPolicy";
import { useDiscountApproval } from "@/components/sales/useDiscountApproval";
import { lineSaving } from "@/lib/sales/discountPolicyShared";
import { SPLIT_PERCENT_MAX, SPLIT_PERCENT_MIN, splitLabel } from "@/lib/commissionSplit";
import { type OrderFlagRef, openingAlerts } from "@/lib/sales/orderFlagsShared";
import type { OrderDisclaimerRef } from "@/lib/sales/orderDisclaimersShared";
import { LineNote } from "./LineNote";
import { OrderFlagChip, OrderFlagsPanel } from "./OrderFlagsPanel";
import { OrderDisclaimersPanel } from "./OrderDisclaimersPanel";
import { CustomerMessagesPanel } from "./CustomerMessagesPanel";
import { UndoHandoverButton } from "./UndoHandoverButton";
import { CancelOrderModal } from "./CancelOrderModal";
import { AddLineItem } from "./AddLineItem";
import { poStanding, type PoDecision } from "@/lib/sales/salePosShared";
import { SettleOverpayment } from "./SettleOverpayment";
import type { Overpayment } from "@/lib/sales/cancelOrder";
import type { RefundDestination } from "@/lib/returns/refundReturn";
import { orderChangeLabel } from "@/lib/sales/orderChangeLabels";
import { isCountedLine } from "@/lib/salesOrderRevenue";

interface LineItem {
  purchaseOrders: { poNumber: string; status: string; vendor: string }[];
  id: number;
  lineNumber?: number;
  productName?: string;
  partNo?: string;
  barcode?: string;
  orderedQuantity: number;
  netPrice: number;
  /** The unit price it was listed at (GAP-06); null on older lines. */
  listPrice?: number | null;
  /** The trade tier's percent it was sold at (GAP-06 part C); null when none. */
  tradeDiscountPercent?: number | null;
  vatRate?: number;
  vatAmount?: number;
  source?: string;
  fulfillment?: string;
  lineItemStatus: string;
  cancelReason?: string;
  replacedByLineItemId?: number;
  selectedGrade?: string;
  productId?: number;
  /** The day a quote holds this line's stock through (GAP-16); null = not held. */
  holdUntil?: string | null;
  /** A quote's active floor-stock line, which can be held. */
  holdable?: boolean;
  /** Staff's note on the line (GAP-07). */
  notes?: string | null;
}

interface ChangeLogEntry {
  id: number;
  changeType: string;
  lineItemId?: number;
  previousValue?: string;
  newValue?: string;
  reason?: string;
  changedBy?: string;
  created: string;
}

interface StaffRef {
  id: number;
  displayName: string;
}

interface InvoiceLine {
  id: number;
  deliveredQuantity: number;
  orderLineItem: { partNo?: string };
}

interface OrderInvoice {
  id: number;
  invoiceNo: string;
  invoiceDate: string;
  taxAmount: number;
  lineItems: InvoiceLine[];
}

interface OrderPayment {
  id: number;
  paymentDate: string;
  paymentType: string;
  paymentAmount: number;
  status: string | null;
  isRefund: boolean;
  /** A payment sent to a register's card reader; voiding it cancels it there first. */
  onCardReader?: boolean;
  /** For the Refund action (RefundPayment.tsx): how it was paid, and what is left to refund. */
  method?: string | null;
  viaProcessor?: boolean;
  refundable?: number;
}

interface OrderCustomerRef {
  id: number;
  firstName?: string;
  lastName?: string;
  /** Their active trade tier, which prices a line Add Item puts on. */
  tradeTier?: CustomerTradeTier | null;
}

interface OrderDetails {
  id: number;
  orderno: string;
  orderDate: string;
  status: string;
  salesperson: string;
  salesPersonId: number | null;
  salesPerson: StaffRef | null;
  splitWithId: number | null;
  splitWith: StaffRef | null;
  /** The salesperson's share of a split, in percent (GAP-07). */
  splitPercent: number;
  storeLocation: string;
  deliveryMethod: string | null;
  /** When the goods reached the customer; null while still to go. */
  deliveredAt: string | null;
  /** The delivery fee line: changed in DeliveryFeePanel, not by line edits. */
  deliveryFeeLineItemId: number | null;
  /** The store's flags on it, and the disclaimers it prints (GAP-07). */
  flags: OrderFlagRef[];
  disclaimers: OrderDisclaimerRef[];
  totalTax: number;
  totalPaid: number;
  orderNotes?: string;
  customer?: OrderCustomerRef | null;
  lineItems: LineItem[];
  invoices: OrderInvoice[];
  payments: OrderPayment[];
}

interface SalespersonUpdateResponse {
  salesPersonId: number | null;
  salesPerson: StaffRef | null;
  splitWithId: number | null;
  splitWith: StaffRef | null;
  splitPercent: number;
  salesperson: string;
}

interface PaymentLinkResponse {
  url: string;
  amount: number;
  isDeposit: boolean;
}

type DepositMode = "full" | "50" | "custom";

const STATUS_LABELS: Record<string, string> = {
  QUOTE: "Quote",
  ORDER: "Order",
  FULFILLED: "Fulfilled",
  CANCELLED: "Cancelled",
};

const STATUS_COLORS: Record<string, string> = {
  QUOTE: "bg-amber-100 text-amber-800",
  ORDER: "bg-blue-100 text-blue-800",
  FULFILLED: "bg-green-100 text-green-800",
  CANCELLED: "bg-red-100 text-red-800",
};

const LINE_STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Active",
  CANCELLED: "Cancelled",
  BACKORDERED: "Backordered",
  REPLACED: "Replaced",
};

const LINE_STATUS_COLORS: Record<string, string> = {
  ACTIVE: "bg-green-100 text-green-800",
  CANCELLED: "bg-red-100 text-red-800",
  BACKORDERED: "bg-amber-100 text-amber-800",
  REPLACED: "bg-purple-100 text-purple-800",
};

const DELIVERY_METHOD_LABELS: Record<string, string> = {
  TAKEN: "Taken",
  PICKUP: "Pickup",
  DELIVERY: "Delivery",
};

const DEPOSIT_MODE_LABELS: Record<DepositMode, string> = {
  full: "Full Balance",
  "50": "50% Deposit",
  custom: "Custom",
};

function CustomerField({
  customer,
  orderId,
  onLinked,
}: {
  customer?: OrderCustomerRef | null;
  orderId: number;
  onLinked: () => void;
}) {
  const [searching, setSearching] = useState(false);
  const { query, setQuery, results, clear } = useCustomerSearch({ limit: 8 });
  const { send: sendWithApproval, modal: approvalModal } = useDiscountApproval();

  const linkCustomer = async (custId: number) => {
    try {
      // A quote is priced for its new customer's trade tier (GAP-06 part C):
      // the server says what it moved and what it kept, and asks for a
      // manager when a kept price is a deeper discount for this customer.
      const sent = await sendWithApproval((discountApproval) =>
        axios.put<{
          repricing?: { repriced: number; kept: number; message: string };
        }>(`/api/sales/orders/${orderId}`, { customerId: custId, discountApproval }),
      );
      if (!sent) return;
      const r = sent.data.repricing;
      toast.success(
        r && r.repriced + r.kept > 0 ? `Customer linked. ${r.message}` : "Customer linked",
      );
      setSearching(false);
      clear();
      onLinked();
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to link customer"));
    }
  };

  if (customer) {
    return (
      <p>
        <strong>Customer:</strong>{" "}
        <Link href={`/app/sales/customers/${customer.id}`} className="text-brand-gold underline">
          {customer.firstName} {customer.lastName}
        </Link>
      </p>
    );
  }

  if (!searching) {
    return (
      <p className="flex items-center gap-2">
        <strong>Customer:</strong>{" "}
        <button
          onClick={() => setSearching(true)}
          className="inline-flex items-center gap-1 rounded border border-brand-gold px-2 py-1 text-xs text-brand-gold hover:bg-brand-gold/10"
        >
          <Search className="h-3 w-3" /> Add Customer
        </button>
      </p>
    );
  }

  return (
    <div>
      {approvalModal}
      <strong>Customer:</strong>
      <div className="mt-1 flex items-center gap-2">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name..."
          className="rounded border border-gray-300 px-2 py-1 text-sm focus:border-brand-gold focus:outline-none"
          aria-label="Search customers by name"
        />
        <button
          onClick={() => setSearching(false)}
          className="text-brand-gray hover:text-brand-black"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      {results.length > 0 && (
        <ul className="mt-1 max-h-40 overflow-y-auto rounded border border-gray-200 bg-white text-sm">
          {results.map((c) => (
            <li key={c.id}>
              <button
                onClick={() => linkCustomer(c.id)}
                className="w-full px-3 py-2 text-left hover:bg-brand-stripe"
              >
                {c.firstName} {c.lastName}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What the salesperson dialog says a split will do, as the share is typed. */
function splitCreditNote(typed: string): string {
  const percent = Number(typed);
  if (!typed.trim()) {
    return "Sales credit is split at the store's default share for reporting and commission.";
  }
  if (!Number.isInteger(percent) || percent < SPLIT_PERCENT_MIN || percent > SPLIT_PERCENT_MAX) {
    return `A share is ${SPLIT_PERCENT_MIN} to ${SPLIT_PERCENT_MAX} percent.`;
  }
  return `Sales credit is split ${splitLabel(percent)}: ${percent}% to the salesperson, ${100 - percent}% to the partner, in reports and commission.`;
}

/** Print a "sold" tag for one line; the route says what's missing if it can't. */
async function printSoldTag(orderId: number, lineItemId: number) {
  try {
    await axios.post(`/api/sales/orders/${orderId}/sold-tag`, { lineItemId });
    toast.success("Sold tag sent to the printer.");
  } catch (err) {
    toast.error(getErrorMessage(err, "The sold tag did not print."));
  }
}

export function OrderDetailView({
  id,
  canUndoHandover = false,
  canReassign,
  canVoidPayment,
  canRefundPayment,
  canSendPaymentLink,
  canTakeAtRegister,
  canPortalLink,
  canDeleteQuote,
  canAddLine,
}: Readonly<{
  id: string;
  /** Undo a handover (sales.undo-handover). */
  canUndoHandover?: boolean;
  /** Change salesperson (sales.reassign, sales/orders/[id]/salesperson.ts). */
  canReassign: boolean;
  /** Void a pending payment (payment.void, .../payments/[paymentId]/void.ts). */
  canVoidPayment: boolean;
  /** Refund a completed payment (payment.refund, sales/orders/[id]/refunds.ts). */
  canRefundPayment: boolean;
  /** Create a payment link (payment.take, stripe/send-payment-link.ts). */
  canSendPaymentLink: boolean;
  /** Take a payment on this order at the register (payment.take and pos.operate, with the register on). */
  canTakeAtRegister: boolean;
  /** Generate or text a portal link (sales.write, portal/generate-link.ts, text-link.ts). */
  canPortalLink: boolean;
  /** Delete a quote with no money on it (sales.cancel, DELETE sales/orders/[id]). */
  canDeleteQuote: boolean;
  /** Add a line (sales.write, POST sales/orders/[id]/line-items). */
  canAddLine: boolean;
}>) {
  const router = useRouter();
  const money = useMoneyFormatter();

  const [orderDetails, setOrderDetails] = useState<OrderDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [paymentLinkLoading, setPaymentLinkLoading] = useState(false);
  const [paymentLinkUrl, setPaymentLinkUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [statusUpdating, setStatusUpdating] = useState(false);
  const [depositMode, setDepositMode] = useState<DepositMode>("full");
  const [customAmount, setCustomAmount] = useState("");
  const [portalLinkLoading, setPortalLinkLoading] = useState(false);
  const [textingLink, setTextingLink] = useState(false);
  const [messagesVersion, setMessagesVersion] = useState(0);
  const [portalLinkUrl, setPortalLinkUrl] = useState<string | null>(null);
  const [portalLinkCopied, setPortalLinkCopied] = useState(false);

  // Line item management state
  const [cancelModalItem, setCancelModalItem] = useState<LineItem | null>(null);
  const [showCancelOrder, setShowCancelOrder] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [linePoDecision, setLinePoDecision] = useState<PoDecision | null>(null);
  const [lineOverpaid, setLineOverpaid] = useState<Overpayment | null>(null);
  const [lineRefundTo, setLineRefundTo] = useState<RefundDestination>("ORIGINAL_PAYMENT");
  const [addingLine, setAddingLine] = useState(false);
  const [replaceModalItem, setReplaceModalItem] = useState<LineItem | null>(null);
  const [replacementName, setReplacementName] = useState("");
  const [replacementPartNo, setReplacementPartNo] = useState("");
  const [replacementGrade, setReplacementGrade] = useState("");
  const [replaceReason, setReplaceReason] = useState("");
  const [changeLog, setChangeLog] = useState<ChangeLogEntry[]>([]);
  const [showChangeLog, setShowChangeLog] = useState(false);

  // Salesperson management state
  const [showSalespersonModal, setShowSalespersonModal] = useState(false);
  const [staffList, setStaffList] = useState<StaffRef[]>([]);
  const [editSalesPersonId, setEditSalesPersonId] = useState<number | null>(null);
  const [editSplitWithId, setEditSplitWithId] = useState<number | null>(null);
  // The salesperson's share of a split; blank lets a new split take the
  // store's default (GAP-07).
  const [editSplitPercent, setEditSplitPercent] = useState("");
  const [salespersonSaving, setSalespersonSaving] = useState(false);

  const holdPolicy = useQuoteHoldPolicy();

  // GAP-07: the flags that warn whoever opens the order, shown once per visit.
  const [openAlerts, setOpenAlerts] = useState<OrderFlagRef[]>([]);
  const alerted = useRef(false);
  const [duplicating, setDuplicating] = useState(false);

  const fetchOrder = useCallback(() => {
    if (!id) return;
    setLoading(true);
    axios
      .get(`/api/sales/orders/${encodeURIComponent(String(id))}`)
      .then((res) => {
        const order = res.data as OrderDetails;
        setOrderDetails(order);
        if (!alerted.current) {
          alerted.current = true;
          setOpenAlerts(openingAlerts(order.flags ?? []));
        }
      })
      .catch((err: unknown) => toast.error(getErrorMessage(err, "Failed to load order details.")))
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    fetchOrder();
  }, [fetchOrder]);

  const fetchChangeLog = useCallback(async () => {
    if (!id) return;
    try {
      const res = await axios.get(`/api/sales/orders/${encodeURIComponent(String(id))}/changelog`);
      setChangeLog(res.data as ChangeLogEntry[]);
    } catch {
      toast.error("Failed to load change history.");
    }
  }, [id]);

  const openSalespersonModal = useCallback(async () => {
    if (!orderDetails) return;
    setEditSalesPersonId(orderDetails.salesPersonId);
    setEditSplitWithId(orderDetails.splitWithId);
    setEditSplitPercent(orderDetails.splitWithId ? String(orderDetails.splitPercent) : "");
    try {
      const res = await axios.get("/api/staff");
      const rows = res.data as { id: number; displayName: string; isActive: boolean }[];
      setStaffList(
        rows.filter((s) => s.isActive).map((s) => ({ id: s.id, displayName: s.displayName })),
      );
    } catch {
      toast.error("Failed to load staff list.");
    }
    setShowSalespersonModal(true);
  }, [orderDetails]);

  const handleSaveSalesperson = useCallback(async () => {
    if (!orderDetails) return;
    setSalespersonSaving(true);
    try {
      const res = await axios.put(
        `/api/sales/orders/${encodeURIComponent(String(id))}/salesperson`,
        {
          salesPersonId: editSalesPersonId,
          splitWithId: editSplitWithId,
          ...(editSplitWithId && editSplitPercent.trim()
            ? { splitPercent: Number(editSplitPercent) }
            : {}),
        },
      );
      const data = res.data as SalespersonUpdateResponse;
      setOrderDetails({
        ...orderDetails,
        salesPersonId: data.salesPersonId,
        salesPerson: data.salesPerson,
        splitWithId: data.splitWithId,
        splitWith: data.splitWith,
        splitPercent: data.splitPercent,
        salesperson: data.salesperson,
      });
      setShowSalespersonModal(false);
      toast.success("Salesperson updated");
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to update salesperson"));
    } finally {
      setSalespersonSaving(false);
    }
  }, [orderDetails, id, editSalesPersonId, editSplitWithId, editSplitPercent]);

  const formatCurrency = useCallback(
    (value: number | null | undefined): string => {
      const num = Number(value);
      if (!Number.isFinite(num)) return "--";
      return money(num);
    },
    [money],
  );

  const handleStatusChange = async (newStatus: string) => {
    if (!orderDetails || statusUpdating) return;
    setStatusUpdating(true);
    try {
      await axios.put(`/api/sales/orders/${encodeURIComponent(String(id))}`, { status: newStatus });
      setOrderDetails({ ...orderDetails, status: newStatus });
      toast.success(`Status updated to ${STATUS_LABELS[newStatus]}`);
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to update status"));
    } finally {
      setStatusUpdating(false);
    }
  };

  // GAP-07: copy the order into a new quote at today's prices
  // (lib/sales/duplicateOrder.ts), then open the copy.
  const handleDuplicate = async () => {
    if (!orderDetails || duplicating) return;
    const confirmed = confirm(
      `Copy ${orderDetails.orderno} into a new quote at today's prices? ` +
        "The lines, customer and delivery come across; discounts, payments, holds, flags and disclaimers don't.",
    );
    if (!confirmed) return;
    setDuplicating(true);
    try {
      const res = await axios.post<{ id: number; orderno: string }>(
        `/api/sales/orders/${encodeURIComponent(String(id))}/duplicate`,
      );
      toast.success(`Copied into ${res.data.orderno}.`);
      router.push(`/app/sales/orders/${res.data.id}`);
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to copy the order"));
    } finally {
      setDuplicating(false);
    }
  };

  const handleDeleteOrder = async () => {
    if (!orderDetails) return;
    const confirmed = confirm(`Delete quote ${orderDetails.orderno}? This can't be undone.`);
    if (!confirmed) return;
    try {
      await axios.delete(`/api/sales/orders/${encodeURIComponent(String(id))}`);
      toast.success(`Quote ${orderDetails.orderno} deleted`);
      router.push("/app/sales/orders");
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to delete this quote"));
    }
  };

  /** True when a line change came back asking where the extra money goes. */
  const askWhereTheRestGoes = (err: unknown): boolean => {
    const overpaid = axios.isAxiosError(err) ? err.response?.data?.overpaid : null;
    if (!overpaid) return false;
    setLineOverpaid(overpaid);
    setLineRefundTo("ORIGINAL_PAYMENT");
    return true;
  };

  const handleCancelLineItem = async () => {
    if (!cancelModalItem || !cancelReason.trim()) {
      toast.error("Please provide a reason for cancellation.");
      return;
    }
    try {
      await axios.put(
        `/api/sales/orders/${encodeURIComponent(String(id))}/line-items/${encodeURIComponent(String(cancelModalItem.id))}`,
        {
          action: "cancel",
          reason: cancelReason,
          ...(linePoDecision ? { poDecision: linePoDecision } : {}),
          ...(lineOverpaid ? { destination: lineRefundTo } : {}),
        },
      );
      toast.success(`${cancelModalItem.productName} cancelled.`);
      setCancelModalItem(null);
      setCancelReason("");
      setLinePoDecision(null);
      setLineOverpaid(null);
      fetchOrder();
    } catch (err: unknown) {
      // It would leave the customer overpaid: the modal now asks where that goes.
      if (!askWhereTheRestGoes(err)) {
        toast.error(getErrorMessage(err, "Failed to cancel line item"));
      }
    }
  };

  const handleReplaceLineItem = async () => {
    if (!replaceModalItem || !replacementName.trim()) {
      toast.error("Replacement product name is required.");
      return;
    }
    try {
      await axios.put(
        `/api/sales/orders/${encodeURIComponent(String(id))}/line-items/${encodeURIComponent(String(replaceModalItem.id))}`,
        {
          action: "replace",
          reason: replaceReason || "Item replaced",
          replacement: {
            productName: replacementName,
            partNo: replacementPartNo || undefined,
            selectedGrade: replacementGrade || undefined,
          },
          ...(lineOverpaid ? { destination: lineRefundTo } : {}),
        },
      );
      toast.success(`${replaceModalItem.productName} replaced with ${replacementName}.`);
      setReplaceModalItem(null);
      setLineOverpaid(null);
      setReplacementName("");
      setReplacementPartNo("");
      setReplacementGrade("");
      setReplaceReason("");
      fetchOrder();
    } catch (err: unknown) {
      if (!askWhereTheRestGoes(err)) {
        toast.error(getErrorMessage(err, "Failed to replace line item"));
      }
    }
  };

  const handleRemoveLineItem = async (item: LineItem) => {
    if (!confirm(`Remove ${item.productName} from this quote?`)) return;
    try {
      await axios.delete(
        `/api/sales/orders/${encodeURIComponent(String(id))}/line-items/${encodeURIComponent(String(item.id))}`,
      );
      toast.success(`${item.productName} removed.`);
      fetchOrder();
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to remove line item"));
    }
  };

  const getPaymentAmount = useCallback((): number | undefined => {
    if (!orderDetails) return undefined;
    // The lines still owed, by the one rule (COUNTED_LINE_STATUSES: backordered counts too).
    const activeItems = orderDetails.lineItems.filter((i) => isCountedLine(i.lineItemStatus));
    const totalSales = activeItems.reduce((acc, item) => acc + (Number(item.netPrice) || 0), 0);
    const totalTax = activeItems.reduce((acc, item) => acc + (Number(item.vatAmount) || 0), 0);
    const totalPaid = computeTotalPaid(orderDetails.payments);
    const balanceDue = totalSales + totalTax - totalPaid;

    if (depositMode === "50") return Math.ceil(balanceDue * 0.5);
    if (depositMode === "custom") return Number.parseFloat(customAmount) || 0;
    return undefined;
  }, [orderDetails, depositMode, customAmount]);

  const handleSendPaymentLink = useCallback(async () => {
    if (!orderDetails) return;
    setPaymentLinkLoading(true);
    setPaymentLinkUrl(null);
    const amount = getPaymentAmount();
    const sendLink = (force: boolean) =>
      axios.post("/api/stripe/send-payment-link", {
        orderId: orderDetails.id,
        amount,
        ...(force ? { force: true } : {}),
      });
    try {
      let res;
      try {
        res = await sendLink(false);
      } catch (err) {
        // A link is already open on this order. Replacing it voids the first,
        // so ask, and only on the customer's word that it never came.
        const open =
          axios.isAxiosError(err) && err.response?.status === 409
            ? openCheckoutFrom(err.response.data)
            : null;
        if (!open) throw err;
        const replace = confirm(
          `A payment link for ${formatCurrency(open.amount)} is already open on this order ` +
            `(started ${open.ageMinutes} min ago). Void it and send a new one? ` +
            `Only if the customer says the first never arrived.`,
        );
        if (!replace) return;
        res = await sendLink(true);
      }
      const data = res.data as PaymentLinkResponse;
      const label = data.isDeposit
        ? `Deposit link created for ${formatCurrency(data.amount)}`
        : "Payment link created";
      setPaymentLinkUrl(data.url);
      toast.success(label);
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to create payment link"));
    } finally {
      setPaymentLinkLoading(false);
    }
  }, [orderDetails, getPaymentAmount, formatCurrency]);

  const handleCopyLink = useCallback(async () => {
    if (!paymentLinkUrl) return;
    try {
      await navigator.clipboard.writeText(paymentLinkUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Failed to copy link");
    }
  }, [paymentLinkUrl]);

  const handleGeneratePortalLink = useCallback(async () => {
    if (!orderDetails) return;
    setPortalLinkLoading(true);
    try {
      const res = await axios.post("/api/portal/generate-link", {
        orderId: orderDetails.id,
      });
      setPortalLinkUrl((res.data as { url: string }).url);
      toast.success("Portal link generated");
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to generate portal link"));
    } finally {
      setPortalLinkLoading(false);
    }
  }, [orderDetails]);

  // GAP-12: the route says whether it went, or why not (lib/sms/consent.ts).
  const handleTextPortalLink = useCallback(async () => {
    if (!orderDetails) return;
    setTextingLink(true);
    try {
      const res = await axios.post<{ status: string; to: string }>("/api/portal/text-link", {
        orderId: orderDetails.id,
      });
      // Accepted isn't delivered: the panel below shows when it arrives.
      toast.success(
        res.data.status === "PENDING"
          ? `Queued to text ${res.data.to}.`
          : `Link handed to the carrier for ${res.data.to}.`,
      );
      setMessagesVersion((v) => v + 1);
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Couldn't text the link."));
    } finally {
      setTextingLink(false);
    }
  }, [orderDetails]);

  const handleCopyPortalLink = useCallback(async () => {
    if (!portalLinkUrl) return;
    try {
      await navigator.clipboard.writeText(portalLinkUrl);
      setPortalLinkCopied(true);
      setTimeout(() => setPortalLinkCopied(false), 2000);
    } catch {
      toast.error("Failed to copy link");
    }
  }, [portalLinkUrl]);

  const handleVoidPayment = useCallback(
    async (payment: OrderPayment) => {
      if (!orderDetails) return;
      // A payment waiting on a card reader is not a link: voiding it clears the
      // reader, and a card that has already gone through is recorded instead.
      const amount = formatCurrency(payment.paymentAmount);
      const question = payment.onCardReader
        ? `Cancel the ${amount} card payment waiting on the card reader? If the card has ` +
          `already gone through, the payment is recorded and can't be cancelled here.`
        : `Void the pending ${amount} payment from ` +
          `${format(parseLocalDate(payment.paymentDate), "PPP")}? The customer will need a new ` +
          `payment link if they still owe this amount.`;
      if (!confirm(question)) return;
      try {
        await axios.post(
          `/api/sales/orders/${encodeURIComponent(String(id))}/payments/${payment.id}/void`,
          {
            reason: payment.onCardReader
              ? "Cancelled from the order while waiting on the card reader"
              : "Voided from order detail (stuck pending checkout)",
          },
        );
        toast.success(payment.onCardReader ? "Card payment cancelled" : "Payment voided");
        fetchOrder();
      } catch (err: unknown) {
        toast.error(getErrorMessage(err, "Failed to void payment"));
        // Refused because it changed meanwhile (the card went through): show what it is now.
        fetchOrder();
      }
    },
    [orderDetails, id, formatCurrency, fetchOrder],
  );

  const handleConveyanceChange = async (newMethod: string) => {
    if (!orderDetails) return;
    try {
      await axios.put(`/api/sales/orders/${encodeURIComponent(String(id))}`, {
        deliveryMethod: newMethod,
      });
      setOrderDetails({ ...orderDetails, deliveryMethod: newMethod });
      toast.success(`Conveyance updated to ${DELIVERY_METHOD_LABELS[newMethod] || newMethod}`);
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, "Failed to update conveyance"));
    }
  };

  if (loading) {
    return <p>Loading order details...</p>;
  }

  if (!orderDetails) {
    return <p>Order not found.</p>;
  }

  const activeItems = orderDetails.lineItems.filter((i) => isCountedLine(i.lineItemStatus));
  const totalSales = activeItems.reduce((acc, item) => acc + (Number(item.netPrice) || 0), 0);
  // Excludes VOIDED/FAILED/PENDING and signs refunds, mirroring
  // paymentBalance.computeBalance (see @/lib/paymentBalance for why this
  // used to just sum every row with no filter at all, which double-counted
  // VOIDED/FAILED payments and treated an unconfirmed PENDING checkout as
  // money already in hand).
  const totalPaid = computeTotalPaid(orderDetails.payments);
  const totalTax = activeItems.reduce((acc, item) => acc + (Number(item.vatAmount) || 0), 0);
  const balanceDue = totalSales + totalTax - totalPaid;
  const isQuote = orderDetails.status === "QUOTE";
  const isEditable = orderDetails.status === "QUOTE" || orderDetails.status === "ORDER";

  return (
    <div className="max-w-4xl mx-auto mt-8 font-serif">
      <div className="flex flex-wrap justify-between items-start gap-4 mb-6">
        <div>
          <div className="flex items-center gap-3 mb-1">
            <h1 className="text-2xl font-bold text-brand-blue">{orderDetails.orderno}</h1>
            <span
              className={`px-2.5 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[orderDetails.status] || "bg-gray-100 text-gray-800"}`}
            >
              {STATUS_LABELS[orderDetails.status] || orderDetails.status}
            </span>
          </div>
          <p className="text-sm text-brand-gray">
            {format(parseLocalDate(orderDetails.orderDate), "PPP")}
          </p>
          <div className="flex gap-1.5 mt-2">
            {(orderDetails.status === "CANCELLED"
              ? ["CANCELLED"]
              : ["QUOTE", "ORDER", "FULFILLED"]
            ).map((s) => (
              <button
                key={s}
                disabled={orderDetails.status === s || statusUpdating}
                onClick={() => handleStatusChange(s)}
                className={`px-2.5 py-1 text-xs rounded border transition ${
                  orderDetails.status === s
                    ? "bg-brand-blue text-white border-brand-blue cursor-default"
                    : "bg-white text-brand-gray border-brand-gray/30 hover:border-brand-blue disabled:opacity-40"
                }`}
              >
                {STATUS_LABELS[s]}
              </button>
            ))}
          </div>
          <OrderFlagsPanel
            orderId={orderDetails.id}
            flags={orderDetails.flags ?? []}
            onChanged={(flags) => setOrderDetails({ ...orderDetails, flags })}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              globalThis.open(`/print/receipt/${id}`, "_blank", "width=350,height=600")
            }
          >
            <Printer className="w-3.5 h-3.5 mr-1" />
            Receipt
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              globalThis.open(`/print/invoice/${id}`, "_blank", "width=800,height=1100")
            }
          >
            <FileText className="w-3.5 h-3.5 mr-1" />
            Invoice
          </Button>
          <Button variant="outline" size="sm" onClick={handleDuplicate} disabled={duplicating}>
            <Copy className="w-3.5 h-3.5 mr-1" />
            {duplicating ? "Copying..." : "Duplicate"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setShowChangeLog(!showChangeLog);
              if (!showChangeLog) fetchChangeLog();
            }}
          >
            <Clock className="w-3.5 h-3.5 mr-1" />
            History
          </Button>
          {canUndoHandover && orderDetails.deliveredAt && (
            <UndoHandoverButton
              orderId={orderDetails.id}
              orderno={orderDetails.orderno}
              deliveredAt={orderDetails.deliveredAt}
              onUndone={fetchOrder}
            />
          )}
          {orderDetails.status !== "CANCELLED" && !orderDetails.deliveredAt && (
            <Button variant="secondary" size="sm" onClick={() => setShowCancelOrder(true)}>
              {isQuote ? "Cancel quote" : "Cancel order"}
            </Button>
          )}
          {canDeleteQuote && isQuote && orderDetails.payments.length === 0 && (
            <Button variant="secondary" size="sm" onClick={handleDeleteOrder}>
              Delete
            </Button>
          )}
          <Link href="/app/sales/orders">
            <Button variant="outline" size="sm">
              Back
            </Button>
          </Link>
        </div>
      </div>

      {/* Change Log Panel */}
      {showChangeLog && (
        <div className="bg-white p-6 rounded-lg shadow-md mb-6">
          <h2 className="text-xl font-semibold mb-3">Change History</h2>
          {changeLog.length === 0 ? (
            <p className="text-sm text-brand-gray">No changes recorded yet.</p>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {changeLog.map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-start gap-3 text-sm border-b border-brand-gray/10 pb-2"
                >
                  <div className="text-xs text-brand-gray whitespace-nowrap pt-0.5">
                    {format(new Date(entry.created), "MMM d, h:mm a")}
                  </div>
                  <div className="flex-1">
                    <span className="font-medium">{orderChangeLabel(entry.changeType)}</span>
                    {entry.previousValue && entry.newValue && (
                      <span className="text-brand-gray">
                        {" "}
                        {entry.previousValue} &rarr; {entry.newValue}
                      </span>
                    )}
                    {!entry.previousValue && entry.newValue && (
                      <span className="text-brand-gray"> {entry.newValue}</span>
                    )}
                    {entry.previousValue && !entry.newValue && (
                      <span className="text-brand-gray"> {entry.previousValue}</span>
                    )}
                    {entry.reason && (
                      <span className="text-brand-gray italic"> — {entry.reason}</span>
                    )}
                  </div>
                  <div className="text-xs text-brand-gray whitespace-nowrap">
                    {entry.changedBy?.split("@")[0]}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Order Summary */}
      <div className="bg-white p-6 rounded-lg shadow-md mb-6">
        <h2 className="text-xl font-semibold mb-3">Summary</h2>
        <div className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <CustomerField
              customer={orderDetails.customer}
              orderId={orderDetails.id}
              onLinked={fetchOrder}
            />
            <div className="flex items-center gap-2">
              <p>
                <strong>Salesperson:</strong>{" "}
                {orderDetails.salesPerson?.displayName || orderDetails.salesperson || "N/A"}
                {orderDetails.splitWith && (
                  <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">
                    {splitLabel(orderDetails.splitPercent)} with{" "}
                    {orderDetails.splitWith.displayName}
                  </span>
                )}
              </p>
              {canReassign && (
                <button
                  onClick={openSalespersonModal}
                  className="p-1 text-brand-gray hover:text-brand-blue transition"
                  title="Change salesperson"
                >
                  <UserCog className="w-4 h-4" />
                </button>
              )}
            </div>
            <p>
              <strong>Store:</strong> {orderDetails.storeLocation}
            </p>
            <div className="flex items-center gap-2">
              <strong>Conveyance:</strong>
              {isEditable ? (
                <select
                  aria-label="Conveyance method"
                  value={orderDetails.deliveryMethod || ""}
                  onChange={(e) => handleConveyanceChange(e.target.value)}
                  className="border border-brand-gray/30 rounded px-2 py-1 text-sm"
                >
                  <option value="">Not set</option>
                  {Object.entries(DELIVERY_METHOD_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              ) : (
                <span>
                  {orderDetails.deliveryMethod
                    ? DELIVERY_METHOD_LABELS[orderDetails.deliveryMethod] ||
                      orderDetails.deliveryMethod
                    : "Not set"}
                </span>
              )}
            </div>
            <DeliveryFeePanel
              orderId={orderDetails.id}
              deliveryMethod={orderDetails.deliveryMethod}
              editable={isEditable}
              linesKey={orderDetails.lineItems
                .map((l) => `${l.id}:${l.orderedQuantity}:${l.lineItemStatus}`)
                .join(",")}
              formatCurrency={formatCurrency}
              onChanged={fetchOrder}
            />
            {orderDetails.orderNotes && (
              <p>
                <strong>Notes:</strong> {orderDetails.orderNotes}
              </p>
            )}
          </div>
          <div>
            <p>
              <strong>Total Sales:</strong> {formatCurrency(totalSales)}
            </p>
            <p>
              <strong>Total Tax:</strong> {formatCurrency(totalTax)}
            </p>
            <p>
              <strong>Total Paid:</strong> {formatCurrency(totalPaid)}
            </p>
            <p>
              <strong>Balance Due:</strong> {formatCurrency(balanceDue)}
            </p>
            {orderDetails.customer && balanceDue > 0 && (
              <ApplyStoreCredit
                orderId={orderDetails.id}
                customerId={orderDetails.customer.id}
                balanceDue={balanceDue}
                formatCurrency={formatCurrency}
                onApplied={fetchOrder}
              />
            )}
            {canTakeAtRegister && balanceDue > 0 && orderDetails.status !== "CANCELLED" && (
              <div className="mt-4 border-t border-brand-gray/20 pt-3">
                <Button
                  size="sm"
                  onClick={() => router.push(`/app/sales/pos?order=${orderDetails.id}`)}
                >
                  Take payment at the register
                </Button>
                <p className="text-xs text-brand-gray mt-1">
                  Cash, a check, a gift card, or a card on the register&apos;s reader.
                </p>
              </div>
            )}
            {canSendPaymentLink && balanceDue > 0 && (
              <div className="mt-4 border-t border-brand-gray/20 pt-3">
                <p className="text-xs text-brand-gray mb-2">Payment Request</p>
                <div className="flex items-center gap-2 mb-2">
                  {(["full", "50", "custom"] as const).map((mode) => (
                    <button
                      key={mode}
                      onClick={() => setDepositMode(mode)}
                      className={`px-2.5 py-1 text-xs rounded border transition ${
                        depositMode === mode
                          ? "bg-brand-blue text-white border-brand-blue"
                          : "bg-white text-brand-gray border-brand-gray/30 hover:border-brand-blue"
                      }`}
                    >
                      {DEPOSIT_MODE_LABELS[mode]}
                    </button>
                  ))}
                  {depositMode === "custom" && (
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={customAmount}
                      onChange={(e) => setCustomAmount(e.target.value)}
                      placeholder="Amount"
                      aria-label="Custom payment amount"
                      className="w-24 text-xs border border-brand-gray/30 rounded px-2 py-1"
                    />
                  )}
                  {depositMode === "50" && (
                    <span className="text-xs text-brand-gray">
                      {formatCurrency(Math.ceil(balanceDue * 0.5))}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Button size="sm" onClick={handleSendPaymentLink} disabled={paymentLinkLoading}>
                    {paymentLinkLoading ? "Creating..." : "Create Payment Link"}
                  </Button>
                  {paymentLinkUrl && (
                    <>
                      <input
                        type="text"
                        readOnly
                        value={paymentLinkUrl}
                        aria-label="Payment link"
                        className="flex-1 text-xs border border-brand-gray/30 rounded px-2 py-1 bg-brand-linen truncate"
                      />
                      <Button size="sm" variant="outline" onClick={handleCopyLink}>
                        {copied ? "Copied!" : "Copy"}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Customer Portal Link (test mode), on the key its two routes require */}
      {canPortalLink && (
        <div className="bg-white p-6 rounded-lg shadow-md mb-6">
          <h2 className="text-xl font-semibold mb-3">Customer Portal (Test Mode)</h2>
          <p className="text-xs text-brand-gray mb-3">
            Generate a shareable link for the customer to view their order and make payments, or
            text it to them. A link expires after the time set in Settings › Links sent to
            customers.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={handleGeneratePortalLink} disabled={portalLinkLoading}>
              {portalLinkLoading ? "Generating..." : "Generate Portal Link"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={handleTextPortalLink}
              disabled={textingLink}
            >
              {textingLink ? "Texting..." : "Text the link"}
            </Button>
            {portalLinkUrl && (
              <>
                <input
                  type="text"
                  readOnly
                  value={portalLinkUrl}
                  aria-label="Customer portal link"
                  className="flex-1 text-xs border border-brand-gray/30 rounded px-2 py-1 bg-brand-linen truncate"
                />
                <Button size="sm" variant="outline" onClick={handleCopyPortalLink}>
                  {portalLinkCopied ? "Copied!" : "Copy"}
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Line Items */}
      <div className="bg-white p-6 rounded-lg shadow-md mb-6">
        <div className="flex justify-between items-center mb-3">
          <div>
            <h2 className="text-xl font-semibold">Line Items</h2>
            {isQuote && (
              <p className="text-xs text-brand-gray">
                A quote keeps only the floor stock it holds off sale. Everything is committed once
                it is paid.
              </p>
            )}
          </div>
          {isEditable && canAddLine && !addingLine && (
            <Button size="sm" variant="outline" onClick={() => setAddingLine(true)}>
              <Plus className="w-3.5 h-3.5 mr-1" />
              Add Item
            </Button>
          )}
        </div>
        {isEditable && canAddLine && addingLine && (
          <AddLineItem
            orderId={orderDetails.id}
            tradeTier={orderDetails.customer?.tradeTier ?? null}
            formatCurrency={formatCurrency}
            onClose={() => setAddingLine(false)}
            onAdded={() => {
              setAddingLine(false);
              fetchOrder();
            }}
          />
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-brand-linen text-brand-black">
              <tr>
                <th className="p-2 border-b">Item</th>
                <th className="p-2 border-b text-right whitespace-nowrap">Qty</th>
                <th className="p-2 border-b text-right whitespace-nowrap">Net Price</th>
                <th className="p-2 border-b text-right whitespace-nowrap">Tax</th>
                <th className="p-2 border-b text-center whitespace-nowrap">Status</th>
                {isEditable && <th className="p-2 border-b whitespace-nowrap">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {orderDetails.lineItems.map((item) => {
                const isInactive = !isCountedLine(item.lineItemStatus);
                const replacedByLineNumber = item.replacedByLineItemId
                  ? orderDetails.lineItems.find((l) => l.id === item.replacedByLineItemId)
                      ?.lineNumber
                  : undefined;
                return (
                  <tr
                    key={item.id}
                    className={`${isInactive ? "opacity-50" : ""} odd:bg-white even:bg-brand-stripe`}
                  >
                    <td className="p-2 border-b">
                      <div className="min-w-0">
                        <span className={`font-medium ${isInactive ? "line-through" : ""}`}>
                          {item.partNo || item.productName}
                        </span>
                        {item.partNo && item.productName && (
                          <p className="text-xs text-brand-gray" title={item.productName}>
                            {item.productName}
                          </p>
                        )}
                        {item.selectedGrade && (
                          <span className="text-xs text-brand-gray ml-1">
                            ({item.selectedGrade})
                          </span>
                        )}
                        {(orderDetails.status === "ORDER" || orderDetails.status === "FULFILLED") &&
                          !isInactive &&
                          item.id !== orderDetails.deliveryFeeLineItemId && (
                            <button
                              type="button"
                              onClick={() => printSoldTag(orderDetails.id, item.id)}
                              className="block text-xs text-brand-gray underline hover:text-brand-black"
                            >
                              Sold tag
                            </button>
                          )}
                        {item.cancelReason && (
                          <p className="text-xs text-red-600 mt-0.5">{item.cancelReason}</p>
                        )}
                        {item.replacedByLineItemId && (
                          <p className="text-xs text-purple-600 mt-0.5">
                            Replaced by line #{replacedByLineNumber || "?"}
                          </p>
                        )}
                        {item.id !== orderDetails.deliveryFeeLineItemId && (
                          <LineNote
                            orderId={orderDetails.id}
                            line={{
                              id: item.id,
                              name: item.productName || item.partNo || "this line",
                              notes: item.notes ?? null,
                            }}
                            editable={!isInactive}
                            onChanged={fetchOrder}
                          />
                        )}
                        {isQuote && item.holdable && (
                          <QuoteLineHold
                            orderId={orderDetails.id}
                            line={{
                              id: item.id,
                              name: item.productName || item.partNo || "this line",
                              holdUntil: item.holdUntil ?? null,
                            }}
                            policy={holdPolicy}
                            onChanged={fetchOrder}
                          />
                        )}
                      </div>
                    </td>
                    <td className="p-2 border-b text-right">{item.orderedQuantity}</td>
                    <td className="p-2 border-b text-right">
                      {isInactive ? (
                        <span className="line-through">{formatCurrency(item.netPrice)}</span>
                      ) : (
                        formatCurrency(item.netPrice)
                      )}
                      <LineSaving item={item} formatCurrency={formatCurrency} />
                    </td>
                    <td className="p-2 border-b text-right">
                      {item.vatAmount ? formatCurrency(item.vatAmount) : "—"}
                    </td>
                    <td className="p-2 border-b text-center">
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-medium ${LINE_STATUS_COLORS[item.lineItemStatus] || "bg-gray-100 text-gray-800"}`}
                      >
                        {LINE_STATUS_LABELS[item.lineItemStatus] || item.lineItemStatus}
                      </span>
                    </td>
                    {isEditable && (
                      <td className="p-2 border-b">
                        {item.lineItemStatus === "ACTIVE" &&
                          item.id === orderDetails.deliveryFeeLineItemId && (
                            <span className="text-xs text-brand-gray">Set under Summary</span>
                          )}
                        {item.lineItemStatus === "ACTIVE" &&
                          item.id !== orderDetails.deliveryFeeLineItemId && (
                            <div className="flex gap-1">
                              {isQuote && (
                                <button
                                  onClick={() => handleRemoveLineItem(item)}
                                  className="p-1 text-brand-gray hover:text-red-600 transition"
                                  title="Remove from quote"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              )}
                              <button
                                onClick={() => {
                                  setCancelModalItem(item);
                                  setCancelReason("");
                                }}
                                className="p-1 text-brand-gray hover:text-red-600 transition"
                                title="Cancel item"
                              >
                                <X className="w-4 h-4" />
                              </button>
                              <button
                                onClick={() => {
                                  setReplaceModalItem(item);
                                  setReplacementName("");
                                  setReplacementPartNo(item.partNo || "");
                                  setReplacementGrade(item.selectedGrade || "");
                                  setReplaceReason("");
                                }}
                                className="p-1 text-brand-gray hover:text-blue-600 transition"
                                title="Replace item"
                              >
                                <RefreshCw className="w-4 h-4" />
                              </button>
                            </div>
                          )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="font-semibold bg-brand-linen">
                <td className="p-2" colSpan={2}>
                  Totals (active items)
                </td>
                <td className="p-2 text-right">{formatCurrency(totalSales)}</td>
                <td className="p-2 text-right">{formatCurrency(totalTax)}</td>
                <td className="p-2" colSpan={isEditable ? 2 : 1} />
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      <OrderDisclaimersPanel
        orderId={orderDetails.id}
        status={orderDetails.status}
        disclaimers={orderDetails.disclaimers ?? []}
        onChanged={(disclaimers) => setOrderDetails({ ...orderDetails, disclaimers })}
      />

      <CustomerMessagesPanel key={messagesVersion} orderId={orderDetails.id} />

      {/* Invoices */}
      <div className="bg-white p-6 rounded-lg shadow-md mb-6">
        <h2 className="text-xl font-semibold mb-3">Invoices</h2>
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm whitespace-nowrap">
            <thead className="bg-brand-linen text-brand-black">
              <tr>
                <th className="p-2 border-b">Invoice No</th>
                <th className="p-2 border-b">Date</th>
                <th className="p-2 border-b text-right">Tax</th>
                <th className="p-2 border-b">Delivered Items</th>
              </tr>
            </thead>
            <tbody>
              {orderDetails.invoices.map((invoice) => (
                <tr key={invoice.id} className="odd:bg-white even:bg-brand-stripe">
                  <td className="p-2 border-b">{invoice.invoiceNo}</td>
                  <td className="p-2 border-b">
                    {format(parseLocalDate(invoice.invoiceDate), "PPP")}
                  </td>
                  <td className="p-2 border-b text-right">{formatCurrency(invoice.taxAmount)}</td>
                  <td className="p-2 border-b">
                    {invoice.lineItems
                      .map((li) => `${li.deliveredQuantity} x ${li.orderLineItem.partNo}`)
                      .join(", ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Payments */}
      <div className="bg-white p-6 rounded-lg shadow-md">
        <h2 className="text-xl font-semibold mb-3">Payments</h2>
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm whitespace-nowrap">
            <thead className="bg-brand-linen text-brand-black">
              <tr>
                <th className="p-2 border-b">Date</th>
                <th className="p-2 border-b">Type</th>
                <th className="p-2 border-b">Status</th>
                <th className="p-2 border-b text-right">Amount</th>
                <th className="p-2 border-b" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {orderDetails.payments.map((payment) => (
                <tr key={payment.id} className="odd:bg-white even:bg-brand-stripe">
                  <td className="p-2 border-b">
                    {format(parseLocalDate(payment.paymentDate), "PPP")}
                  </td>
                  <td className="p-2 border-b">{payment.paymentType}</td>
                  <td className="p-2 border-b">{payment.status || "—"}</td>
                  <td className="p-2 border-b text-right">
                    {/* A refund is money back: shown negative whichever way it was stored. */}
                    {formatCurrency(signedPaymentAmount(payment))}
                  </td>
                  <td className="p-2 border-b text-right">
                    <PaymentActions
                      orderId={orderDetails.id}
                      payment={payment}
                      canVoid={canVoidPayment}
                      canRefund={canRefundPayment}
                      onVoid={() => handleVoidPayment(payment)}
                      formatCurrency={formatCurrency}
                      onRefunded={fetchOrder}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Cancel Line Item Modal */}
      {showCancelOrder && (
        <CancelOrderModal
          orderId={String(id)}
          orderno={orderDetails.orderno}
          isQuote={isQuote}
          formatCurrency={formatCurrency}
          onClose={() => setShowCancelOrder(false)}
          onCancelled={() => {
            setShowCancelOrder(false);
            fetchOrder();
          }}
        />
      )}

      {cancelModalItem && (
        <Modal
          title={`Cancel: ${cancelModalItem.productName}`}
          onClose={() => {
            setCancelModalItem(null);
            setLineOverpaid(null);
          }}
          onSave={handleCancelLineItem}
          saveLabel="Cancel Item"
        >
          <p className="text-sm text-brand-gray mb-3">
            This will mark the item as cancelled. It will remain on the order for record-keeping but
            won&apos;t count toward totals.
          </p>
          <label htmlFor="cancel-reason" className="block text-sm font-medium mb-1">
            Reason for cancellation
          </label>
          <select
            id="cancel-reason"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            className="w-full border border-brand-gray/30 rounded px-3 py-2.5 text-sm mb-2"
          >
            <option value="">Select a reason...</option>
            <option value="Customer changed mind">Customer changed mind</option>
            <option value="Fabric/finish discontinued">Fabric/finish discontinued</option>
            <option value="Fabric/finish out of stock">Fabric/finish out of stock</option>
            <option value="Vendor unable to produce">Vendor unable to produce</option>
            <option value="Price change unacceptable">Price change unacceptable</option>
            <option value="Duplicate entry">Duplicate entry</option>
            <option value="Other">Other</option>
          </select>
          {cancelReason === "Other" && (
            <input
              type="text"
              placeholder="Specify reason..."
              value=""
              onChange={(e) => setCancelReason(e.target.value)}
              aria-label="Specify cancellation reason"
              className="w-full border border-brand-gray/30 rounded px-3 py-2.5 text-sm"
            />
          )}
          {cancelModalItem.purchaseOrders
            .filter((po) => poStanding(po.status) === "ACKNOWLEDGED")
            .slice(0, 1)
            .map((po) => (
              <fieldset key={po.poNumber} className="mt-3 space-y-2">
                <legend className="text-sm font-medium">
                  {po.vendor} has acknowledged {po.poNumber}. What happens to this line on it?
                </legend>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="radio"
                    name="line-po-decision"
                    className="mt-1"
                    checked={linePoDecision === "VENDOR_AGREED"}
                    onChange={() => setLinePoDecision("VENDOR_AGREED")}
                  />
                  <span>They agreed to cancel it, so take it off the PO</span>
                </label>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="radio"
                    name="line-po-decision"
                    className="mt-1"
                    checked={linePoDecision === "KEEP_THE_PIECE"}
                    onChange={() => setLinePoDecision("KEEP_THE_PIECE")}
                  />
                  <span>Keep the piece: it arrives as stock to sell off the floor</span>
                </label>
              </fieldset>
            ))}
          {lineOverpaid && (
            <SettleOverpayment
              overpaid={lineOverpaid}
              refundTo={lineRefundTo}
              onChange={setLineRefundTo}
            />
          )}
        </Modal>
      )}

      {/* Salesperson Modal */}
      {/* GAP-07: flags set to warn whoever opens the order. */}
      {openAlerts.length > 0 && (
        <Modal
          title={`${orderDetails.orderno} is flagged`}
          onClose={() => setOpenAlerts([])}
          onSave={() => setOpenAlerts([])}
          saveLabel="Got it"
        >
          <div className="flex flex-wrap gap-2">
            {openAlerts.map((flag) => (
              <OrderFlagChip key={flag.id} flag={flag} />
            ))}
          </div>
        </Modal>
      )}

      {showSalespersonModal && (
        <Modal
          title="Change Salesperson"
          onClose={() => setShowSalespersonModal(false)}
          onSave={handleSaveSalesperson}
          saving={salespersonSaving}
          saveLabel="Save"
        >
          <label htmlFor="edit-salesperson" className="block text-sm font-medium mb-1">
            Primary Salesperson
          </label>
          <select
            id="edit-salesperson"
            value={editSalesPersonId ?? ""}
            onChange={(e) => {
              const val = e.target.value ? Number.parseInt(e.target.value) : null;
              setEditSalesPersonId(val);
              if (val !== null && editSplitWithId === val) {
                setEditSplitWithId(null);
              }
            }}
            className="w-full border border-brand-gray/30 rounded px-3 py-2.5 text-sm mb-4"
          >
            <option value="">-- Select --</option>
            {staffList.map((s) => (
              <option key={s.id} value={s.id}>
                {s.displayName}
              </option>
            ))}
          </select>

          <label htmlFor="edit-split-with" className="block text-sm font-medium mb-1">
            Split With (optional)
          </label>
          <select
            id="edit-split-with"
            value={editSplitWithId ?? ""}
            onChange={(e) =>
              setEditSplitWithId(e.target.value ? Number.parseInt(e.target.value) : null)
            }
            className="w-full border border-brand-gray/30 rounded px-3 py-2.5 text-sm mb-2"
          >
            <option value="">-- None --</option>
            {staffList
              .filter((s) => s.id !== editSalesPersonId)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.displayName}
                </option>
              ))}
          </select>

          {editSplitWithId && (
            <>
              <label htmlFor="edit-split-percent" className="block text-sm font-medium mb-1">
                Salesperson&apos;s share (%)
              </label>
              <input
                id="edit-split-percent"
                type="number"
                min={SPLIT_PERCENT_MIN}
                max={SPLIT_PERCENT_MAX}
                step={1}
                value={editSplitPercent}
                placeholder="Store default"
                onChange={(e) => setEditSplitPercent(e.target.value)}
                className="w-32 border border-brand-gray/30 rounded px-3 py-2 text-sm mb-2"
              />
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2 mt-2">
                {splitCreditNote(editSplitPercent)}
              </p>
            </>
          )}
        </Modal>
      )}

      {/* Replace Line Item Modal */}
      {replaceModalItem && (
        <Modal
          title={`Replace: ${replaceModalItem.productName}`}
          onClose={() => {
            setReplaceModalItem(null);
            setLineOverpaid(null);
          }}
          onSave={handleReplaceLineItem}
          saveLabel="Replace Item"
        >
          <p className="text-sm text-brand-gray mb-3">
            The original item will be marked as &quot;Replaced&quot; and a new line item will be
            created with the same quantity and price.
          </p>
          <label htmlFor="replace-reason" className="block text-sm font-medium mb-1">
            Reason
          </label>
          <select
            id="replace-reason"
            value={replaceReason}
            onChange={(e) => setReplaceReason(e.target.value)}
            className="w-full border border-brand-gray/30 rounded px-3 py-2.5 text-sm mb-3"
          >
            <option value="">Select a reason...</option>
            <option value="Fabric out of stock">Fabric out of stock</option>
            <option value="Customer reselection">Customer reselection</option>
            <option value="Vendor substitution">Vendor substitution</option>
            <option value="Other">Other</option>
          </select>
          <label htmlFor="replacement-name" className="block text-sm font-medium mb-1">
            Replacement Product Name
          </label>
          <input
            id="replacement-name"
            type="text"
            value={replacementName}
            onChange={(e) => setReplacementName(e.target.value)}
            className="w-full border border-brand-gray/30 rounded px-3 py-2.5 text-sm mb-3"
            placeholder="e.g., Same frame, new fabric"
          />
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="replacement-partno" className="block text-sm font-medium mb-1">
                Part # (optional)
              </label>
              <input
                id="replacement-partno"
                type="text"
                value={replacementPartNo}
                onChange={(e) => setReplacementPartNo(e.target.value)}
                className="w-full border border-brand-gray/30 rounded px-3 py-2.5 text-sm"
              />
            </div>
            <div>
              <label htmlFor="replacement-grade" className="block text-sm font-medium mb-1">
                Grade (optional)
              </label>
              <input
                id="replacement-grade"
                type="text"
                value={replacementGrade}
                onChange={(e) => setReplacementGrade(e.target.value)}
                className="w-full border border-brand-gray/30 rounded px-3 py-2.5 text-sm"
              />
            </div>
          </div>
          {lineOverpaid && (
            <SettleOverpayment
              overpaid={lineOverpaid}
              refundTo={lineRefundTo}
              onChange={setLineRefundTo}
            />
          )}
        </Modal>
      )}
    </div>
  );
}

/** A line sold below its list price: what it listed at and what was saved (GAP-06). */
function LineSaving({
  item,
  formatCurrency,
}: Readonly<{ item: LineItem; formatCurrency: (n: number) => string }>) {
  const saved = lineSaving({
    listUnit: item.listPrice ?? null,
    quantity: item.orderedQuantity,
    netPrice: item.netPrice,
  });
  if (!(saved > 0) || item.listPrice == null) return null;
  return (
    <p className="text-xs text-green-700">
      List {formatCurrency(item.listPrice * item.orderedQuantity)} · saved {formatCurrency(saved)}
      {item.tradeDiscountPercent != null && ` · ${tradeLabel(item.tradeDiscountPercent)}`}
    </p>
  );
}

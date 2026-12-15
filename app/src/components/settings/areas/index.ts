// /app/src/components/settings/areas/index.ts
//
// The form of each Settings area that is edited on the shared settings page
// (lib/settings/settingsAreas.ts). __tests__/settingsAreas.test.ts checks that
// every such area has one, and nothing else does.

import { BrandingForm, GeneralForm, NumberingForm, RegionForm } from "./BusinessAreas";
import {
  DiscountsForm,
  PricingForm,
  QuoteHoldsForm,
  SalesTaxForm,
  SalesWithNoPaymentForm,
  SplitSalesForm,
  TillCountsForm,
} from "./SalesAreas";
import {
  ClientInfoForm,
  CustomerLinksForm,
  FollowUpsForm,
  OnlineBookingForm,
} from "./CustomerAreas";
import { CostCodeForm, EdiForm, LandedCostForm, LowStockForm } from "./StockAreas";
import { ModulesForm, SignOutForm } from "./StaffAndSystemAreas";
import type { AreaFormEntry } from "./types";

export const AREA_FORMS: Readonly<Record<string, AreaFormEntry>> = {
  general: { Form: GeneralForm },
  branding: { Form: BrandingForm, savedMessage: "Saved. Reload a page to see new colours." },
  region: { Form: RegionForm },
  numbering: { Form: NumberingForm },
  "sales-tax": { Form: SalesTaxForm },
  "sales-with-no-payment": { Form: SalesWithNoPaymentForm },
  "quote-holds": { Form: QuoteHoldsForm },
  discounts: { Form: DiscountsForm },
  pricing: { Form: PricingForm },
  "split-sales": { Form: SplitSalesForm },
  "till-counts": { Form: TillCountsForm },
  "follow-ups": { Form: FollowUpsForm },
  "client-info": { Form: ClientInfoForm },
  "customer-links": { Form: CustomerLinksForm },
  "online-booking": { Form: OnlineBookingForm },
  "low-stock": { Form: LowStockForm },
  "landed-cost": { Form: LandedCostForm },
  "cost-code": { Form: CostCodeForm },
  edi: { Form: EdiForm },
  "sign-out": { Form: SignOutForm },
  modules: { Form: ModulesForm, savedMessage: "Saved. Menus change when a page is reloaded." },
};

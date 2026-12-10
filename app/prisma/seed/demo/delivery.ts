// /app/prisma/seed/demo/delivery.ts
//
// Fulfilment: how a sold thing gets from the warehouse into a customer's house.
//
// This is the tranche a demo notices first, because Delivery is a top-level nav
// section and every screen under it rendered empty on a fresh clone. Worse than
// empty: the dispatch board, the run sheet and the pick list all LOOK like
// features until you click them, so an empty fulfilment module reads as a
// missing one.
//
// What is seeded and why each piece has to exist:
//
//   ZONES + ZIPS  -- delivery pricing is per-zone, and a zone with no zip codes
//     can never be resolved from a customer address. Seeding zones alone would
//     leave the lookup that matters untested and the fee always $0. One zone is
//     deliberately third-party (`isThirdParty`, `carrierName`): a store that
//     ships some deliveries via a carrier is the normal case, and code paths
//     branching on it are otherwise unexercised.
//
//   TAX DISTRICT ZIPS -- the same address-to-geography lookup on the tax side.
//     TaxRule already models banded rates; without zips nothing resolves a
//     district from an address and every order falls back to the store default.
//
//   VEHICLES + INSTALLERS -- a run needs a truck and a stop may need a fitter.
//     Installers include an in-house one (`company: null`) and a third-party
//     contractor, because that null IS the distinction the UI draws.
//
//   PRINTERS -- warehouse tag printers. Small, but Admin -> Setup -> Printers
//     is a real screen and an empty one suggests tag printing does not exist.
//
//   APPOINTMENTS -> RUNS -> STOPS -- the actual chain. A DeliveryStop is unique
//     per ServiceAppointment, so appointments must come first. Runs are seeded
//     across three states (COMPLETED on the last delivery day, IN_PROGRESS today, PLANNING
//     tomorrow) because a board that can only show one state cannot demonstrate
//     that it is a board.
//
//   PICK LISTS -- what the warehouse actually walks with, tied to the run. Items
//     carry from/to stock locations, since a pick list that does not say where
//     to pick from is a piece of paper.
//
// Deliberately NOT here: the money. Delivery fees, order status transitions and
// inventory consumption are owned by salesOrders.ts and inventory.ts; this file
// only ever adds fulfilment records over the orders they already made.

import type { PrismaClient, DeliveryRunStatus, ServiceAppointmentStatus } from "@prisma/client";
import type { Rng } from "./rng";
import { pick, randInt, subRng } from "./rng";
import type { StaffSetup } from "./staff";
import type { StoreSetup } from "./locations";
import { COUNTED_ITEM_LINE } from "@/lib/salesOrderRevenue";

const SEED_ACTOR = "seed:demo";

interface ZoneSpec {
  name: string;
  baseFee: number;
  perPieceFee: number | null;
  zips: string[];
  isThirdParty?: boolean;
  carrierName?: string;
}

// Local, then progressively further out, then a carrier for anything beyond the
// van's range. That shape -- not the specific towns -- is what every furniture
// retailer's zone table looks like.
//
// The ZIPS ARE DERIVED FROM THE CUSTOMERS THAT EXIST, not invented. Zones with
// made-up zip lists look right in the admin screen and then leave every real
// order "Unzoned" on the Delivery Planner, because no customer lives in them --
// which is worse than no zones at all: the feature appears broken rather than
// absent. Banding the actual customer base by zip means every order lands
// somewhere, and the bands still read as distance because US zips are
// allocated geographically.
const ZONE_BANDS: Omit<ZoneSpec, "zips">[] = [
  { name: "Local", baseFee: 79, perPieceFee: 15 },
  { name: "Regional", baseFee: 149, perPieceFee: 25 },
  { name: "Extended", baseFee: 249, perPieceFee: 40 },
  {
    name: "Long Haul (carrier)",
    baseFee: 425,
    perPieceFee: null,
    isThirdParty: true,
    carrierName: "Sunbelt Freight",
  },
];

/** Split the real customer zips into four contiguous distance bands. */
async function zonesFromCustomers(prisma: PrismaClient): Promise<ZoneSpec[]> {
  // `zip` is non-nullable on CustomerAddress, so there is nothing to filter out
  // but blanks (CLAUDE.md rule 51: no naked `not: null` on a column that cannot
  // be null -- and here it would not even compile).
  const rows = await prisma.customerAddress.findMany({
    select: { zip: true },
    distinct: ["zip"],
    orderBy: { zip: "asc" },
  });
  const zips = rows.map((r) => r.zip).filter((z) => z.trim().length > 0);
  if (zips.length === 0) return ZONE_BANDS.map((b) => ({ ...b, zips: [] }));

  const perBand = Math.ceil(zips.length / ZONE_BANDS.length);
  return ZONE_BANDS.map((band, i) => ({
    ...band,
    zips: zips.slice(i * perBand, (i + 1) * perBand),
  }));
}

const INSTALLERS = [
  { name: "In-House Install Crew", company: null, phone: "616-555-0142" },
  { name: "Whitfield Assembly", company: "Whitfield Assembly LLC", phone: "616-555-0188" },
  { name: "Ridgeline Fitters", company: "Ridgeline Fitters Inc", phone: "269-555-0119" },
];

export interface DeliveryResult {
  zonesCreated: number;
  zipsCreated: number;
  taxZipsCreated: number;
  vehiclesCreated: number;
  installersCreated: number;
  printersCreated: number;
  appointmentsCreated: number;
  runsCreated: number;
  stopsCreated: number;
  pickListsCreated: number;
  pickListItemsCreated: number;
}

export async function seedDelivery(
  prisma: PrismaClient,
  rng: Rng,
  staff: StaffSetup,
  stores: StoreSetup[],
  taxDistrictId: number,
  today: Date,
): Promise<DeliveryResult> {
  const dRng = subRng(rng, "delivery");
  const result: DeliveryResult = {
    zonesCreated: 0,
    zipsCreated: 0,
    taxZipsCreated: 0,
    vehiclesCreated: 0,
    installersCreated: 0,
    printersCreated: 0,
    appointmentsCreated: 0,
    runsCreated: 0,
    stopsCreated: 0,
    pickListsCreated: 0,
    pickListItemsCreated: 0,
  };

  // ---- zones and their zip coverage -------------------------------------
  const zones = await zonesFromCustomers(prisma);
  const zoneIds: number[] = [];
  for (const [i, spec] of zones.entries()) {
    const zone = await prisma.deliveryZone.create({
      data: {
        name: spec.name,
        baseFee: spec.baseFee,
        perPieceFee: spec.perPieceFee,
        isThirdParty: spec.isThirdParty ?? false,
        carrierName: spec.carrierName ?? null,
        sortOrder: i,
        createdBy: SEED_ACTOR,
      },
    });
    zoneIds.push(zone.id);
    result.zonesCreated += 1;

    for (const zip of spec.zips) {
      await prisma.deliveryZoneZip.create({
        data: { deliveryZoneId: zone.id, zipCode: zip },
      });
      result.zipsCreated += 1;
    }
  }

  // ---- the same geography, on the tax side ------------------------------
  // Every delivery zip is also a tax zip: an address the store delivers to is
  // an address it has to charge tax for.
  for (const spec of zones) {
    for (const zip of spec.zips) {
      await prisma.taxDistrictZipCode.create({
        data: { districtId: taxDistrictId, zipCode: zip },
      });
      result.taxZipsCreated += 1;
    }
  }

  // ---- trucks -----------------------------------------------------------
  const vehicles = [];
  for (const name of ["Box Truck 1", "Box Truck 2", "Sprinter Van"]) {
    vehicles.push(
      await prisma.vehicle.create({
        data: { name, type: name.includes("Van") ? "VAN" : "BOX_TRUCK", createdBy: SEED_ACTOR },
      }),
    );
    result.vehiclesCreated += 1;
  }

  // ---- installers: one in-house, two contracted -------------------------
  for (const inst of INSTALLERS) {
    await prisma.installer.create({
      data: {
        name: inst.name,
        company: inst.company,
        phone: inst.phone,
        isActive: true,
        createdBy: SEED_ACTOR,
      },
    });
    result.installersCreated += 1;
  }

  // ---- tag printers -----------------------------------------------------
  for (const store of stores) {
    await prisma.printer.create({
      data: {
        name: `${store.name} Warehouse`,
        ipAddress: `10.20.${store.id}.50`,
        tagType: "PRODUCT_TAG",
        location: "Receiving bay",
        store: store.name,
        supportedSizes: ["4x6", "2x4"],
        currentSize: "4x6",
        createdBy: SEED_ACTOR,
      },
    });
    result.printersCreated += 1;
  }

  // ---- appointments, runs, stops, pick lists ----------------------------
  // Three runs, three states. A dispatch board that can only render one state
  // demonstrates nothing about being a board. Each run carries the orders that
  // state is true of:
  //
  //   COMPLETED -- the last delivery day before today, with the orders that
  //                were delivered that day (they carry deliveredAt for it).
  //   IN_PROGRESS -- today, orders booked for delivery whose goods are here.
  //   PLANNING  -- the next delivery, more of the same, then orders in the
  //                warehouse waiting for a slot.
  //
  // Not the forty newest orders for all three: those are mostly floor sales
  // rung in the last few days, so yesterday's "completed" truck would deliver
  // things sold this morning, and today's truck would go out with orders whose
  // goods the vendor has not shipped.
  const orderSelect = {
    id: true,
    customerId: true,
    storeLocation: true,
    deliveredAt: true,
    lineItems: {
      where: { ...COUNTED_ITEM_LINE, productId: { not: null } },
      select: { id: true, productId: true, orderedQuantity: true },
      take: 4,
    },
  };
  const startOfToday = new Date(today);
  startOfToday.setUTCHours(0, 0, 0, 0);

  const recentlyDelivered = await prisma.salesOrder.findMany({
    where: {
      deliveryMethod: "DELIVERY",
      deliveredAt: { not: null, lt: startOfToday },
      lineItems: { some: {} },
    },
    select: orderSelect,
    orderBy: { deliveredAt: "desc" },
    take: 12,
  });
  const lastRunDay = recentlyDelivered[0]?.deliveredAt?.toISOString().slice(0, 10) ?? null;
  const delivered = recentlyDelivered
    .filter((o) => o.deliveredAt?.toISOString().slice(0, 10) === lastRunDay)
    .slice(0, 4);

  const readyToGo = await prisma.salesOrder.findMany({
    where: { deliveredAt: null, dispatchStatus: "SCHEDULED_DELIVERY", lineItems: { some: {} } },
    select: orderSelect,
    orderBy: { orderDate: "asc" },
    take: 8,
  });
  const inWarehouse = await prisma.salesOrder.findMany({
    where: { deliveredAt: null, dispatchStatus: "RECEIVED_IN_WAREHOUSE", lineItems: { some: {} } },
    select: orderSelect,
    orderBy: { orderDate: "asc" },
    take: 4,
  });

  if (delivered.length + readyToGo.length + inWarehouse.length === 0) return result;

  const drivers = staff.warehouseStaff.length > 0 ? staff.warehouseStaff : staff.all;

  // The next delivery day after today: Tuesday to Saturday, as orderPlan.ts
  // books deliveries.
  let nextDeliveryOffset = 1;
  while (
    ![2, 3, 4, 5, 6].includes(
      new Date(startOfToday.getTime() + nextDeliveryOffset * 86_400_000).getUTCDay(),
    )
  ) {
    nextDeliveryOffset += 1;
  }
  const dayOffsetOf = (dayKey: string | null) =>
    dayKey
      ? Math.round((Date.parse(`${dayKey}T00:00:00Z`) - startOfToday.getTime()) / 86_400_000)
      : -1;
  const runPlans: { status: DeliveryRunStatus; dayOffset: number; orders: typeof delivered }[] = [
    { status: "COMPLETED", dayOffset: dayOffsetOf(lastRunDay), orders: delivered },
    { status: "IN_PROGRESS", dayOffset: 0, orders: readyToGo.slice(0, 4) },
    {
      status: "PLANNING",
      dayOffset: nextDeliveryOffset,
      orders: [...readyToGo.slice(4), ...inWarehouse].slice(0, 4),
    },
  ];

  for (const [runIndex, plan] of runPlans.entries()) {
    if (plan.orders.length === 0) continue;

    const runDate = new Date(today);
    runDate.setUTCDate(runDate.getUTCDate() + plan.dayOffset);
    const vehicle = vehicles[runIndex % vehicles.length];
    const driver = drivers.length > 0 ? pick(dRng, drivers) : null;

    const run = await prisma.deliveryRun.create({
      data: {
        runNumber: `RUN-${runDate.toISOString().slice(0, 10).replace(/-/g, "")}-${runIndex + 1}`,
        runDate,
        vehicleId: vehicle.id,
        driverId: driver?.id ?? null,
        status: plan.status,
        departedAt: plan.status === "PLANNING" ? null : runDate,
        completedAt: plan.status === "COMPLETED" ? runDate : null,
        createdBy: SEED_ACTOR,
      },
    });
    result.runsCreated += 1;

    // One pick list per run: what the warehouse walks the floor with.
    const pickList = await prisma.pickList.create({
      data: {
        pickListNumber: `PL-${run.runNumber.slice(4)}`,
        deliveryRunId: run.id,
        status:
          plan.status === "COMPLETED"
            ? "COMPLETED"
            : plan.status === "IN_PROGRESS"
              ? "IN_PROGRESS"
              : "CREATED",
        assignedToId: drivers.length > 0 ? pick(dRng, drivers).id : null,
        createdBy: SEED_ACTOR,
      },
    });
    result.pickListsCreated += 1;

    for (const [stopIndex, order] of plan.orders.entries()) {
      const store = stores.find((s) => s.name === order.storeLocation) ?? stores[0];

      const appointmentStatus: ServiceAppointmentStatus =
        plan.status === "COMPLETED"
          ? "COMPLETED"
          : plan.status === "IN_PROGRESS"
            ? "IN_PROGRESS"
            : "SCHEDULED";

      const appointment = await prisma.serviceAppointment.create({
        data: {
          appointmentNumber: `APPT-${run.runNumber.slice(4)}-${stopIndex + 1}`,
          type: "DELIVERY",
          status: appointmentStatus,
          salesOrderId: order.id,
          customerId: order.customerId,
          storeLocationId: store?.id ?? null,
          deliveryZoneId: zoneIds[randInt(dRng, 0, zoneIds.length - 1)],
          scheduledDate: runDate,
          scheduledTime: `${String(9 + stopIndex * 2).padStart(2, "0")}:00`,
          estimatedDuration: 60,
          completedAt: plan.status === "COMPLETED" ? runDate : null,
          createdBy: SEED_ACTOR,
        },
      });
      result.appointmentsCreated += 1;

      await prisma.deliveryStop.create({
        data: {
          deliveryRunId: run.id,
          serviceAppointmentId: appointment.id,
          stopOrder: stopIndex + 1,
          status:
            plan.status === "COMPLETED"
              ? "COMPLETED"
              : plan.status === "IN_PROGRESS" && stopIndex === 0
                ? "EN_ROUTE"
                : "PENDING",
          estimatedArrival: runDate,
          completedAt: plan.status === "COMPLETED" ? runDate : null,
          recipientName: plan.status === "COMPLETED" ? "Signed on delivery" : null,
        },
      });
      result.stopsCreated += 1;

      for (const line of order.lineItems) {
        if (line.productId == null) continue;
        await prisma.pickListItem.create({
          data: {
            pickListId: pickList.id,
            orderLineItemId: line.id,
            productId: line.productId,
            quantity: Math.max(1, Math.round(Number(line.orderedQuantity ?? 1))),
            fromStoreLocationId: store?.id ?? null,
            fromStockLocationId: store?.backStockLocationId ?? null,
            picked: plan.status === "COMPLETED",
            pickedAt: plan.status === "COMPLETED" ? runDate : null,
          },
        });
        result.pickListItemsCreated += 1;
      }
    }
  }

  return result;
}

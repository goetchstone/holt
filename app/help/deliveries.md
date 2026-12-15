Deliveries go out on runs. A run is one truck's trip on one day, with a stop for each customer. Plan them from **Warehouse › Delivery Dispatch**. Every dispatch screen, the driver's included, needs the **Operate warehouse** permission.

Trucks are set up under **Admin › Setup › Vehicles**, and the ZIP codes each delivery zone covers under **Admin › Setup › Delivery Zones**.

## What's waiting to go out

**Warehouse › Awaiting Delivery** lists every order not yet delivered or collected, newest first: its customer, store, date, items, what's still owed, and its purchase orders (**Received**, **Partial**, **Pending**, or **No PO**). Choose a row to see its lines, or the order number to open it. It shows up to 200 at a time.

- The cards filter by age: **Total**, **Last 30 Days**, **1-3 Months**, **3-6 Months**, **6-12 Months** and **Over 1 Year**. Old orders may need looking into.
- **All**, **Balance Due** and **Paid** filter by what's owed. **Clear** shows everything again.

It needs **Transfer stock**. **Items** counts the goods to go, not cancelled or replaced lines.

## Ready to Deliver

**Ready to Deliver**, from the top of the dispatch board, lists the orders whose goods are all here, and that aren't on a run yet. An order is ready when it has no purchase order, or every one is fully received or short closed. They're grouped by delivery zone, oldest first.

The cards count **Total Orders**, **Scheduled**, **Needs Scheduling** and **Zones**. **Days Waiting** counts from when the last of the order's goods came in, or from the order's date when nothing was ordered for it, and the longest-waiting come first. It shows "—" when a purchase order counts as received with no receipt on record.

## The Delivery Planner

**Planner** looks ahead: the purchase orders still coming in for customers' orders, whether sent, acknowledged or partly received. They're grouped by delivery zone, then by the week the goods are expected. Choose a zone to open it.

The cards filter the list: **Total Inbound**, **Due This Week**, **Due Next Week**, **2-4 Weeks** and **No ESD** (no expected date). Beside each customer, "in stock" counts their other orders ready now, and "more inbound" their other orders still waiting. That helps decide whether to wait and send everything together.

**Plan** picks a day for the order. It goes on that day's run if one is still being planned. If not, a new run is made with the first active truck. The row then shows **Planned:** and the day. Choose that to take it off again.

## The dispatch board

**Delivery Dispatch** shows one day at a time. Change the day with the arrows or the date.

- **Unassigned**, on the left, lists customers with orders to deliver, grouped by zone. Choose a zone to open it. **No Zone** holds addresses no zone covers. Each customer shows their city, how many orders and pieces, anything owed in red, and **Pending Items** when an order is still waiting on goods. Choose an order to see its lines and purchase orders.
- **In-stock only**, on to start with, hides customers with any order still waiting on goods.
- **Trucks**, on the right, shows each truck's run for the day. A truck with no run has **Create Run**.

Drag a customer onto a truck to put all their orders on it, a stop each. Drag a stop to change the order, or onto another truck. Dragging a stop back to **Unassigned** does nothing: remove it on the run's page. **Details** opens the run.

## A run

The run's page shows its truck, its day, the **Driver** and its stops.

- **Driver:** pick who drives. The list fills only for someone who may **Manage staff**.
- **Stops:** each customer's flags, address, phone and items. The arrows move a stop up or down, and the bin takes it off the run. **Add Stop** adds a delivery that's waiting.
- **Generate Pick List** makes the list of what to pull for the run. Its number shows on the run.

A run moves through **Planning**, **Loaded**, **In Progress** and **Completed**, one step at a time, with the button beside them:

- **Mark Loaded** puts what's at the store's loading bay onto the truck, as loading it on a handheld does.
- **Mark In Progress** when the truck leaves. On the run's day, the driver's screen shows it.
- **Mark Completed** works only when every stop is done and nothing is left on the truck. **On the truck** lists anything still aboard. To unload it, scan a loading bay on [Pick and load](/app/scan/pick).

## The pick list

A pick list shows what to pull for a run, grouped by where each item sits, and how many are picked. Tick each item as you pull it. When every item is ticked, the list is complete. The printer button prints it.

Ticking an item only marks it picked: it doesn't move stock. Loading the truck does. The run's page lists its pick lists under **Pick list:**, each a link.

## The driver's screen

The driver's screen opens from the **Driver's Screen** card on the Warehouse page. It shows today's run that you drive, once it's **In Progress**. If you drive more than one, it lists them to choose from. If none is yours, it says so and lists today's runs in progress, with their trucks and drivers, to choose from.

Each stop shows the customer, the order's flags, the address (which opens directions), the phone, the items or the return to collect, and any access instructions and notes. The next stop is outlined.

1. **Mark Arrived** at the door.
2. **Complete Delivery**, or **Complete Pickup** for a return:
   - Under **Delivered**, set how many of each line went, with the minus and plus buttons. All of it is filled in to start with.
   - Have the customer sign under **Sign below**, then **Accept Signature**. Or take a **Photo (optional)**. One of the two is needed.
   - Choose **Submit and Complete**.
3. If it can't be done, choose **Couldn't deliver** or **Couldn't collect**, say why, and choose **Back to dispatch**. The stop comes off the run. A delivery goes back to **Unassigned**, and a pickup goes on a run again from the pickup schedule.

What completing does:

- **All of it:** the order is recorded as delivered.
- **Less than all of it:** a part delivery. What went leaves stock, and the rest comes back to the board's **Unassigned** and to **Ready to Deliver**, for a later run.
- **A pickup:** the return is marked picked up. When the truck is back, receive it under **To Receive** on the Returns Queue. See [Customer returns](/app/help/customer-returns).

When every stop is done, **All Deliveries Complete** offers **Complete Run**.

A delivery completed by mistake is undone from the order, with **Undo handover**, by someone who may **Undo a handover**. The order reopens and the delivery goes back to dispatch.

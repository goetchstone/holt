A return takes back something a customer bought: their money goes back or onto their account, and the piece comes back to the store. Returns are under **Sales › Returns**, and the warehouse works them from **Warehouse › Returns Queue**.

Working a return needs the **Take returns** permission. Paying one out needs **Refund returns** or **Refund payment**.

## Starting a return

On **Sales › Returns**, choose **New Return**.

1. **Find Order:** type the order number and choose **Search**, then pick the order.
2. **Select Item:** choose the line coming back, then **Continue**. A return is for one line: for two lines, start two returns. A delivery fee or a gift card can't be returned.
3. **Return Details:**
   - **Reason**, and any **Notes**;
   - **Quantity**, up to what's on the line;
   - **Pickup required** if the store is collecting it, with the customer's **Pickup Address**.
4. Choose **Submit Return**. The return opens.

**Pickup Date** and **Time Slot** record when the customer asked for it to be collected. Putting the pickup on a delivery run sets its day to the run's.

The returns list shows **Active**, **Completed** or **All**. Search by return number, order number, customer name or product.

## Giving the money back

The return's **Refund** panel works out what the customer gets: what came back with its tax, less any **Restocking fee** (a percent or an amount), less what's been refunded already. It doesn't wait for the piece to come back.

If the original order still owes money and has a customer, that's paid first from the return. A customer who owes $500 and returns a $400 piece owes $100 and gets nothing back. When the whole return goes to the order, the button reads **Apply to** and the order number.

1. If there's a fee, enter it. The first refund fixes it.
2. **Refund to:** **The original payment**, choosing which one if there are several, or **Store credit** for the customer. Store credit needs a customer on the order.
3. **Amount:** leave it blank to refund the most it can be, or enter less to split the refund.
4. Choose **Refund**.

A card refund the processor hasn't confirmed shows "Waiting on the processor", with **Retry**. Retrying never refunds twice.

To keep a restocking fee, it must be mapped to an account first. If it isn't, the panel says where: under **POS Transactions** in **Admin › Setup › Accounting**.

## Exchanges

**Create Exchange** makes a quote for the same customer, store and salesperson, numbered EX-..., and links it to the return under **Exchange**. Open it and use **Add Item** to put on what the customer is taking instead. See [Cancelling or changing a sale](/app/help/cancelling-and-changing-a-sale). It becomes an order like any quote.

To put what the return is worth toward it, refund the return to store credit and spend it on the exchange. The register offers **Store Credit** as a way to pay, and an order's page shows the customer's store credit under its balance, with **Apply**.

## Getting the piece back

Receiving a return puts the piece into the store's returns place, owned but not for sale. The refund doesn't wait for it.

The **Returns Queue** has three tabs.

- **To Receive:** every return whose piece isn't back yet, with one button for the next step:
  - **Schedule** on a pickup still to arrange.
  - **Picked Up** on a scheduled pickup. It records the pickup and receives the piece in one step.
  - **Received** when the piece is here: a return the customer brings in (the **Pickup** column says "Customer brings it"), or a pickup a driver collected on a run, once the truck is back.
- **Awaiting Inspection:** returns that are back. **Inspect** asks for the **Condition** (Like New, Minor Damage, Major Damage, Unsalvageable) and **Notes**, then **Submit Inspection**.
- **Returned stock:** see below.

The return's own page has the same next step: **Schedule Pickup**, **Mark Picked Up** or **Mark Received**. A return with no pickup shows it under **Drop-off**.

Once a return is inspected, **Close Return** on its page closes the customer's side. The piece waits in returned stock until someone deals with it.

## The pickup schedule

The [Pickup Schedule](/app/warehouse/pickups) lists the pickups still to do, by day, with those that have no day yet first, under **Unscheduled**. It isn't on a menu yet. Each card has the customer, the piece, the address, the phone and any notes.

- **Choose a run**, then **Add to run**, puts the pickup on a delivery run as its last stop, on the run's day. The driver collects it. Adding to a run needs **Operate warehouse**. See [Deliveries](/app/help/deliveries).
- **Mark Complete** records the pickup and receives the piece, as **Picked Up** does in the queue.

## Returned stock

**Returned stock**, the queue's third tab, lists every returned piece still in a store's returns place, with its condition if it was inspected. Choose a **Store** to see one.

- **Put back** moves the piece to a place where it can be sold: the one you choose, or the store's receiving place.
- **Write off** takes it off the books, with an optional reason.

The customer's return doesn't wait on this, and may already be closed.

A customer's returned piece isn't sent back to its vendor from Holt: put it back or write it off here.

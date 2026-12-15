When a vendor's delivery arrives, receive it against its purchase order. That puts the goods into stock and records the delivery. Receiving needs the **Receive stock** permission.

## What's coming in

**Warehouse › Inbound** lists the purchase orders still open: drafts, those sent or acknowledged, and those partly received. Returns to a vendor aren't on it. They're grouped by month and week of their expected date (ESD), soonest first. Choose a month or a week to open it.

The cards along the top filter the list: **Total Open**, **Due This Week** (the next seven days), **Due Next Week** (the seven after), **Missing ESD** (more than a week old with no date) and **Overdue**. **Clear Filter** shows them all again. **Type** shows **Stock Only** or **Customer Orders**, and **Vendor** and **Department** narrow it further. **Age** is the days since the order was placed.

Choose a PO number to open the purchase order.

## Receiving a delivery

Open the purchase order, from Inbound or **Purchasing › Purchase Orders**, and choose **Receive Shipment**. It's there until the order is fully received, short closed or cancelled.

1. **Receiving At:** the store the goods came to. It starts on the store the order ships to.
2. Every line still to come is listed with what was ordered, what's been received and what remains. A line for a customer's special order shows its sale number. Untick a line that didn't come.
3. For each line that came:
   - **Qty:** how many arrived. A part roll arrives as a length, such as 12.5.
   - **Destination:** **Default** is the store's receiving place. Or pick a place.
   - **Condition:** **OK**, **Damaged**, **Wrong Item** or **Short**. Damaged and wrong items go to the store's quarantine place: yours, but not for sale.
   - **Manufacturer UPC (scan barcode):** asked for when the item has no UPC on file yet.
4. Choose **Receive**. The button says how many lines are ticked, such as **Receive 2 Item(s)**.

The message names the receiving log, such as "2 item(s) received on RL000012". Everything received together is one receiving log (RL), and the vendor's invoice is entered against it later. See [The purchase journal](/app/help/purchase-journal).

What receiving does:

- The goods go into stock. A line ordered for a customer's sale arrives set aside for that sale, up to what it still needs. The rest is free to sell.
- The purchase order becomes partly or fully received. Lines still to come stay on the screen for the next delivery.
- An item whose category doesn't keep stock is recorded only, and the message says so.
- A purchase order the vendor delivered straight to the customer says so at the top. Receiving it puts nothing into stock: it records that the customer has it.

A cancelled purchase order can't be received. Nor can a return to a vendor: it goes back, it doesn't come in.

## Tags

**Print tags** sets how you print the goods' tags, and Holt remembers your choice:

- **One at a time:** each line has **Print tag**, to print one now and match it to its piece. It counts how many you've printed.
- **All at once, after saving:** tick **Print Tag** on each line. After **Receive**, one tag prints per piece, at most ten for a line, and one for a length. If any line has pieces left to tag, **Tags still to print** says which, and stays until you choose **Dismiss**. Print the rest from the product's page.

Printing needs a label printer set up for the store. This article doesn't cover that.

## Receiving records

**Purchasing › Receiving**, also on the Warehouse menu, opens **Receiving Records**: one row for each line received, with its date, PO, RL, vendor, part number, quantity, where it went and the invoice entered for it. The cost shows to someone who may **View cost**. Search the list, or choose a row to open its purchase order.

## Taking a receipt back

If goods were booked in that never came, or came short, open the purchase order. Under **Receiving Records**, choose **Take back** on the receipt and enter how many. The units leave stock from where they were received and come off the product's landed cost. It needs **Adjust inventory**.

A receipt can't be taken back once the units have moved or sold, or if it came in through an import. Correct those with a count.

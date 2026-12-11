Find it under **Setup › Purchase Journal**. It needs the **View accounting** permission.

## Deliveries and receiving logs

Each time goods are received against a purchase order, on the Receive screen or the handheld, everything that came in together is one **receiving log (RL)**, numbered RL000001 and up. The receipt message names it, and the purchase order shows each receipt's RL.

## Entering the vendor's invoice

**Awaiting invoice** lists the deliveries whose invoice isn't entered yet, oldest first. Choose **Enter invoice** and fill in:

- the **invoice number**, or a reference such as how it was paid;
- the **date on it**;
- the **freight on it**, if any.

Entering an invoice needs **Write purchase orders** and **View cost**.

Saving writes the delivery's journal, one line per account:

- each account group's goods, at what they came in at, to that group's inventory account;
- the invoice's freight to your freight account. It doesn't change what the goods cost. A charge on the purchase order is what lands on the goods.
- what you owe the vendor, to accounts payable.

Before the first invoice, map **Accounts Payable** and **Freight** under **Setup › Chart of Accounts**, in the system mappings. Until they're mapped, an invoice is refused rather than booked to no account. So is a product whose category has no account group.

## Correcting and posting

A journal is a draft until it's posted. While it's a draft, **Correct** lets you enter the invoice again, and taking a receipt back or changing a landed charge rewrites it to match.

**Post** (it needs **Post journals**) locks every draft in the range. Once a journal is posted, what came in on that delivery can't change in Holt: correct it in your accounting system, or return the goods to the vendor.

## The file for the books

**Journal** shows the invoices dated in a range, one row per account, like the file. **Download the file for the books** writes them as a vendor-bill import, tab-separated text: vendor, invoice date, invoice or reference, RL number, account and amount. Only posted journals go in the file, and the screen says how many drafts were left out. Each download appears in the [audit trail](/app/help/audit-trail).

## Returning goods to a vendor

On a purchase order that has received goods, **Return to vendor** sends units back. It needs **Write purchase orders**. Choose how many of each line go back and the place they leave from. They must be free there, not set aside for a sale.

A return is a negative purchase order and a negative RL. The units leave stock straight away. When the vendor's credit memo comes, enter it on the return's RL like an invoice. Its journal books everything the other way, and its rows in the file are negative.

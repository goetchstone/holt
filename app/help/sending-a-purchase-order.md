A purchase order reaches its vendor as a printed or emailed PDF, or as an EDI file for a vendor that trades that way. When the vendor answers, their order number and dates go on the purchase order, by hand or from their own file.

## Printing and emailing

Open the purchase order.

- **Print PDF** opens it to print or save.
- **Email to vendor** sends that same PDF. It starts with the vendor's email address, which you can change. When the email goes, a draft becomes **Submitted**. Email has to be set up first, in Admin › Settings › Integrations.

If you send it another way, choose **Submit to Vendor** yourself once it has gone.

## Recording the vendor's acknowledgment

Under **Acknowledgement**, enter the vendor's own order number in **Vendor Ack #**, with the date they acknowledged and any ship or delivery date they gave. Then choose **Mark Acknowledged**. The purchase order becomes **Confirmed**. It can't be confirmed without the vendor's number.

## Trading by EDI

Some vendors take purchase orders as EDI files and answer the same way. Holt writes and reads those files itself, so there is no translation service to pay. How a file travels is between you and the vendor: their website, a file transfer they give you, or a mailbox service if they insist on one.

### Setting it up

1. In **Admin › Settings**, under **EDI with vendors**, enter your store's EDI id and what kind of id it is. This is the id you give your vendors. Many stores use their phone number or their D-U-N-S number; a vendor can also agree any id with you.
2. On the vendor (**Inventory › Vendors**, open the vendor, **Edit**), enter the id the vendor gave you, under **EDI**.
3. Leave **Live** off while you and the vendor test. Every file is then marked as a test file, which is what a vendor's test asks for. Turn **Live** on when they tell you to send real orders.

Once both ids are in, an **EDI** section appears on that vendor's purchase orders.

### Sending a purchase order

On the purchase order, choose **Write as an EDI file (850)**. Your browser saves the file. Send it to the vendor the way you agreed, then choose **Submit to Vendor**.

Each file gets the next number in your count to that vendor. If you change the purchase order and send it again, write a new file: a vendor's system refuses a number it has already seen.

### Reading the vendor's answer

When the vendor sends a file back, choose **Read a file from the vendor** and pick it.

Holt shows what the file says before anything changes: which purchase order it answers, the vendor's order number, when it ships, and any line they changed, such as a backorder. Choose **Apply it** to accept.

- **An acknowledgment** confirms the purchase order with the vendor's number and dates. Changes to a line are shown and kept on the purchase order's page, but the lines themselves are not changed: decide with the vendor, then edit the purchase order if you need to.
- **A rejection** is kept and changes nothing. What to do next is yours.
- **A receipt** says the vendor's system read the file you sent. The purchase order's EDI list then shows that file as read.

After you apply a vendor's file, Holt writes a receipt for it. Choose **Save the receipt (997)** and send it back the same way you send them files.

### When a file is refused

Holt says why, and applies nothing:

- **It isn't addressed to your store,** or it comes from an id no vendor here has. Check the ids in Settings and on the vendor.
- **It was already read.** The message gives the day.
- **It is a test file and the vendor is Live.** Turn Live off on the vendor to read test files.
- **It was cut off or changed on the way.** Ask the vendor to send it again.

Every file sent and read stays listed on the purchase order, with **Save** to get it again.

The register rings up a sale and takes the money for it. Open it from **Sales › Point of Sale**. It needs the **Operate register** permission. Writing the sale needs **Write orders**, and taking money needs **Take payment**.

The till is the cash drawer's side of it: count the drawer in, take sales, count it out. It's under **Sales › Till**.

## Choosing your register

The first time, **Select Your Register** lists every register by store. Under each it says **Till open** or **No till open**, and **Card reader** if it has one. Your browser remembers the choice. To pick another, choose **Change** beside its name at the top of the register.

Registers are set up under **Admin › Setup › Registers**.

## Ringing up a sale

1. **Customer:** search by name, phone or email. A sale can go without one, but store credit, a trade tier and the delivery zone's fee all need the customer.
2. Scan a barcode or type a product number into **Scan barcode or enter product number**, then press Enter. Or type into **Search products by name** and pick one. Scanning the same product again adds one more.
3. Each line shows the stock at your store, in red when there's none here, and at the other stores. Then:
   - **-** and **+** change the quantity;
   - choose the price to type another;
   - **Disc** takes a percent or an amount off the line, with **Apply**;
   - **X** takes the line off.
4. **Add Order Discount** takes a percent or an amount off the whole sale.
5. **Conveyance:** **Taken**, **Pickup** or **Delivery**. A delivery shows the **Delivery fee** from the customer's delivery zone. You can type another, and **Use the zone's fee** puts it back.
6. Choose **Create Order**. **Clear All** empties the sale instead.

The total before **Create Order** is without tax. The tax is added when the sale is written.

If a discount is more than you may give on your own, **Manager approval** asks for a manager and their PIN.

### Gift cards

Scan or type **GC** to sell a gift card, or a quick code your store set up for a fixed amount, such as GC25, under **Admin › Setup › Gift Card Presets**. Scan the card into **Card number**, check the **Amount**, and choose **Add to sale**. A card Holt already knows is a reload. A sale with a gift card is paid in full at the register: you can split it across ways of paying, and the card goes live with the last one.

### Return Mode

**Return Mode** puts what you scan on the sale as a return, taken off the total. For a customer bringing something back from an earlier sale, use a return instead: see [Customer returns](/app/help/customer-returns).

## Taking payment

**Take Payment** shows the order number, the register you're at and what it has, with **Change register**, and what's due with its tax. Choose how the customer pays: **Cash**, **Check**, **Card**, **Gift Card**, **Store Credit** when the customer has some, or one of your store's own payment types.

- **Amount to take now:** leave it blank to take the whole balance, or enter less to take a deposit or split it across two ways of paying. **Pay in full** fills in the balance. The sale stays open until it's paid off.
- **Cash:** type the **Amount Tendered** and the screen shows the **Change Due**. Cash needs an open till at this register. Without one it's refused: open the till, or change register.
- **Check:** the **Check Number**.
- **Card:** at a register with a card reader, the button sends the amount to the reader. See [Card readers](/app/help/card-readers). Without one, take the card on your own terminal first, then record it here.
- **Gift Card:** scan or type the card and choose **Look Up** to see its balance.
- **Your store's payment types:** the **Reference**, such as an approval or contract number. Some types require it.

Then choose the button below, such as **Record Cash Payment**. After a part payment the screen stays for the next. Once it's paid, **Payment Complete** shows the change due, with **View Order** and **New Transaction**.

The sale is a quote until its first payment, which makes it an order. **Skip payment and view order** leaves the register for the order's page; with nothing paid, it stays a quote. If your store allows sales with no payment, **Go ahead with no payment** makes it an order with nothing paid.

## A sale written earlier

To take a payment on an order written before, such as the balance on a deposit, choose **Look up a sale or a gift card** at the top of the register. Search by order number or customer name and choose **Find**, then **Take payment** on the sale. **Open** goes to the order instead. The same panel checks a gift card's balance: type its number and choose **Check**. Without **View orders**, the link reads **Check a gift card** and offers only that.

The order's own page has **Take payment at the register** too. Either way, the register opens on that order's balance.

## The till

A till is one drawer at one register, from when it's opened to when it's closed. Opening and closing one needs **Open and close tills**.

- **Open Till:** choose the **Register**, then count the drawer, entering how many of each bill and coin. The total is the opening cash. Choose **Open Till**. A register has one open till at a time.
- **Open Tills** shows each one with what it has taken by kind of payment, **Opening Cash**, **Expected Cash**, the **Total** and the number of **Payments**. **Refresh** brings it up to date.
- **Close Till** asks you to count the drawer again, with **Notes**. Choose **Submit Close**. The screen shows the **Variance**: what you counted less what was expected.

Your store sets two limits under **Settings › Till counts**, $5 and $100 to start with. If the variance is more than the first either way, the close is refused until the notes say why. If it's more than the second, the register is blocked: no new till can be opened on it until the block is cleared.

**Open Till** marks a blocked register "(blocked)". Choose it to see why. Someone who may **Adjust till counts** fills in **What was done about it** and chooses **Clear Block**. Anyone else asks them to.

**Recent Tills** lists the store's last ten closed tills that aren't reconciled yet. Choose one to open its page.

## A till's page

A till's page shows who opened and closed it and when, its cash, the counts at open and close, every payment taken on it, and its notes.

Someone who may **Adjust till counts** sees **Reconcile**. Add any notes and choose **Confirm Reconcile** to approve the count. The till then shows as reconciled.

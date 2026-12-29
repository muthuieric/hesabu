# Getting KRA to approve Hesabu for eTIMS

Until KRA approves this software, an invoice it makes is an ordinary invoice and **not** an eTIMS tax invoice. A customer cannot claim its cost or VAT with it.
Only you can apply, because the application is in the name of a business and its directors. This page is the order to do it in.

The steps come from KRA's eTIMS pages and the certification forms it publishes, read on 29 December 2026. KRA changes them, so ask for the current list first.

## 1. Decide which kind of applicant you are

- **For your own business only** (self-integrator): you use Hesabu for your own invoices.
- **For other businesses** (third-party vendor): you let customers use it. This needs more papers.

## 2. Collect the papers

KRA has asked third-party vendors for these. Have certified copies ready:

- Certificate of registration of the business, and a recent CR12
- A valid business permit
- National IDs and KRA PINs of the directors
- A valid tax compliance certificate
- A declaration before a notary that the business is not insolvent
- The filled Bio Data Form that KRA sends you

## 3. Get a test device

1. Open the eTIMS sandbox, `etims-sbx.kra.go.ke`, and sign up with your PIN.
2. Ask for an **OSCU** device (Online Sales Control Unit). That is the kind Hesabu speaks to.
3. When it is approved, copy the device serial number.

## 4. Test with Hesabu

1. In Hesabu open Connections, KRA eTIMS. Choose **Test**, enter the PIN, branch `00` and the serial number, and activate.
2. Give every income account a KRA item class, and turn sending on.
3. Post each of these, and check that each appears on the sandbox portal with the same figures:

| Test | What to post |
|---|---|
| VAT at 16% | One line of 1,000 |
| Zero-rated and exempt | One line of each |
| A mixed invoice | All three rates on one invoice |
| A discount | A line with 10% off |
| A buyer with a PIN, and one without | Two invoices |
| Quantity with decimals | 1.5 of something |
| A credit note | For part of the first invoice |
| No connection | Turn the internet off, post, turn it on, and see it go by itself |

4. Look closely at the **taxable amount**. If the portal shows it differently, use the tick box under Connections.
5. Save a picture of each result. KRA asks for proof.

## 5. If you sell goods

Tick **Report stock** and **Bring in invoices** under Connections, and check these on the sandbox portal too:

| Test | What to do | What KRA should show |
|---|---|---|
| Opening stock | Turn on Report stock with a few products in stock | Every product, with the quantity you have |
| A purchase | Post a bill for 10 of something | 10 more, as Purchase |
| A sale | Sell 3 at a price that does not divide evenly, such as 3 at 33.33 | 3 fewer, and an invoice for exactly your total |
| A return | A credit note for 1 of them | 1 more, as Return |
| A loss | Adjust stock by -1 and tick damaged, expired or lost | 1 fewer, as Discarding |
| Decimals | Sell 1.5 of something | 1.5 fewer |
| Accepting a purchase | Accept an invoice under Purchases, From KRA | The purchase as approved |

Three things to look at closely, because KRA's specification does not explain them and Hesabu follows its examples:

- **Cents.** KRA wants price times quantity to equal the amount. Where cents do not fit, Hesabu rounds the price up and gives the difference as a discount of a few cents.
- **Adjustments** are sent at cost plus the VAT that product carries.
- **Units.** Everything is sent in pieces. If you sell by the kilo or the litre, ask KRA whether that is acceptable.

Hesabu does not handle KRA's list of **imported goods**, or goods made from other goods. If you import or manufacture, tell KRA so and have that added first.

## 6. Submit

Send the form, the papers and the test proof to the eTIMS team. The address given for technical help is `timsupport@kra.go.ke`, and your tax service office can also open the application.
KRA then watches a demonstration and may ask for changes.

## 7. After approval

1. Ask for a live device for each business and branch.
2. In Connections choose **Live**, activate with the live serial number, and post one small real invoice.
3. Check the QR code on its PDF with a phone. It must open KRA's page with the same total.

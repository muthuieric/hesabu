# Hesabu

Accounting software for small businesses. Phases 1 to 4: the core books, sales documents, banking, payroll, withholding tax,
M-Pesa, KRA eTIMS, stock, projects, budgets, foreign currencies, a phone app and receipt reading. Version 0.8 adds invitations and
more of what a Kenyan company needs: a tax calendar, VAT return details, P9 forms, NSSF and SHA files, leave, LPOs, delivery notes and statements. It also adds an assistant,
free encrypted backups and stronger security. Version 0.9 adds importing from other systems, a till, branches, batches and expiry dates, fixed assets,
cash flow, approvals, payment reminders, staff loans, plans for charging your own customers, Swahili and access for other software. Version 0.10 adds
links customers can open, billable hours, customer notes and follow-ups, a page for staff, and paying a subscription by M-Pesa. Version 0.16 adds
one page for each customer, deposits on quotes, paying a subscription by card, and one screen for all the businesses someone looks after. Version 0.17 adds sales by product and by customer, and bills and expenses that repeat.
"Hesabu" is a working name. Check that a name is free before you launch with it.

**Built with:** React, TypeScript and Vite; NestJS; PostgreSQL 16.

## Run it on Ubuntu

You need Node.js 22.18 or newer, and Docker (for the database).

```bash
docker compose up -d --wait
npm run setup
npm start
```

Open http://localhost:4000 and sign in as `demo@hesabu.test` with `demo-password`. To make your own account: `npm run invite -- you@example.com --operator`.

To use your own PostgreSQL instead of Docker, create an empty database, copy `api/.env.example` to `api/.env`, put your
address and passwords in it, then run `npm run setup`. `ADMIN_DATABASE_URL` must be able to create roles.

While coding, run `npm run dev:api` and `npm run dev:web` in two terminals and open http://localhost:5173.

## Upgrade from an earlier version

One upgrade covers every version in between. Back up first: `docker compose exec db pg_dump -U postgres hesabu > backup.sql`. Then copy the new files over the old folder, keeping
the same folder name and your `api/.env`, and run `npm run setup`. Your data stays. Setup also adds
`APP_SECRET` to `api/.env`. Back that file up: without the secret, saved M-Pesa and KRA keys cannot be read.

## Finding your way around
The sidebar has one link per area, and an area's pages are tabs at its top. **New** starts anything. **Search** (Ctrl K) finds a page,
a document number, a customer or a supplier. Home lists what is waiting for you.

Settings, then **What you use**, hides any part you do not need, such as the till, branches or payroll, from the menus.
Nothing is deleted. An upgraded business gets the new parts turned on, and a new business starts with only the basics.
The whole menu is defined in `web/src/components/nav.tsx`.

Press a column heading to sort, and press it again to turn the order round. The row above each list searches and filters it. Your
choices are kept in the address, and the number of rows on a page is remembered on the device. Back returns to the same view and a filtered list can be bookmarked. An account's own ledger has
no sorting, because its running balance only makes sense in date order.

Visitors who are not signed in see the public home page (`web/src/pages/home/Landing.tsx`).

## Put it online

You need a Linux server with Docker, and a domain name that points to it. Copy this folder there and run:

```bash
deploy/start.sh books.example.com
```

This starts the app, the database, HTTPS (the certificate is fetched and renewed by itself) and a daily backup. Settings and
generated passwords are in `deploy/.env`. **Keep a copy of that file.** Add your email details there and run `deploy/start.sh` again.
To update later, copy the new files over the old ones and run `deploy/start.sh`. The sample business is not created on a server.

See **Backups** below for keeping copies online for free. People join by invitation, so the last lines that `start.sh` prints show how to let
yourself in.

The containers, HTTPS, the first backup and restoring it were tried on one computer on 30 December 2026. Fetching a real certificate was not, because that needs a real server.

## Backups

They cost nothing. Follow the 3-2-1 habit: three copies, in two kinds of place, one of them somewhere else.

**On a server**, a backup is made every day by itself. Each one is checked, encrypted and kept for 14 days in `deploy/backups`. Once a week the newest
is restored into a spare database and every entry is checked to balance, so you know it works before you need it. To copy them online too:

```bash
deploy/online-backup.sh
```

It connects Google Drive, which gives 15 GB free. You need rclone on your own computer for the sign-in step. Hesabu gets access only to the
files it makes. Daily copies stay 60 days, and the first one of each month stays for good, because tax records must be kept for years.
To be emailed if backups ever stop, make a free check at healthchecks.io and put its address in `BACKUP_PING_URL` in `deploy/.env`.

| To | Run |
|---|---|
| Back up now | `cd deploy && docker compose exec backup bash /backup.sh once` |
| Test the newest | `cd deploy && docker compose exec backup bash /backup.sh check` |
| See what is kept | `cd deploy && docker compose exec backup bash /backup.sh list` |
| Go back to one | `deploy/restore.sh deploy/backups/hesabu-….dump.gpg` |

**On your own computer:** `npm run backup` makes one, `npm run backup -- --daily` makes one every day at 13:00, and `npm run restore -- <file>` puts one
back. Set `BACKUP_DIR` in `api/.env` to a folder that Google Drive or a USB disk copies.

**Keep the password.** Backups are encrypted, so a stolen file is useless, and so is a file without its password. Keep a copy of `deploy/.env` (or
`api/.env`) away from the computer, for example in a password manager. It holds `BACKUP_PASSWORD` and `APP_SECRET`.

Each owner can also download all of their own business's data as spreadsheets, under Settings, **Your data**.

## Invitations

Nobody can create an account without an invitation. Visitors can press **Request access** on the public pages. That makes no account: the
request waits under Settings, **Requests**, where the operator approves or declines it. Approving makes an invitation link to send by email or
WhatsApp. Messages from the Contact page arrive in the same place. Row-level security lets only a signed-in operator read them.

There are two kinds of invitation, and each link works once, for 7 days:

- **You, the operator,** invite business owners under Settings, **Invite businesses**. They can then set up a business of their own. You cannot
  see into it.
- **An owner** adds staff under Settings, **People**. They get a link with their role in it, and nobody is added without agreeing. Someone who
  already has an account can also accept inside Hesabu.
  Staff who join this way cannot open businesses of their own.

The link is shown on screen to copy or send by WhatsApp, and is emailed too when email is set up. Email addresses are not proved: whoever holds the link
can use it, so send it to the right person. The first operator is made from the command line: `npm run invite -- you@example.com --operator` (on
a server: `cd deploy && docker compose exec app node dist/auth/invite-cli.js you@example.com --operator`). After an upgrade, the oldest
account is the operator. Set `CONTACT` to show visitors an email address or WhatsApp number, or `OPEN_SIGNUP=true` to open the doors.

## The assistant

**Ask Hesabu** answers how-to questions and looks up figures: who owes you, cash, profit, sales, spending, VAT, tax dates, late invoices and low
stock. It is in the menu and on the public page, where it knows only about Hesabu. It understands some Swahili.

It is free and uses no AI: it matches words, and the figures come from the same sums as the reports. It only reads, and shows only what
a person's role allows. Teach it more in `api/src/assistant/help.ts`. With an Anthropic key, and once the owner turns it on under Connections, it also
understands freer questions. Claude then chooses which look-up to use. **Tested with a stand-in for Claude, not with a live key.**

## Security

`api/test/attack.test.mts` attacks the running app and passes only when each attack fails. It runs with `npm test`. It tries every address with
another business's ids, strange input, forged requests from other websites, password guessing, lockouts, races, stolen or old
invitations, fake files, huge messages, and rewriting history with the app's own database password.

What protects you: separate businesses in the database itself, roles checked in three places, strict cookies, sessions that end after 5 days without
use or 14 days in all, a limit on guesses, a check of new passwords against known leaks (haveibeenpwned.com gets 5 characters of a
fingerprint, never the password), a content policy that refuses foreign scripts, encrypted backups and connection keys, and a server container that cannot change its own files.

What only you can do: turn on two-step sign-in for yourself and require it for businesses with payroll, keep the server updated (`sudo apt
upgrade`), allow only ports 22, 80 and 443 in its firewall, use SSH keys, and keep `.env` files private. No test proves a system safe, so
have an independent person test it before many businesses rely on it.

On your own computer only that computer can open Hesabu. To try it from your phone, set `HOST=0.0.0.0` in `api/.env`. The sample account's password is
public, so that account stops working when `PUBLIC_URL` is a real address.

## Taxes and returns

Checked on 29 December 2026. The filing dates are in `api/src/taxes/calendar.ts`.

- **Taxes** lists what is due in the next 35 days and what is late, with amounts from your books. Choose VAT, turnover tax and instalment tax under
  Settings, **Taxes**. "Mark as filed" is a note for you. Hesabu files nothing.
- **VAT return details** (Reports) lists every sale and purchase with PINs and invoice numbers, and downloads as a spreadsheet. It always adds up
  to the VAT summary.
- **Costs without an eTIMS invoice** (Reports) finds bills and expenses with no supplier eTIMS number. KRA's notice of June 2026 says costs
  need one from the 2026 year of income. The number can be added after posting.
- **Payroll downloads:** the NSSF file has the eight columns of its published template. The SHA file and the PAYE details have the fields those returns ask
  for, but **the exact upload layouts were not confirmed**, so copy the figures into the official template. Everyone is listed as resident and without a disability exemption.
- **P9 forms** follow the 2025 P9A. The tax-free pension limit is the lowest of the amount paid, 30% of pay and KES 30,000 a month.
- **Leave** starts at 21 working days a year, or 1.75 for each full month. Public holidays are not taken off by themselves.

## Purchase orders, delivery notes and statements

An LPO never touches the books. It becomes one or more bills, so part deliveries work. A posted invoice prints as a delivery note without prices. Click a
customer or supplier to see a statement, which comes from the ledger and downloads as a PDF.

## Invoices, bills and expenses that repeat

**Recurring** under Sales makes invoices, and **Recurring** under Purchases makes bills or expenses: every week, month, 3 months or year.
A bill can be posted or kept as a draft to check. An expense is for money that leaves by itself, such as a standing order. It is recorded as paid on its date,
so void it if the payment did not go through. Above the owner's approval limit it waits under Approvals, unless an owner was the last to save it.
If one cannot be made, Home says so and the list says why.

## Sales by product and by customer

Under Reports. Both add up posted invoices before VAT, less credit notes, in your own currency, and download for Excel. A void counts on the day it was voided, and a deposit once the final
invoice is posted, so the total is always part of the income in Profit and loss. Income that did not come from an invoice is shown below the table.
Cost and profit appear only for products kept in stock. Lines without a product are grouped by income account, so choose a product on each line to see what sells.

## Links for customers

**Share link** on a posted invoice, quote or credit note makes a private address for that one document. The customer needs no account. They can read it,
download it, accept or decline a quote, and pay an invoice by M-Pesa if you have connected it. Turn the link off in the same place. The secret part of the
link is stored encrypted. Links work outside your own computer once `PUBLIC_URL` is set, and M-Pesa needs that too.

**Share their page**, on a customer, makes one link for everything: their open and paid invoices, their quotes, what they owe and a button to pay it all.
The oldest invoices are settled first, and unused credit notes are taken off what is asked. One M-Pesa payment takes at most KES 250,000. Turning this link
off also closes the single documents opened from it. Links you sent for single documents keep working.

## Deposits on quotes

Fill in **Deposit, %** on a quote (1 to 90). After accepting, the customer sees the deposit and can pay it by M-Pesa or card. When the money is confirmed,
Hesabu makes a deposit invoice for that day, because VAT is due when a deposit is paid. The amount waits in the **Customer Deposits** account, as a
liability. **Create invoice** on the quote then makes the invoice for the rest, and posting it moves the deposit into income. The two add up to the quote exactly
before VAT. VAT is rounded on each invoice, so the totals can differ from the quote by a cent or two.

For a deposit paid by bank or cash, choose More, **Create a deposit invoice**. If the job falls through, credit the deposit invoice and refund the
credit note. Money that arrives when the deposit cannot be recorded waits under Payments, like any other. **Ask your accountant to confirm this treatment suits
your business**, in particular if you pay turnover tax: the tax calendar counts a deposit as a sale only once the final invoice is posted.

## All businesses

Someone who can see the books of more than one business gets **All businesses** beside Home: every tax deadline of the next 30 days, what is late, and what
each business needs. Each business is read with the rights that person has in it. One that requires two-step sign-in shows nothing until the person uses it.

## Projects and hours

A project has a status, priority, due date, budget and planned hours. Everyone logs their own hours under **Hours**. **Bill the customer** on a project puts the
hours and expenses you tick on a draft invoice. Deleting the draft or voiding the invoice makes them billable again.

## Customers, notes and follow-ups

A customer or supplier has people, notes, files, documents and a statement on one page. A note with a date appears on Home when that day comes.

## A page for staff

Invite someone with the **Staff** role, then edit the employee and choose them under **Signs in as**. They see their own payslips and leave, can ask for leave and log hours,
and see nothing of the books. The database itself returns only their own records. Requests are answered under **Leave**.

## Passwords

"Forgot your password?" emails a link that works once, for one hour. It needs `SMTP_URL`, `MAIL_FROM` and `PUBLIC_URL`. Without email,
whoever runs the server can make a link: `npm run reset-password -- someone@example.com` (on a server:
`cd deploy && docker compose exec app node dist/auth/reset-cli.js someone@example.com`). Changing a password signs out every other device.

If email is set up, people are told when their password or two-step sign-in changes, when a recovery code is used, and when someone signs in from a browser that has not
been used for their account before. Making someone an owner, making an access key, and no longer requiring two-step sign-in ask for the password again.

## Two-step sign-in

Under Settings, **Your account**, anyone can add a code from an authenticator app (Google Authenticator, Microsoft Authenticator, Authy
and others). They get ten recovery codes, each good for one use. An owner can require it for a whole business under **People**.
Whoever runs the server must turn it on before inviting businesses or changing plans, once `PUBLIC_URL` is a real address.
It needs `APP_SECRET`, which setup creates. Losing that value makes every saved code useless, so keep a copy.

For someone who lost both phone and codes, whoever runs the server can run `npm run turn-off-mfa -- someone@example.com` (on a server:
`cd deploy && docker compose exec app node dist/auth/mfa-off-cli.js someone@example.com`). **Check that it is really them first.**

## Roles and permissions

There are seven areas: sales, purchases, banking, products, payroll and tax, accounting, and reports. A role gives no access, view, or
change for each. Ready-made roles: owner, accountant, sales, purchases, payroll and viewer. Owners add their own under **Roles**.
Settings, people, roles and connections are for owners only. A change of role counts from the person's next click.

It is enforced in three places:

1. **The API** (`api/src/common/access.ts`). Every route must say who may use it with `@Needs`, `@AnyMember` or `@OwnerOnly`. One that
   says nothing is refused, and a test checks that none is missing.
2. **Row-level security in PostgreSQL** keeps businesses apart on every table that has an `org_id`. A test checks that no table is missed.
3. **Extra database rules** (`007_access_and_logos.sql`) protect pay, people, roles, business settings and connections even if the API has a
   mistake. Reading requests run in read-only transactions, so they cannot change anything.

Good to know: banking access includes recording payments from bank lines, for both customers and suppliers. Accounting and reports show payroll
totals, though never one person's pay.

## Logos

Put your `CLOUDINARY_URL` in `api/.env` and restart. The owner adds a logo under Settings, **Business**. It appears in the app and on
invoices, quotes, credit notes and payslips. The server signs each upload, so your Cloudinary secret never reaches a browser. Files are checked by
their contents and must be PNG, JPEG or WebP. SVG is refused, because it can carry scripts. Logo addresses are random, but anyone who has one
can open it. **Tested with a stand-in for Cloudinary and its published signature example, not with a live account.**

## Caching and limits

- **Reports, balances and contact lists** are kept in memory until something in that business changes. PostgreSQL itself says whether a
  request wrote anything, so new code cannot forget to clear them. `X-Cache` in the response says `hit` or `miss`.
- **The browser** reuses a screen for 20 seconds. Saving anything reloads it. A colleague's change can take that long to appear.
  Nothing from `/api` is written to disk. The app's own files are kept for a year, because their names change with every release.
- **Limits:** 1,500 requests a minute from one address, 600 by one person, 150 changes by one person, 10 sign-in attempts a minute from one
  address, and 10 wrong passwords in 15 minutes for one email. Change the first three in `api/.env`.
- Kept reports and counts live in one server's memory. If you ever run several copies, set `CACHE_SECONDS=0` and move the limits to Redis.

## Bringing in old records

Settings, then **Import**, reads CSV files of customers, suppliers, products with opening stock, unpaid invoices and bills, and account balances. It recognises the column
headings of common systems and lets you correct them. Reports from QuickBooks can go in as they are, once saved as CSV: titles, totals and footers are left out, and invoices listed under a
customer's name are given to that customer. Dates may be day first or month first, and if the file does not show which, it asks. The layouts were rebuilt from descriptions, **not tested with a real
QuickBooks file**. Every row is checked first, and either all of it goes in or none of it does. Old unpaid invoices go against Opening
Balances with no VAT, because their VAT was already declared. Import people and products first, and account balances last.

## The till

Add one under Till. A sale is an invoice and its payment in one step, so stock, VAT, eTIMS and every report treat it like any other. A USB barcode scanner works like a
keyboard. If the internet drops, or the page is opened without it, selling goes on and the sales are sent later. Only product names, prices and unsent sales are kept on the device.
Stock is checked when the sale arrives, so a sale made offline can be refused if the goods were sold elsewhere meanwhile. The till then shows it with the reason.
The receipt fits an 80 mm printer. Closing asks for a count, and records any difference.

## Branches, batches and expiry

Anything without a branch belongs to the main store. Stock is counted for each branch and valued at one average cost for the whole business, so moving goods never changes
profit. For products that follow batches, what expires first leaves first, and expired goods cannot be sold.

## Approvals

Under People the owner sets an amount. Payments to suppliers, refunds, expenses, taxes, payroll, staff loans and journals that take that much from a bank account then wait for an owner,
or someone the owner ticked. The database itself refuses an approval by the person who asked. Expenses added while matching a bank statement are not held, because that money has
already gone.

## Payment reminders

Turn them on under Settings, Reminders. Email uses the settings below. Text messages go through your own Africa's Talking account, and each one costs you airtime there.
WhatsApp opens on your own phone or computer with the message typed in. Sending WhatsApp messages by itself needs a paid business account with Meta, and is not included.

## Charging the businesses that use your server

Settings, then **Plans**, is only for the person who runs the server. It is off until you turn it on. New businesses then get a free trial. One that does not pay can still
see and download everything, but not add to it. If your own business in Hesabu has a live M-Pesa **paybill**, a payment with the customer's account number extends them by
itself. Read `docs/data-protection.md` first.

A plan can limit how many people a business has. To offer one monthly and yearly, add it twice with the same name. If your own business has a live M-Pesa paybill and
`PUBLIC_URL` is set, owners can pay from the Subscription page with a prompt on their phone. **Tested only against a stand-in for Safaricom, not with live money.**

## Terms and privacy

The pages `/terms` and `/privacy` are drafts, written to match what the software does. Set `OPERATOR_NAME`, `OPERATOR_ADDRESS` and `CONTACT` so they name you, and have a lawyer read them.

## Swahili

Choose Kiswahili next to your name. The words are in `web/src/lib/sw.ts`, with the English text as the key, and anything missing stays in English. The build finds the texts by itself
(`web/translate.ts`). PDFs and emails are in English. Have a Swahili-speaking accountant read the words before you rely on them.

## Access for other software

An owner can make a key under Connections. See `docs/api.md`.

## Email

Add `SMTP_URL` and `MAIL_FROM` to `api/.env` (see `api/.env.example`) and restart. Special characters in the password must be
URL-encoded, such as `%40` for `@`. Until then the Email button is off, and everything else works.

## Bank and M-Pesa statements

Go to Banking, open an account and choose Import statement. It takes CSV files, so save Excel statements as CSV first.
Columns are recognised automatically and can be corrected. Importing overlapping statements is safe: rows already there are skipped.
Try it with `samples/mpesa-statement-sample.csv`.

## Payroll

Rates are in `api/src/payroll/rates.ts`, listed by the month they start. They were checked on 29 December 2026 and are good for
payrolls up to January 2027. NSSF limits after that come from a government notice, so the app warns you to check. To change a rate,
add a new entry with its starting month. Never edit an old one.

Overtime is an hour of basic pay (the month over 225) at 1.5 times on normal days and 2 times on rest days and public holidays. The disability exemption is KES 150,000 a month
in the rules of 29 December 2026. KRA published draft rules in November 2026 that would change it, so the amount is set on each employee. Loans, HELB and SACCO are under **Loans**,
and come off each payroll by themselves. Fringe benefits (including the tax on low-interest staff loans) and non-resident rates are not included.

## Live M-Pesa

1. Create an app on Safaricom's Daraja portal and copy its consumer key, consumer secret and passkey.
2. Put this app on a public https address without "mpesa" or "safaricom" in it, and set `PUBLIC_URL` in `api/.env`.
3. Open Connections, enter the details in Test mode, save, and register.
4. Try a prompt from an invoice. In Test mode nothing enters your books and no subscription is extended. Then apply to Safaricom to go live and change the mode.
5. Ask Safaricom which addresses its payment messages come from, and put them in `MPESA_ADDRESSES` in `api/.env`. It does not publish them, so Hesabu starts with
   the ones most often reported. Behind a proxy, set `TRUST_PROXY` too.

A payment is recorded only after Safaricom's own system confirms the prompt. Paybill payments are recorded by themselves when the
customer types the invoice number. The rest wait under M-Pesa payments. The app never sends money out.

Safaricom has no way to ask it about a paybill payment made without a prompt, so those are believed only when they come from its own addresses. A message from
anywhere else waits under M-Pesa payments with a warning: find it on your M-Pesa statement before you record it.

**Changing where money goes** asks for the owner's password again. If email is set up, every owner is told when the M-Pesa or card connection, or the payment details on
invoices, change. If someone may have seen a secret message address, make a new one under Connections.

## Card payments

Customers can pay an invoice by card from the link you send them, through your business's own Paystack account. Hesabu never holds the money or sees a card number.

1. Open a Paystack account for Kenya and copy the **test** secret key (`sk_test_...`).
2. Set `PUBLIC_URL` in `api/.env`, open Connections, enter the key under Card payments, and save.
3. Copy the webhook address shown there into Paystack's settings. Test and live mode each have their own box there.
4. Open an invoice link and pay with one of Paystack's test cards. Test payments never enter your books.
5. Replace the key with the live one (`sk_live_...`) when Paystack has approved your business.

Messages without Paystack's signature are refused, and even then a payment is recorded only after Hesabu asks Paystack and Paystack confirms it. The full amount settles the invoice, and the fee is recorded as an expense, both in a
**Paystack Balance** account. When Paystack pays out to your bank, record a transfer from that account. A payment that cannot be recorded by itself, such as for an invoice
that was paid another way meanwhile, waits under Payments, Card payments. Only invoices in Kenyan shillings are covered. Refunds and chargebacks are not brought in: make
the refund on Paystack, then void the payment in Hesabu. Voiding does not void the fee, which is a separate expense. **Tested only against a stand-in for Paystack, not with a real account.**

**Paying for Hesabu by card.** If the business you chose under Settings, **Plans** has a live Paystack key, other businesses can pay their subscription by card. They
are extended as soon as Paystack confirms it. The money shows under that business's Card payments, to set against an invoice of your own or dismiss.
A test key never offers this, because test money would buy real months.

## KRA eTIMS

Uses KRA's Online Sales Control Unit (OSCU), specification v2.0. **It has been tested only against a pretend KRA server.**

1. Sign up on KRA's eTIMS sandbox, request OSCU, and get a device serial number.
2. Open Connections, activate the device in Test mode, give each income account a KRA class, and turn sending on.
3. Post invoices and credit notes and compare them with the sandbox portal. In particular, check the taxable amount. KRA's example
   includes VAT in it, while other integrations leave VAT out. The tick box under Connections switches between them.
4. Ask KRA to approve the software. Only then use Live mode.

`docs/etims-approval.md` has the whole path to approval. Foreign invoices are sent in shillings. Sent invoices cannot be voided, only credited.

**If you sell goods**, tick *Report stock* under Connections. Products are then registered as goods. KRA gets what is on your shelves now, then every purchase, sale,
return, loss and correction, and how much is left once all of them have arrived. An invoice always goes before the movement that belongs to it. Moving goods between your
own branches is not reported, because Hesabu reports under one KRA branch. A movement KRA refuses is set aside under Connections with the reason, and the rest carry on.

**What you buy:** tick *Bring in invoices*. Every two hours Hesabu asks KRA for what suppliers reported under your PIN. They appear under Purchases, From KRA. Match each
one with a bill or expense, or make a bill from it. Nothing is accepted without a person, and only when the total, the VAT and the PIN agree. An accepted purchase cannot be voided.

## Stock

Products marked as stock are counted and valued at weighted average cost, using the average at the moment of posting. Buying adds to
the stock account, selling moves the cost to Cost of Goods Sold, and stock can never go below zero. Enter what you already have with
Adjust, recorded against Opening Balances. A document dated in the past still uses today's average.

## Foreign currencies

Invoices, bills, quotes and credit notes can use any currency. You type the exchange rate. The books stay in your own currency, and
the difference when a payment arrives goes to Exchange Gains and Losses. Not included: bank accounts held in a foreign currency, and
revaluing unpaid foreign invoices at year end. Ask your accountant to post that by journal if it matters to you.

## Phone app

It is a web app you install, not an app store download. Open the https address on the phone, then choose Install app or Add to Home
screen from the browser menu. Installing needs https, so it works on localhost or once the app is online. Without a connection it
opens but cannot show or save business data, which is never stored on the phone.

## Receipt reading

Photos can always be attached to expenses. To have them read, get a key at https://platform.claude.com, set `ANTHROPIC_API_KEY` in
`api/.env`, restart, and turn it on under Connections. Photos and the names of your expense accounts are then sent to Anthropic. The
result only fills in the form. Each business is limited to 200 a day. **Tested only with made-up answers, not with a live key.**

Suggestions on bank lines and expenses are plain memory of what you chose last time. They use no AI and send nothing anywhere.

## Tests

`npm test` creates a separate `hesabu_test` database, wipes it each time, and never touches your data.

`api/test/audit.test.mts` checks the figures. It runs a made-up business through hundreds of random transactions, keeps a second set of
books with none of Hesabu's code, and compares every report with it to the cent. To try other mixes, from `api`:
`AUDIT_SEED=7 AUDIT_STEPS=500 node --test test/audit.test.mts`.

## Where things are

| Path | What it does |
|---|---|
| `api/src/db/migrations/001_init.sql` | All tables, and the rules the database enforces |
| `api/src/ledger/ledger.ts` | The only code that writes to the ledger |
| `api/src/documents/documents.ts` | Invoices, bills, quotes, credit notes and purchase orders |
| `api/src/credits`, `api/src/mail`, `api/src/recurring` | Using credits, PDF and email, invoices, bills and expenses that repeat |
| `api/src/banking/banking.ts` | Statement import, matching and reconciliation |
| `api/src/payroll`, `api/src/taxes` | Payroll, withholding register, paying taxes |
| `api/src/stock`, `api/src/projects`, `api/src/budgets` | Products and stock, projects, budgets |
| `api/src/files`, `api/src/ai` | Attachments and receipt reading |
| `web/public/sw.js` | Makes the app installable and quick to open |
| `api/src/mpesa`, `api/src/cards`, `api/src/etims` | Safaricom, Paystack and KRA connections |
| `web/src/lib/statement.ts` | Reads bank and M-Pesa CSV files |
| `api/src/payments`, `api/src/expenses` | Payments and on-the-spot spending |
| `api/src/reports/reports.ts` | Reports, all calculated from the ledger |
| `api/src/auth` | Sign-in, invitations, two-step codes and access checks |
| `api/src/taxes/calendar.ts`, `api/src/reports/tax-lines.ts` | Filing dates, VAT details, costs without eTIMS |
| `api/src/payroll/returns.ts`, `api/src/payroll/leave.ts` | P9 forms, files for returns, leave |
| `api/src/assistant`, `web/src/components/Assistant.tsx` | The assistant and what it knows |
| `api/src/reports/figures.ts` | The sums that reports, Home and the assistant share |
| `api/src/common/shield.ts` | Security headers, size limits, refusing other websites |
| `web/src/app` | The frame, the menu's pages and deciding what to show |
| `web/src/components`, `web/src/lib` | Parts every page uses |
| `web/src/styles` | Colours and layout, one file for each part |
| `api/src/importing`, `api/src/till`, `api/src/assets`, `api/src/locations` | Importing, the till, fixed assets, branches |
| `api/src/approvals`, `api/src/common/gate.ts` | Waiting for a second person |
| `api/src/reminders`, `api/src/common/sms.ts` | Payment reminders and text messages |
| `api/src/payroll/loans.ts`, `api/src/reports/cash-flow.ts` | Staff loans, cash flow |
| `api/src/billing`, `api/src/keys` | Plans and subscriptions, access keys |
| `web/src/pages/till/offline.ts` | What a till keeps on its device |
| `api/src/documents/links.ts`, `web/src/pages/home/Shared.tsx` | What a customer sees from a link |
| `api/src/contacts/account.ts`, `web/src/pages/home/Account.tsx` | One customer's page with everything they owe |
| `api/src/documents/deposits.ts`, `api/src/documents/settle.ts` | Deposits, and what a customer's payment settles |
| `api/src/reports/sales.ts`, `web/src/pages/reports/Sales.tsx` | Sales by product and by customer |
| `api/src/reports/clients.ts`, `web/src/pages/home/Businesses.tsx` | All businesses on one screen |
| `api/src/projects/time.ts`, `api/src/contacts/notes.ts` | Hours, notes and follow-ups |
| `api/src/payroll/mine.ts`, `api/src/billing/pay.ts` | A person's own payslips and leave, paying a subscription |
| `docs` | KRA approval, data protection, using the API |
| `api/src/common/access.ts`, `api/src/orgs/roles.ts` | Roles and permissions |
| `api/src/common/cloudinary.ts` | Logos |
| `web/src/components/list.tsx`, `api/src/common/paging.ts` | Sorting, filtering and paging |
| `api/src/common/cache.ts`, `api/src/common/limits.ts` | Kept reports, and limits |
| `deploy` | Running it on a server |
| `web/src/pages` | One folder for each area of the app |

## Rules to keep

1. Every entry balances. PostgreSQL rejects it at commit if it does not.
2. Posted entries are never edited or deleted. Voiding adds an opposite entry.
3. Each business sees only its own rows, through row-level security. The API must connect as `hesabu_app`, never as the
   database owner, because the owner bypasses this.
4. Money is `NUMERIC` in the database, text in JSON, and `decimal.js` in code. Never a JavaScript number.
5. New tables that hold business data need an `org_id`, a row-level security policy and a grant.
6. Never edit a migration that has run. Add `011_...sql`.
7. Read data in the web app through `useGet`. It stores answers per business, so figures never cross from one to another.

## How it calculates

- Invoice and bill prices exclude VAT. VAT is rounded to the cent on each line, half up.
- Expense totals include VAT, which is split out.
- Reports are on an accrual basis: income counts when invoiced, not when paid.
- Using a credit note against an invoice moves no money, so it makes no ledger entry.
- The "who owes you" and "who you owe" reports work for any past date and always equal the ledger.
- Recurring invoices, bills and expenses are created within 15 minutes of midnight, or when the server next starts.
- A voided item is cancelled on the date you choose, so a report for the original period does not change.

## Before real businesses use it

- Have an accountant review the postings, the VAT treatment and the reports.
- Have them check one full payroll against their own figures.
- Until KRA approves this software and Live mode is on, its invoices are **not** eTIMS tax invoices.
- Import one of your own statements and compare the totals before relying on it. The reader was built from published M-Pesa
  statement layouts and made-up files, not from a live account.
- Run `npm run format` after changing code, so it stays easy to read.
- Put it online with `deploy/start.sh`, which sets passwords, HTTPS and backups. Copy the backups off the server, and practise restoring one.
- You will hold other people's payroll and customer records. Check what the Data Protection Act asks of you, including registration with the
  Data Protection Commissioner, with `docs/data-protection.md`, and have a lawyer read the terms and privacy pages.

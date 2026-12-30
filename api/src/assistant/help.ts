/** What the assistant knows about Hesabu and Kenyan business rules. Edit this file to teach it more. `to` is a page in the app. */
export interface Help {
  id: string;
  title: string;
  words: string;
  answer: string;
  to?: string;
  link?: string;
  app?: boolean;
}
export const HELP: Help[] = [
  {
    id: 'what',
    title: 'What is Hesabu?',
    words: 'what is hesabu about do for who software app features can',
    answer:
      'Hesabu keeps the books for small businesses in Kenya. You send invoices, record what you spend and match your bank and M-Pesa statements. The accounts, VAT, payroll and reports follow from that.',
  },
  {
    id: 'join',
    title: 'How do I get an account?',
    words: 'account join sign up register start invitation invite access create get begin try demo',
    answer:
      'To keep books for your own business, press Request access and fill in the short form. Once it is approved you get an invitation link, and you choose your own password. If you work for a business that uses Hesabu, ask its owner for an invitation instead.',
  },
  {
    id: 'price',
    title: 'What does it cost?',
    words: 'price cost pay subscription plan charge free fee much money monthly bei',
    answer:
      'Prices are set by the person who runs this site. Any plans they offer are shown on the home page. Otherwise, ask on the Contact page.',
  },
  {
    id: 'safe',
    title: 'Is my data safe?',
    words: 'safe secure security private data hack protect trust who see privacy encryption password',
    answer:
      'Each business is kept apart by the database itself, and only people the owner adds can open it. The owner chooses what each one sees. Passwords are never stored as text, sign-in can also ask for a code from your phone, and nothing posted can be secretly changed.',
  },
  {
    id: 'mfa',
    title: 'How do I turn on two-step sign-in?',
    words: 'two step mfa 2fa code authenticator phone security sign turn',
    answer:
      'Open Settings, then Your account, and choose Turn on under Two-step sign-in. You need a free authenticator app, such as Google Authenticator. Save the recovery codes it gives you.',
    to: '/settings/account',
    link: 'Your account',
  },
  {
    id: 'password',
    title: 'I forgot my password',
    words: 'forgot forgotten password reset lost change locked cannot sign',
    answer:
      'On the sign-in page, choose "Forgot your password?" and we email you a link. If email is not set up on this site, ask the person who runs it for a link.',
  },
  {
    id: 'invoice',
    title: 'How do I send an invoice?',
    words: 'send create make invoice bill customer sale ankara new issue',
    answer:
      'Choose New, then Invoice. Pick the customer, add what you sold, and choose Save and post. Then email it, or download the PDF and send it by WhatsApp.',
    to: '/invoices/new',
    link: 'New invoice',
  },
  {
    id: 'quote',
    title: 'How do quotes work?',
    words: 'quote quotation estimate proforma price accept convert',
    answer:
      'Choose New, then Quote. Post it, then use Share link: the customer opens it without an account and accepts or declines, and you see the answer. Then choose Create invoice. Quotes never affect your books.',
    to: '/quotes',
    link: 'Quotes',
  },
  {
    id: 'deposit',
    title: 'Can I ask for a deposit?',
    words: 'deposit downpayment advance upfront part percent before start work amana',
    answer:
      'Yes. On a quote, fill in Deposit, %. When the customer accepts from the link, the page asks for that part by M-Pesa or card, and a deposit invoice is made once the money arrives. If they pay by bank or cash, open the quote and choose More, Create a deposit invoice. The final invoice takes the deposit off.',
    to: '/quotes',
    link: 'Quotes',
  },
  {
    id: 'credit',
    title: 'How do I correct or refund an invoice?',
    words: 'credit note correct wrong mistake refund return cancel void invoice edit change',
    answer:
      'A posted invoice cannot be edited. If nothing was paid, void it and make a new one. If goods came back or you charged too much, open the invoice and create a credit note under More.',
    to: '/invoices',
    link: 'Invoices',
  },
  {
    id: 'payment',
    title: 'How do I record a payment?',
    words: 'record payment received paid customer pay money receipt malipo',
    answer:
      'Open the invoice and choose Record payment. If the payment is on a bank or M-Pesa statement you imported, match it there instead, so you do not enter it twice.',
    to: '/payments/received',
    link: 'Payments received',
  },
  {
    id: 'expense',
    title: 'How do I record an expense?',
    words: 'record expense spend spent receipt fuel airtime cost matumizi photo',
    answer:
      "Choose New, then Expense. You can add a photo of the receipt. Put in the supplier's eTIMS invoice number too, because KRA may refuse the cost without one.",
    to: '/expenses?new=1',
    link: 'Record expense',
  },
  {
    id: 'bill',
    title: "How do I add a supplier's bill?",
    words: 'bill supplier add vendor owe pay later purchase',
    answer: 'Choose New, then Bill, for something you will pay for later. When you pay, open the bill and choose Record payment.',
    to: '/bills/new',
    link: 'New bill',
  },
  {
    id: 'lpo',
    title: 'How do I send an LPO?',
    words: 'lpo purchase order local supplier delivery goods',
    answer:
      'Choose New, then Purchase order. Issue it and email it to the supplier. When the goods come, open the order and choose Create bill. You can bill a part delivery and the rest later.',
    to: '/orders',
    link: 'Purchase orders',
  },
  {
    id: 'delivery',
    title: 'How do I print a delivery note?',
    words: 'delivery note goods sign customer transport',
    answer: 'Open a posted invoice, choose More, then Delivery note. It lists what you delivered without prices, with room to sign.',
    to: '/invoices',
    link: 'Invoices',
  },
  {
    id: 'statement',
    title: 'How do I send a customer statement?',
    words: 'statement customer account balance send supplier',
    answer: 'Open Customers and click the name. Choose the dates, then Download PDF.',
    to: '/customers',
    link: 'Customers',
  },
  {
    id: 'bank',
    title: 'How do I import a bank or M-Pesa statement?',
    words: 'import bank mpesa m-pesa statement csv match reconcile upload till paybill',
    answer:
      'Open Banking, choose the account, then Import statement. Use a CSV file, so save Excel statements as CSV first. Hesabu then suggests a match for each line. Importing the same days twice is safe.',
    to: '/banking',
    link: 'Banking',
  },
  {
    id: 'mpesa',
    title: 'Can customers pay by M-Pesa?',
    words: 'mpesa m-pesa prompt stk till paybill customers pay connect safaricom daraja',
    answer:
      "Yes. The owner connects a paybill or till under Settings, Connections, with details from Safaricom's Daraja portal. You can then send a payment prompt from an invoice, and paybill payments are recorded by themselves.",
    to: '/connections',
    link: 'Connections',
  },
  {
    id: 'cards',
    title: 'Can customers pay by card?',
    words: 'card cards visa mastercard paystack online credit debit customers pay',
    answer:
      'Yes. The owner connects a Paystack account under Settings, Connections. Customers then see a card button on the invoice link you send them. The payment and the Paystack fee are recorded once Paystack confirms it.',
    to: '/connections',
    link: 'Connections',
  },
  {
    id: 'etims',
    title: 'Does it work with KRA eTIMS?',
    words: 'etims kra tims electronic tax invoice connect oscu approve comply',
    answer:
      "It can send invoices to KRA's eTIMS system, but KRA must approve the software first. Until the owner sees Live under Connections, invoices from Hesabu are not eTIMS tax invoices.",
    to: '/connections',
    link: 'Connections',
  },
  {
    id: 'etims-stock',
    title: 'How do I tell KRA about my stock?',
    words: 'etims kra stock goods movement quantity inventory products class',
    answer:
      'The owner ticks Report stock under Connections, KRA eTIMS. Hesabu then sends what you have now, and after that everything you buy, sell, lose or take back. Each product needs a KRA item class, its own or that of its income account.',
    to: '/connections',
    link: 'Connections',
  },
  {
    id: 'etims-purchases',
    title: 'How do I accept invoices my suppliers sent to KRA?',
    words: 'etims kra purchases accept confirm supplier invoice match approve bring',
    answer:
      'The owner turns it on under Connections, KRA eTIMS. Then open Purchases, From KRA. Match each invoice with your bill or expense, or make a bill from it. KRA is told only about the ones you accept.',
    to: '/kra-invoices',
    link: 'Invoices from KRA',
  },
  {
    id: 'etims-costs',
    title: 'Why do I need eTIMS numbers on expenses?',
    words: 'etims number expenses costs supplier invoice refuse deduct why need missing',
    answer:
      'From the 2026 year of income, KRA accepts a cost only if an eTIMS invoice supports it, apart from exceptions such as salaries, imports and bank interest. Reports shows which costs have no number.',
    to: '/reports?r=no-etims',
    link: 'Costs without an eTIMS invoice',
  },
  {
    id: 'vat-return',
    title: 'How do I prepare my VAT return?',
    words: 'vat return file prepare vat3 kra details purchases sales itax submit',
    answer:
      'Open Reports, then VAT return details. It lists every sale and purchase with PINs and invoice numbers, and you can download both lists. Compare them with what KRA has filled in on iTax. The return is due by the 20th of the next month, even if it is nil.',
    to: '/reports?r=vat-lines',
    link: 'VAT return details',
  },
  {
    id: 'dates',
    title: 'When are Kenyan taxes due?',
    words: 'when due date deadline paye vat nssf shif sha housing levy tax filing dates calendar kodi',
    answer:
      'PAYE, Housing Levy, NITA, NSSF and SHIF are due by the 9th of the next month. VAT and turnover tax are due by the 20th. Withholding tax is due within 5 working days of paying the supplier. The Taxes page shows your own dates.',
    to: '/taxes',
    link: 'Taxes',
  },
  {
    id: 'tot',
    title: 'What is turnover tax?',
    words: 'turnover tax tot small business 1.5 percent instead vat',
    answer:
      'It is 1.5% of gross sales, for businesses that sell between 1 million and 25 million shillings a year and are not registered for VAT. Choose it under Settings, Taxes, and Hesabu works out the amount. Ask your accountant which tax fits you.',
    to: '/settings/vat',
    link: 'Tax settings',
  },
  {
    id: 'payroll',
    title: 'How do I run payroll?',
    words: 'run payroll pay salary salaries staff employees payslip wages mshahara paye',
    answer:
      'Add each person under Employees, then choose Run payroll on the Payroll page. Hesabu works out PAYE, NSSF, SHIF and Housing Levy. Check the draft, then post it to make the payslips.',
    to: '/payroll',
    link: 'Payroll',
  },
  {
    id: 'files',
    title: 'How do I get the NSSF, SHA and PAYE files?',
    words: 'nssf sha shif paye file download upload p10 return bank list salaries',
    answer:
      'Post the payroll, open it, and choose Downloads. The NSSF file follows its published template. Copy the PAYE and SHA details into the official templates, because their exact upload layouts were not confirmed.',
    to: '/payroll',
    link: 'Payroll',
  },
  {
    id: 'p9',
    title: 'Where are the P9 forms?',
    words: 'p9 p9a form employee tax deduction card year annual',
    answer:
      'Open Payroll and tax, then P9 forms. Choose the year and download one for each employee. They need it to file their own return by 30 June.',
    to: '/payroll/p9',
    link: 'P9 forms',
  },
  {
    id: 'share',
    title: 'How do I send a customer a link?',
    words: 'share link whatsapp send customer online view open accept tuma kiungo',
    answer:
      'Open a posted invoice, quote or credit note and choose Share link. Copy the link or send it on WhatsApp. The customer needs no account and sees only that document. The same place turns the link off.',
    to: '/invoices',
    link: 'Invoices',
  },
  {
    id: 'repeat-costs',
    title: 'Can rent and other costs record themselves?',
    words: 'repeat recurring rent internet standing order automatic every month regular themselves costs',
    answer:
      'Yes. Under Purchases, open Recurring and choose New recurring cost. Pick an expense if the money leaves on the day, or a bill if you pay later. It is then recorded on each date.',
    to: '/recurring-costs',
    link: 'Recurring costs',
  },
  {
    id: 'best-sellers',
    title: 'What sells best, and who buys the most?',
    words: 'best selling sells seller product top popular buys most customers sales report',
    answer:
      'Open Reports, then Sales by product or Sales by customer, and choose the dates. For goods you keep in stock you also see the cost and the profit. Choose a product on each invoice line, or the sale is counted under No product chosen.',
    to: '/reports?r=sales-by-product',
    link: 'Sales by product',
  },
  {
    id: 'account-page',
    title: 'Can a customer see everything they owe in one place?',
    words: 'account page everything owe all invoices one place balance portal customer',
    answer:
      'Yes. Open the customer and choose Share their page. It is one private link with every invoice and quote, what they owe, and a button to pay it all. It stays up to date, so you send it once.',
    to: '/customers',
    link: 'Customers',
  },
  {
    id: 'many-businesses',
    title: 'I look after several businesses. Can I see them together?',
    words: 'accountant several many businesses clients together deadlines problems one screen',
    answer:
      'Yes. When you can see the books of more than one business, All businesses appears beside Home. It lists the tax deadlines of the next 30 days and what each business needs. Choose one to open it. Each owner invites you from Settings, People.',
    to: '/businesses',
    link: 'All businesses',
  },
  {
    id: 'hours',
    title: 'How do I log hours and bill them?',
    words: 'hours time log timesheet project work billable rate bill job kazi saa',
    answer:
      'Open Projects, then Hours, and choose Log hours. To charge for them, open the project and choose Bill the customer. That makes a draft invoice from the hours and expenses you tick.',
    to: '/time',
    link: 'Hours',
  },
  {
    id: 'follow-up',
    title: 'How do I remember to call a customer?',
    words: 'follow up note remind call customer lead contact person crm',
    answer:
      'Open the customer, write a note and pick a date under Remind me on. It shows on Home when that day comes, until you mark it as done.',
    to: '/customers',
    link: 'Customers',
  },
  {
    id: 'my-payslip',
    title: 'Can employees see their own payslip?',
    words: 'my own payslip payslips see employees portal self service',
    answer:
      'Invite them under Settings, People, with the Staff role. Then edit the employee and choose that person under Signs in as. They then see My leave and payslips, and nothing about anyone else.',
    to: '/payroll/employees',
    link: 'Employees',
  },
  {
    id: 'leave',
    title: 'How does leave work?',
    words: 'leave days annual sick maternity holiday off balance likizo employee',
    answer:
      'Open Payroll and tax, then Leave. Everyone starts with 21 working days a year, earned at 1.75 a month, which is the least the law allows. Record leave there and the balance follows. Staff who sign in can ask for leave, and you approve or decline it on the same page.',
    to: '/leave',
    link: 'Leave',
  },
  {
    id: 'stock',
    title: 'Can it track stock?',
    words: 'stock inventory products count goods bidhaa reorder items',
    answer:
      'Yes. Add products under Products. Buying adds to the count, selling lowers it, and Home tells you when something runs low. It keeps one location only.',
    to: '/products',
    link: 'Products',
  },
  {
    id: 'people',
    title: 'How do I add staff or my accountant?',
    words: 'add staff accountant user people role permission access invite team employee colleague',
    answer:
      'Open Settings, then People. Enter their email and choose a role, then send them the link by WhatsApp or email. A role decides what they can see and change.',
    to: '/settings/people',
    link: 'People',
  },
  {
    id: 'reports',
    title: 'What reports are there?',
    words: 'reports profit loss balance sheet trial financial statements ripoti',
    answer:
      'Profit and loss, balance sheet, trial balance, who owes you, who you owe, VAT, stock value and budget. All come from the same books, so they always agree.',
    to: '/reports',
    link: 'Reports',
  },
  {
    id: 'export',
    title: 'Can I download all my data?',
    words: 'export download data backup leave copy all excel take out',
    answer:
      'Yes. The owner can download everything as spreadsheets under Settings, Your data. It is a good habit to do this every month, besides the automatic backups.',
    to: '/settings/data',
    link: 'Your data',
  },
  {
    id: 'backup',
    title: 'Is there a backup?',
    words: 'backup lose lost crash restore recover server safe',
    answer:
      'The person who runs this site can turn on a daily encrypted backup, kept on the server and in a second place. As the owner you can also download all your data at any time.',
    to: '/settings/data',
    link: 'Your data',
  },
  {
    id: 'phone',
    title: 'Does it work on a phone?',
    words: 'phone mobile android iphone app install simu',
    answer:
      "Yes. Open the site in your phone's browser, then choose Install app or Add to Home screen from its menu. It needs a connection to show your books.",
  },
  {
    id: 'currency',
    title: 'Can I invoice in dollars?',
    words: 'dollar currency foreign usd euro exchange rate abroad',
    answer: 'Yes. Turn on Other currencies under Settings, What you use. You type the exchange rate, and your books stay in shillings.',
    to: '/settings/features',
    link: 'What you use',
  },
  {
    id: 'lock',
    title: 'How do I close a month?',
    words: 'close lock period month year end books stop changes',
    answer:
      'Open Settings, Business, and set "Books closed up to". Nothing can then be posted on or before that date. Do it after you file your returns.',
    to: '/settings/business',
    link: 'Business details',
  },
  {
    id: 'accountant',
    title: 'Do I still need an accountant?',
    words: 'accountant need replace auditor advice professional legal',
    answer:
      'Yes, for advice and for checking your returns. Hesabu does the recording and the sums. It does not know everything about your situation, and it does not file returns for you.',
  },
  {
    id: 'import',
    title: 'How do I bring in my old records?',
    words: 'import bring move migrate quickbooks sage excel csv spreadsheet old records opening balances customers products list upload',
    answer:
      'Save each list from your old system as a CSV file, then choose it under Import. Do customers, suppliers and products first, then unpaid invoices and bills, and account balances last. Nothing goes in until every row is right.',
    to: '/import',
    app: true,
  },
  {
    id: 'till',
    title: 'How do I sell over the counter?',
    words: 'till pos counter sell shop barcode scanner receipt cash change kaunta duka',
    answer:
      'Add a till, open it with the cash in the drawer, then scan or tap what the customer buys and take the payment. It works without internet while the till is open, and sends the sales later. Close it at the end of the day and count the cash.',
    to: '/till',
    app: true,
  },
  {
    id: 'reminders',
    title: 'How do I remind customers to pay?',
    words: 'remind reminder chase late unpaid sms text whatsapp email follow up kumbusha deni',
    answer:
      'Turn on reminders under Settings to follow up unpaid invoices by email or text message on the days you choose. To send one by hand, also by WhatsApp, open the invoice and choose More, then Remind the customer.',
    to: '/settings/reminders',
    app: true,
  },
  {
    id: 'approvals',
    title: 'How do approvals work?',
    words: 'approve approval second person limit two people sign off control fraud idhini',
    answer:
      'The owner sets an amount under People. Payments, expenses, payroll and loans of that amount or more then wait until an owner, or someone the owner chose, agrees. Nobody can approve their own request.',
    to: '/approvals',
    app: true,
  },
  {
    id: 'loans',
    title: 'How do I record a staff loan, HELB or SACCO?',
    words: 'staff loan advance helb sacco deduction salary mkopo employee',
    answer:
      'Open Loans under Payroll and tax. Enter the amount and what to take each month. It comes off every payslip by itself, and an advance or a loan stops when it is finished.',
    to: '/payroll/loans',
    app: true,
  },
  {
    id: 'overtime',
    title: 'How do I pay overtime?',
    words: 'overtime hours extra sunday holiday rate',
    answer:
      'Edit the payslip in the draft payroll and choose Add overtime. An hour is the basic pay divided by 225, at 1.5 times on normal days and 2 times on rest days and public holidays.',
    to: '/payroll',
    app: true,
  },
  {
    id: 'assets',
    title: 'How do I record a vehicle or a computer?',
    words: 'asset depreciation vehicle machine computer furniture car equipment mali',
    answer:
      'Add it under Assets with its cost and how long it will last. Depreciation is posted after each month ends, and when you sell it the gain or loss is worked out.',
    to: '/fixed-assets',
    app: true,
  },
  {
    id: 'branches',
    title: 'How do I follow more than one shop?',
    words: 'branch shop store location outlet stock transfer move tawi matawi',
    answer:
      'Add branches under Settings. You can then choose one on invoices, bills and expenses, move stock between them, and see profit for each in the profit and loss report.',
    to: '/settings/branches',
    app: true,
  },
  {
    id: 'expiry',
    title: 'How do I follow expiry dates?',
    words: 'expiry expire batch medicine food date shelf kuisha',
    answer:
      'Tick "Follow batches and expiry dates" on the product. Enter the batch and date on each bill. What expires first is sold first, and expired goods cannot be sold.',
    to: '/products/places',
    app: true,
  },
  {
    id: 'suppliercredit',
    title: 'A supplier gave me a credit note. What do I do?',
    words: 'supplier credit note return goods back refund bill overcharged',
    answer:
      'Open the bill, choose More, then Record a supplier credit. Use it on a bill you still owe, or record the money if they pay you back.',
    to: '/supplier-credits',
    app: true,
  },
  {
    id: 'discount',
    title: 'How do I give a discount?',
    words: 'discount punguzo less percent off price reduce',
    answer: 'On an invoice, choose Add a discount and enter the percentage for each line. VAT is worked out after the discount.',
    to: '/invoices/new',
    app: true,
  },
  {
    id: 'cashflow',
    title: 'Why is my profit not the same as my cash?',
    words: 'cash flow profit different why money gone bank statement',
    answer:
      'Profit counts sales when you make them, and cash moves when people pay. The cash flow report shows each reason for the difference.',
    to: '/reports?r=cash-flow',
    app: true,
  },
  {
    id: 'apikey',
    title: 'Can my website add invoices by itself?',
    words: 'api key website connect software integration developer',
    answer:
      'Yes. The owner can make an access key under Connections, with only the rights it needs. The file docs/api.md shows how to use it.',
    to: '/settings/keys',
    app: true,
  },
  {
    id: 'swahili',
    title: 'Is there a Swahili version?',
    words: 'swahili kiswahili language lugha english translate',
    answer: 'Yes. Choose Kiswahili next to your name in the menu. Most screens are translated, and the rest stay in English.',
    app: true,
  },
];

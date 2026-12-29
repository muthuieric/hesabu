# Using Hesabu from other software

The same addresses the screens use are open to your own software, with an **access key**.

## Get a key

Only an owner can make one: Settings, Connections, Access keys. Give it only the rights it needs. You see it once.
A key works in one business. It never reaches settings, people, connections or the full download, and it stops working when you remove it, when it ends, or when the owner who made it leaves.

Treat it like a password. Use it from a server, never from a web page or a phone app, where anyone could read it.

## Send a request

```bash
curl https://books.example.com/api/contacts?kind=customer -H "Authorization: Bearer hk_YOUR_KEY"
```

- Bodies and answers are JSON. Send `Content-Type: application/json`.
- **Money is text**, such as `"1500.00"`, never a number. Dates are `"2026-12-31"`.
- Lists come 50 at a time with `page`, `pages` and `total`. Ask for the next with `&page=2`.

## An invoice from start to finish

```bash
API=https://books.example.com/api; AUTH="Authorization: Bearer hk_YOUR_KEY"; J="Content-Type: application/json"

# 1. The accounts and VAT rates you need ids from. Reading accounts needs "Accounting: view", or copy the id once from an existing invoice.
curl "$API/tax-rates" -H "$AUTH"

# 2. The customer
curl -X POST "$API/contacts" -H "$AUTH" -H "$J" -d '{"kind":"customer","name":"Mama Njeri Shop","phone":"0712345678"}'

# 3. A draft
curl -X POST "$API/documents" -H "$AUTH" -H "$J" -d '{
  "kind":"invoice","contactId":"CUSTOMER_ID","issueDate":"2026-12-29","dueDate":"2027-01-12",
  "lines":[{"description":"Website order 1045","quantity":"2","unitPrice":"750","accountId":"SALES_ACCOUNT_ID","taxRateId":"VAT_ID"}]}'

# 4. Post it. Now it has a number and is in the books.
curl -X POST "$API/documents/INVOICE_ID/post" -H "$AUTH"
```

## Useful addresses

| What | Address | Right needed |
|---|---|---|
| Customers and suppliers | `GET, POST /contacts`, `PUT /contacts/:id` | Sales or purchases |
| Invoices, quotes, bills, orders | `GET /documents?kind=invoice`, `GET, POST, PUT /documents…`, `POST /documents/:id/post` | Sales or purchases |
| Payments | `GET /payments?kind=received`, `POST /payments` | Sales or purchases |
| Expenses | `GET, POST /expenses` | Purchases |
| Products and stock | `GET /items`, `GET /items/report/places` | Stock |
| Reports | `GET /reports/profit-and-loss?from=&to=`, `/balance-sheet?asOf=`, `/cash-flow?from=&to=` | Reports |

For anything else, open the browser's developer tools while you do it in Hesabu, and send the same request.

## Answers that are not success

| Code | Meaning |
|---|---|
| 400 | Something in the request is wrong. `message` says what. |
| 401 | The key is wrong, removed or out of date. |
| 402 | The subscription of this business has ended. Reading still works. |
| 403 | The key does not have that right, or the amount needs a second person to approve it. |
| 409 | It clashes with what is there, such as not enough stock. |
| 429 | Too many requests. Wait the seconds given in `Retry-After`. |

To be safe when a connection drops, look for what you were adding before you send it again. Put your own order number in `reference`, and search for it with `&q=`.

These addresses can change between versions. Read this file again after an upgrade.

## When something is wrong

Every refusal has a `message` that can be shown to a person. When fields are wrong (status 400), `errors` names each one:

```json
{ "message": "Contact: Choose one from the list\nLine 2, unit price: Enter a number like \"1500.00\"",
  "errors": [{ "field": "contactId", "message": "Choose one from the list" }, { "field": "lines.1.unitPrice", "message": "Enter a number like \"1500.00\"" }] }
```

A fault in Hesabu itself (status 500) has a `reference`. The same reference is in the server's log.

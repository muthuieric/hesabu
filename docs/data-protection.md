# Data protection: what to do before other businesses use Hesabu

You will hold names, phone numbers, KRA PINs and salaries. Kenya's Data Protection Act, 2019 applies to you. This is a checklist, not legal advice. Have a lawyer read your
terms and privacy page before you charge anyone.

## Do you have to register?

You register with the Office of the Data Protection Commissioner (ODPC) as a **data processor**, for the records businesses keep with you, and as a **data controller**, for the
accounts of the people who sign in.

As of 29 December 2026, a small organisation is excused only when **both** are true: its yearly turnover is below KES 5 million, **and** it has fewer than 10 employees. Some
kinds of work must register whatever their size. Financial services and direct marketing are among those listed, so ask the ODPC whether accounting software for other businesses counts.
If you are not sure, registering is the safe choice.

- Register at `dataportal.odpc.go.ke`.
- The fee starts at KES 4,000 for the smallest organisations, and is renewed every two years. Check the current amount on the portal.

## Before you open to customers

- [ ] Set `OPERATOR_NAME`, `OPERATOR_ADDRESS` and `CONTACT` in `api/.env`, so the Terms and Privacy pages name you.
- [ ] Have a lawyer read both pages. The words are in `web/src/pages/home/Legal.tsx`. Change the date at the top of that file when you change them.
- [ ] Do a data protection impact assessment. The ODPC has a template. Payroll of many people is a good reason to have one.
- [ ] Sign a data processing agreement with each business. It says that you act only on their instructions, keep the data safe, tell them about a leak, and delete it when they leave.
- [ ] List where the data goes: the server, the backups, Safaricom, Paystack, KRA, your email provider, and Africa's Talking, Cloudinary and Anthropic if used. For any outside Kenya, note why the transfer is allowed.
- [ ] Turn on two-step sign-in for yourself, and keep `deploy/.env` somewhere only you can reach.
- [ ] Practise restoring a backup.

## If someone asks about their data

- **Someone with an account:** they can see and change their own details under Your account.
- **A customer or employee of a business:** send them to that business first, and help the business answer.
- Answer within the time the law gives, and keep a note of what you did.

## If something leaks

1. Stop it: end sessions, change keys, take the server offline if you must.
2. Write down what happened, whose data, and when you found out.
3. Tell the ODPC **within 72 hours** of finding out.
4. Tell the businesses at once, and the people affected as soon as you can.

# Health Direct

Internal system for a pharmacy chain: five pharmacies, three clinics, a dental clinic, a lab and a warehouse. It covers people and roles, products, stock at every site, prices, prescriptions and tills.

Built so far: **phase 1** (roles, sites, products), **phase 2** (branch stock, ledger, transfers, counts, write-offs, prices) and **phase 3** (tills, till orders with pharmacist approval, customers, shop accounts, medical aid, deliveries, refunds) and the **dispensary** (prescriptions, repeats, owings, labels, clinic prescriptions, dangerous drugs register). Still to come: phase 4 (the rest of clinic, dental and lab orders), phase 5 (accounts, purchasing, dashboards) and phase 6 (pilot and hardening).

> Do not use this with real patients, stock or money yet. See [Before going live](#before-going-live).

## Set up on Windows

You need [Node.js 22 or newer](https://nodejs.org) and [PostgreSQL 14 or newer](https://www.postgresql.org/download/windows/). Run these in PowerShell from this folder.

1. Install packages: `npm install`
2. Create a database called `health_direct` in pgAdmin, or with `createdb -U postgres health_direct`.
3. Copy the settings file, then put your database user and password in it: `Copy-Item apps/api/.env.example apps/api/.env`
4. Create the tables: `npm run db:generate`, then `npm run db:migrate`
5. Build: `npm run build`
6. Create the first Super User. Use a password of at least 15 characters:

   ```powershell
   $env:ADMIN_NAME = "Your name"; $env:ADMIN_EMAIL = "you@example.com"; $env:ADMIN_PASSWORD = Read-Host "Password"
   npm run setup:admin -w api
   Remove-Item Env:ADMIN_NAME, Env:ADMIN_EMAIL, Env:ADMIN_PASSWORD
   ```

7. Start it in two windows with `npm run dev:api` and `npm run dev:web`, then open http://localhost:5173.

On macOS or Linux the steps are the same, with `cp` and `export` in place of the PowerShell commands.

### Try it with sample data first

`npm run staff:setup`, then `npm run staff:start`, then open http://127.0.0.1:3117. This makes a separate test area with made-up sites and stock, and one account for each role. The sign-in details are in `.staff-test/accounts.txt`. It does not touch your main data.

On the computer where the demo was first set up, `node start-demo.cjs` starts it again at http://127.0.0.1:3118 with its own private database, so PostgreSQL does not have to be installed.

A good first test uses two browser windows. In one, sign in as `pharmacist` and press **Go on duty**. In the other (a private window), sign in as `till`, open the till, find the customer “Sample”, reissue their medicines and send the order. It pops up in the pharmacist's window.

### Updating an existing installation

Back up the database first. Then run `npm install`, `npm run db:generate`, `npm run db:migrate` and `npm run build`. Your people, sites, products, batches, orders and audit trail are carried across:

- Old warehouse accounts become **Super User and Warehouse operator**. Remove one under People & roles once the jobs are split.
- Old branch accounts become **Pharmacist**, or **Clinic staff** if they were at a clinic.
- The warehouse quantity becomes the warehouse's balance. Expired batches go to quarantine.
- A combined "Pharmacy & Clinic" becomes two sites. Clinic 3, the dental clinic, the lab and the warehouse are added with "To be confirmed" as their address.
- Quoted and approved orders go back to "Waiting for supplier" once, so that confirming them reserves the stock.
- Pharmacies start with no stock, because the old version never recorded any. Do an opening count at each one.

## First things to do in the system

1. **Super User:** fill in the real site details, add tills, add everyone.
2. **Warehouse and pharmacists:** complete each product's brand, form, ingredients and packs. Merge duplicates.
3. **Pharmacist:** set how each product may be supplied and its VAT. Nothing can be sold until this is done.
4. **Accounts:** set today's ZiG rate and propose selling prices. **Director:** approve them.
5. **Pharmacists:** count the shelves. Accounts or the Director approves the opening stock.

## How the till works

- **Products** are ranked by demand over the last 30 days, with recent days counting most. Items marked as common are shown next.
- **Customer:** search by surname, or press Anonymous for a sale with only over-the-counter and cosmetic items.
- **Dispensary items, medical aid and every discount** go to the pharmacist on duty at that pharmacy, who can edit, approve or deny. Changing an approved order sends it back for approval.
- **Medical aid:** the pharmacist picks the aid and ticks the covered items. The system works out the split from the aid's policy, and the till collects the rest.

| Button | What it does |
|---|---|
| Save | Keeps the order so that any till at the pharmacy can finish it later |
| Cancel | Clears the sale |
| Reprint | Prints a receipt again, marked COPY |
| Return | Asks for a refund from a receipt. A pharmacist approves it |
| CODN | Cash on delivery. Holds the stock, then records the sale when the driver brings the money |
| Queue | Saves the order with a waiting number |
| Discount | A percentage or an amount, with a reason. The pharmacist authorises it, and the directors see it in the discount log |
| Account | Charges the sale to a shop account, or takes a payment towards one |

### Medical aid policies

Accounts or the Director sets these up under **Medical aids**. Add one entry for each package an aid offers.

- **Percentage:** the aid pays that share of the covered items.
- **Fixed amount per medicine:** the aid pays the amount listed for each pack, never more than the selling price. The customer pays the difference, and all of any pack that is not listed.
- **Spending cap:** can be added to either, for each sale, calendar month or calendar year. It is counted per member number across all pharmacies. Approved orders count at once; cancelled orders and refunds give the amount back.

An approved order keeps its split even if the policy changes. The pharmacist can enter a lower amount left if the aid reports spending elsewhere, and can enter the share by hand for an aid that is not set up.

Accounts opens shop accounts and sets credit limits under Customers. Allergies are shown to pharmacists only.

## How the dispensary works

1. **Find the patient** by surname. Family members share one record; F3 makes someone else the main member.
2. **Choose the doctor**, the date on the prescription and how the patient will pay, then press F2.
3. **Add the medicines.** Enter what was prescribed and what you are giving now. The difference is recorded as owed.
4. Press F2 again. The order goes to the till, ready to pay, and the labels can be printed.

| Key | What it does |
|---|---|
| F2 | Continue, then dispense |
| F3 | Make this person the main member |
| F4 | Add a patient |
| F5 | Notes and allergies |
| F7 | Clear, and start the next patient |
| F8 | Back to the previous patient |
| F9 | Quote, without dispensing |
| F12 | Reprint labels |

- **Repeats** appear 7 days before they are due. Giving one early needs a reason.
- **Owed medicine:** the patient pays only for what they take. The list shows when enough is in stock to finish it.
- **From clinics:** a clinic doctor or nurse, or a dentist, sends a prescription under **Prescriptions**. The pharmacist opens it, can correct it once, and dispenses or declines it. Give people the role "Clinic doctor or nurse" or "Dentist".
- **Labels** are 70 × 35 mm. Change the size in `apps/web/src/style.css` under `@page label`.
- **Drugs register:** lists every movement of products classed as dangerous drugs, with a running balance. It is read from the stock ledger, so it cannot be edited. Pharmacists record their counts beside it.
- "Agrees to SMS messages" is only recorded. No messages are sent yet.

## Rules the system enforces

| Rule | How |
|---|---|
| Nobody approves their own work | Prices, discounts, refunds, cash-ups, write-offs and counts are refused if you raised them |
| Discounts cannot be hidden | Each one that is authorised, removed or denied is written to a log that the database refuses to edit or delete |
| Stock cannot go missing quietly | Every change writes a ledger line that the database refuses to edit or delete. Shortages stay open until someone explains them |
| The same stock is never promised or sold twice | Changes at a site happen one at a time, and confirmed orders reserve their units |
| Expired stock cannot be sold or sent | It moves to quarantine at start-up and every hour. The earliest expiry is always used first |
| Controlled medicines need a pharmacist | The till can sell only the items and quantities that a pharmacist approved |
| A sale is all or nothing | Payment, stock and receipt number are saved together. Sending the same sale twice stores it once |
| The Super User cannot trade | The role manages accounts and sites, and has no access to sales, stock or prices |

Selling prices are in US dollars and include VAT. ZiG is accepted at the latest rate set by Accounts, and each payment keeps the rate it used. Transfers between sites move at cost, with no price to approve. Cost follows the batch; the same batch bought at two prices is averaged.

## Where things are

```
apps/api/src/common      database, sign-in checks, permissions, validation
apps/api/src/auth        sign-in and passwords
apps/api/src/people      people and roles
apps/api/src/sites       sites
apps/api/src/catalogue   products, prices, exchange rate, VAT
apps/api/src/dispensing-bridge.ts   how the counter takes stock (see CONNECTING.md)
apps/api/src/stock       ledger.ts (the only code that changes a balance), stock, orders
apps/api/src/pos         tills, basket prices, orders, customers, sales, refunds, fiscal.ts
apps/api/src/reports     home page, sales report, audit trail
apps/web/src/pages       one file for each screen; till/ holds the parts of the POS
```

- **Adding a permission:** add it to `PERMISSIONS` in `common/access.ts`, check it with `need()`, and give it to roles on the People & roles screen.
- **Changing stock:** call `lockSite()` and then `moveStock()` inside a transaction. Never update `StockBalance` directly.
- **Connecting ZIMRA:** start in `pos/fiscal.ts`. Until then every receipt says it is not a fiscal tax invoice.
- **Offline tills later:** each sale already carries its own key, so a till can store sales and send them again without creating duplicates. What is missing is a local store and a rule for stock sold twice while offline.

## Tests

`npm test` builds the API and runs the whole workflow in a temporary area of your database, which it then deletes. It needs `apps/api/.env`. Run it before every release.

## Before going live

- Decide the ZIMRA route and connect it. Have an accountant confirm the VAT category of each product group.
- Have a pharmacist confirm supply categories and record-keeping against current MCAZ rules, including the layout and contents of the dangerous drugs register.
- Move off free hosting, turn on daily backups, and test restoring one.
- Add two-step sign-in for senior roles, password recovery and monitoring, and get an independent security review.
- Not built yet: SMS messages, supplier orders and invoices, sending claims to medical aids, and clinic orders to a pharmacy.

## Hosting the staff test site

**Render:** connect a private Git repository and create a Blueprint from `render.yaml`. All eleven test accounts (`super`, `director`, `pharmacist`, `pharmacist2`, `till`, `clinic`, `dental`, `lab`, `warehouse`, `accounts` and `doctor`, each `@staff-test.example`) start with the generated `STAFF_PASSWORD` shown in the service's environment settings, and each person must change it at first sign-in. The free database expires 30 days after creation. A test site from the earlier version keeps its two old accounts; delete its database to get all ten.

**Your own server:** with Docker Compose, a DNS name and ports 80 and 443 open, run from this folder:

```sh
(umask 077; set -C; { echo 'STAFF_DOMAIN=test.example.org'; echo "STAFF_DB_PASSWORD=$(openssl rand -hex 32)"; } > deploy/staff/.env)
docker compose -f deploy/staff/compose.yaml up -d --build
docker compose -f deploy/staff/compose.yaml exec app cat /app/.staff-test/accounts.txt
```

Keep `deploy/staff/.env` and the named volumes when you update.

# Connecting the dispensing module

This is for the developer building dispensing. The stock side is ready in `apps/api/src/dispensing-bridge.ts`. You build everything the counter needs, and call the bridge whenever medicine is sold.

## Who owns what

| Dispensing module (you) | Stock system (already here) |
| --- | --- |
| Patients, prescriptions, labels | Products, batches, expiry dates and bins |
| Prices, payments, receipts | Branch stock and every stock movement |
| Your own sale number | Branches, staff accounts and sign-in |
| Counter screens | Reorder figures, stock cards and the audit trail |

## Five rules

1. **Never write to the stock tables.** That means `Product`, `StockBatch`, `BranchBalance`, `Movement`, `Dispensing` and `DispensingReversal`. Read them if you need to. Change stock only through the bridge.
2. **Do not keep your own stock count.** Ask the bridge each time.
3. **Give each sale one reference and save it before you send it.** If you get no answer, send the same reference again. Stock is only deducted once. A new reference means a new sale.
4. **Never send patient details to the bridge.** Not in the reference and not in the reason. Both are visible to warehouse staff and directors.
5. **Record the batch that was handed over.** Leave out `batchId` and the bridge picks the earliest expiry. Staff must then take the batches it returns. If staff scan or choose a batch, send its `batchId`.

## Recommended: build inside this project

Add your module under `apps/api/src/` and your screens under `apps/web/src/`. You can then save the sale and deduct the stock in one transaction, so you never have one without the other.

```ts
import { Body, Controller, Headers, Post } from '@nestjs/common';
import { body, current, prisma } from './shared';
import { dispenseStock } from './dispensing-bridge';

@Controller('counter')
export class CounterController {
  @Post('sales')
  async complete(@Headers('authorization') auth: string, @Body() input: unknown) {
    const user = await current(auth); // the signed-in branch employee
    const data = body(input); // check your own fields here
    return prisma.$transaction(async (tx) => {
      const stock = await dispenseStock(tx, user, {
        reference: data.reference,
        lines: data.lines, // [{ productId, quantity, batchId? }]
      });
      if (stock.replayed) return stock; // already saved by an earlier attempt
      // Save your own sale, payment and prescription here with tx.
      // Link your table to stock.id (Dispensing.id). If this throws, the stock goes back too.
      return stock;
    });
  }
}
```

Then add `CounterController` to `controllers` in `apps/api/src/app.module.ts`. Do not name your route `dispensing`, because the bridge uses it.

For your tables, add models to `apps/api/prisma/schema.prisma` and a new folder in `apps/api/prisma/migrations/`. Do not edit an existing migration. For a link to a sale, use a unique `dispensingId` that points to `Dispensing.id`.

Do not take payment by card or mobile money inside the transaction, since it can be slow. Complete the payment first, then save the sale. If stock is short at that point, refund the payment.

## If it has to be a separate application

Call these from your server, not from the browser: the API only accepts browser calls from its own web app. Send `Authorization: Bearer <token>` with the token of the employee at the counter. Prefix paths with `/api` on the hosted version. Locally the API is `http://localhost:3107`.

To get a token, `POST /auth/login` with `{ "email", "password" }` and read `token`. Two things to plan for:

- A token stops working after 30 minutes without use, or 8 hours in total. You then get a 401.
- Some accounts allow only one session. Signing in to your application signs that person out of the stock system. Sharing one sign-in avoids this, which is another reason to build inside this project.

You also need to handle the case where stock is deducted but your own save fails. Save the sale as pending first, call the bridge, then mark it complete. On start-up, resend anything still pending with the same reference.

### Look up stock

`GET /dispensing/stock?q=para`

```json
{
  "asOf": "2026-12-27T08:00:00.000Z",
  "branchId": "…",
  "products": [
    {
      "productId": "…", "name": "Paracetamol", "strength": "200mg", "unit": "tablets", "category": "…",
      "available": 38,
      "batches": [
        { "batchId": "…", "batchNumber": "P-1", "expiryDate": "2028-01-31", "quantity": 38, "bin": "B1" }
      ]
    }
  ]
}
```

This covers the employee's own branch only. Expired stock and stock without a bin are left out, so a product can show `0`. The figure is not a reservation, and is checked again at the sale. Quantities are always whole numbers in the product's `unit`.

### Record a sale

`POST /dispensing/sales`

```json
{ "reference": "CHN-000123", "lines": [{ "productId": "…", "quantity": 20 }] }
```

The answer is 201 with the batches deducted. All lines are deducted, or none are.

```json
{
  "id": "…", "reference": "CHN-000123", "branchId": "…",
  "recordedBy": "…", "recordedAt": "2026-12-27T08:01:00.000Z",
  "lines": [
    { "productId": "…", "name": "Paracetamol", "strength": "200mg", "unit": "tablets",
      "batchId": "…", "batchNumber": "P-1", "expiryDate": "2028-01-31", "bin": "B1",
      "quantity": 20, "reversed": 0 }
  ],
  "reversals": [],
  "replayed": false
}
```

`replayed: true` means this reference was already recorded and nothing was deducted again. References are 1–64 letters, numbers, hyphens or underscores, and are unique within a branch.

### Look up a sale

`GET /dispensing/sales/CHN-000123` gives the same shape without `replayed`.

### Reverse a sale

`POST /dispensing/sales/CHN-000123/reverse`

```json
{ "reference": "CHN-000123-R1", "reason": "Not collected", "lines": [{ "batchId": "…", "quantity": 5 }] }
```

Leave out `lines` to reverse everything that remains. The reversal has its own reference, and is safe to repeat in the same way. Inside this project, call `reverseDispensing(tx, user, saleReference, input)`.

**Only reverse units that never left the counter**, such as an uncollected order or a typing mistake. The units go straight back on sale. Do not use it for medicine a patient brings back, because nobody can tell how it was stored. Refund the patient in your module and leave the stock alone. The stock side of patient returns will be added separately.

## Errors

Every error has `statusCode` and `message`. Show `message` to staff. The 409 errors below also have a `code` for your program to check.

| Status | Code | What to do |
| --- | --- | --- |
| 400 | | Correct the request. Do not repeat it unchanged. |
| 401 | | Ask the employee to sign in, then send the same reference. |
| 403 | | Only branch accounts can sell. The account may also need to change its password first. |
| 404 | | The product or sale was not found at this branch. |
| 409 | `INSUFFICIENT_STOCK` | Show `available` for `productId` and let staff change the quantity. |
| 409 | `REFERENCE_USED` | The reference already belongs to something else. Look it up before going further. |
| 409 | `REVERSAL_TOO_LARGE` | Show `remaining` for `batchId`. |
| 409 | `ALREADY_REVERSED` | Nothing is left to reverse. |
| 5xx or no answer | | Send exactly the same request again with the same reference. |

## Not covered yet

Agree these with the stock side before you build around them:

- selling while offline
- controlled medicines and their running balance
- batch recall, which will block sales of a recalled batch
- supervisor approval for reversals
- barcodes on products
- selling prices, which the stock system does not hold

## Try it

Follow the setup in the [README](README.md), then sign in with a branch account that has stock.

```sh
API=http://localhost:3107
TOKEN=… # from POST /auth/login
curl -s "$API/dispensing/stock?q=para" -H "Authorization: Bearer $TOKEN"
curl -s "$API/dispensing/sales" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"reference":"TEST-1","lines":[{"productId":"…","quantity":1}]}'
```

Run the second command twice. The second answer says `"replayed":true` and the stock does not change. The sale then shows under **Movements** in the web app.

`npm run check:group` tests the bridge along with the rest of the stock system. Run it before sending your changes. The bridge examples are in `apps/api/scripts/check-dispensing.cjs`.

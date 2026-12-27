# Connecting the till and dispensary to the stock system

For whoever joins these modules to the stock backend described in `DISPENSING-GUIDE.md`. That backend was not available when this was written, so everything here follows the guide and has been tested against a stand-in.

## What to replace

1. Replace `apps/api/src/dispensing-bridge.ts` with the real one. The stand-in exports the same `dispenseStock(tx, user, { reference, lines })` and `reverseDispensing(tx, user, saleReference, input)`, and gives the same answers and error codes.
2. Check `apps/api/src/pos/counter-stock.ts`. It is the only file that calls the bridge or reads stock levels for the counter. Point `onShelf`, `dispensed` and `batchesFor` at the real tables or endpoints.
3. Move our tables into the real project with new migrations. Drop the stand-in's `Dispensing`, `DispensingLine` and `DispensingReversal`.
4. Run `npm test`. The section "The stock bridge keeps the promises in DISPENSING-GUIDE.md" checks replays, short stock, reversals and that no patient details cross over.

## How each rule in the guide is kept

| Rule | Where |
|---|---|
| Never write to the stock tables | No file in `pos/` writes to them |
| No stock count of our own | `onShelf` reads it each time, and the bridge checks again at the sale |
| One reference for each sale | The receipt number, or `D-<order>-<version>` for a delivery. The sale and the deduction are one transaction, so neither exists without the other. The till's own key stops a repeated request from making a second sale |
| No patient details | Only product ids, quantities, our reference and one of two fixed reasons are sent |
| Record the batch | The batches the bridge returns are saved on each receipt line |
| Reverse only what never left the counter | Refunds ask this for each item. Medicine a patient brings back is refunded, and the stock is left alone |

## What differs, and must be agreed

- **Branch of the user.** Our staff can work at more than one pharmacy, so we pass `{ id, branchId }` with the pharmacy they are working at. The guide's `user` comes from `current(auth)` and has one branch.
- **Deliveries.** The guide has no reservations, so stock is deducted when the driver leaves and reversed if the parcel comes back unopened.
- **Dangerous drugs.** The guide does not cover them yet. Our register reads the movement ledger; it needs the real `Movement` table and a way to tell which products are dangerous drugs.
- **Cost prices.** Our margin report needs the unit cost of each batch.
- **Products and prices.** We use our own products, packs and selling prices. The two product lists must become one, with prices kept on our side.
- **Accounts and sites.** The guide says the stock system owns these. We have our own, with roles for each site. Choose one.
- Also open in the guide: offline selling, batch recall, supervisor approval for reversals, and barcodes.

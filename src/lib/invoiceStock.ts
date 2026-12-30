import type { HydratedDocument } from "mongoose";
import type { InvoiceDoc } from "@/models/Invoice";
import { Product } from "@/models/Product";
import { Sale } from "@/models/Sale";
import { applyStock } from "@/lib/inventory";
import { invoiceHoldsStock } from "@/lib/invoiceStatus";
import { findShortages, shortageMessage } from "@/lib/stockCheck";

type InvoiceDocument = HydratedDocument<InvoiceDoc>;
type Line = { productId?: unknown; name: string; qty: number };

// Invoice ⇄ inventory:
//   unpaid / partial / overdue / paid → the customer has the goods, stock is out.
//   draft (or deleted)                → the goods are still in the shop.
// invoice.stockItems records what THIS invoice has taken out, so stock moves
// exactly once no matter how often the invoice is edited or its status changes.

// Total quantity per product (free-text lines have no product, so no stock).
function totalsByProduct(lines: Line[]) {
  const totals = new Map<string, { name: string; qty: number }>();
  for (const line of lines) {
    if (!line.productId) continue;
    const id = String(line.productId);
    const entry = totals.get(id);
    if (entry) entry.qty += line.qty;
    else totals.set(id, { name: line.name, qty: line.qty });
  }
  return totals;
}

// An invoice can only be made for goods that are in the shop. Returns the reason
// to refuse it, or null when there is enough. `covered` = what it already has.
export async function stockProblem(lines: Line[], covered: Line[] = []): Promise<string | null> {
  const ids = lines.map((l) => l.productId).filter(Boolean);
  const typedNames = lines.filter((l) => !l.productId).map((l) => l.name.trim());
  const products = await Product.find({
    $or: [{ _id: { $in: ids } }, { name: { $in: typedNames } }],
  })
    .collation({ locale: "en", strength: 2 }) // names match in any letter case
    .select("name stockQty")
    .lean();
  const shortages = findShortages(lines, covered, products);
  return shortages.length > 0 ? shortageMessage(shortages) : null;
}

// Invoices from before stockItems existed only took stock out when paid, i.e.
// when their linked sale is completed. Call this BEFORE changing the invoice or
// its sale, while the sale still shows what was deducted.
export async function ensureStockRecord(invoice: InvoiceDocument) {
  if (invoice.stockItems) return;
  const sale = invoice.saleId ? await Sale.findById(invoice.saleId) : null;
  const taken = sale?.status === "completed" ? totalsByProduct(sale.items) : new Map();
  invoice.set(
    "stockItems",
    [...taken].map(([productId, { name, qty }]) => ({ productId, name, qty, deducted: qty }))
  );
}

// Move inventory so it matches the invoice's current status and line items.
// Only the difference moves, so calling it again changes nothing.
export async function syncInvoiceStock(invoice: InvoiceDocument) {
  await settleStock(invoice, invoiceHoldsStock(invoice.status) ? invoice.items : []);
}

// Put everything this invoice took out back on the shelf (return / delete).
export async function releaseInvoiceStock(invoice: InvoiceDocument) {
  await settleStock(invoice, []);
}

async function settleStock(invoice: InvoiceDocument, lines: Line[]) {
  await ensureStockRecord(invoice);
  const wanted = totalsByProduct(lines);
  const held = new Map(
    (invoice.stockItems ?? []).map((s) => [
      String(s.productId),
      { name: s.name, qty: s.qty, deducted: s.deducted },
    ])
  );

  for (const id of new Set([...held.keys(), ...wanted.keys()])) {
    const want = wanted.get(id)?.qty ?? 0;
    const name = wanted.get(id)?.name ?? held.get(id)?.name ?? "";
    const before = held.get(id) ?? { name, qty: 0, deducted: 0 };
    if (want === before.qty) continue;

    // Stock never goes below zero, so `deducted` can be less than `qty`. Only
    // what really left is given back; otherwise a return would invent stock.
    const change =
      want > before.qty ? before.qty - want : Math.max(0, before.deducted - want);
    let moved = 0;
    const product = change !== 0 ? await Product.findById(id) : null;
    if (product) {
      const result = await applyStock(
        product,
        change,
        change < 0 ? "invoice-sale" : "invoice-cancelled",
        { reference: invoice.number, bumpSold: true, note: name }
      );
      moved = result.change;
    }
    held.set(id, { name, qty: want, deducted: before.deducted - moved });
  }

  invoice.set(
    "stockItems",
    [...held]
      .filter(([, h]) => h.qty > 0)
      .map(([productId, h]) => ({ productId, ...h }))
  );
  await invoice.save();
}

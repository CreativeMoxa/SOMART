import { invoiceHoldsStock } from "@/lib/invoiceStatus";

// One rule for "is there enough in the shop for this invoice?", used by the
// invoice screen and by the server. Client-safe (no DB imports).

type StockLine = { productId?: unknown; name: string; qty: number };
type StockProduct = { _id: unknown; name: string; stockQty?: number };
type InvoiceLike = { status: string; items: StockLine[]; stockItems?: StockLine[] | null };

export type Shortage = { productId: string; name: string; left: number };

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// The product a line is about. A typed line that is not linked, but has exactly
// the name of a product, still means that product.
export function productForLine<P extends StockProduct>(line: StockLine, products: P[]): P | undefined {
  if (line.productId) return products.find((p) => String(p._id) === String(line.productId));
  return products
    .filter((p) => sameName(p.name, line.name))
    .sort((a, b) => (b.stockQty ?? 0) - (a.stockQty ?? 0))[0];
}

function quantities(lines: StockLine[], products: StockProduct[]) {
  const totals = new Map<string, number>();
  for (const line of lines) {
    const product = productForLine(line, products);
    if (!product) continue;
    const id = String(product._id);
    totals.set(id, (totals.get(id) ?? 0) + line.qty);
  }
  return totals;
}

// What a saved invoice already has, so editing it never asks for it again: the
// goods it took out of stock or, while it stays a draft, its own lines.
export function linesAlreadyCovered(invoice: InvoiceLike, nextStatus: string): StockLine[] {
  if (!invoiceHoldsStock(nextStatus)) return invoice.items;
  // Paid invoices from before stockItems existed took all their lines out.
  const taken = invoice.stockItems ?? (invoice.status === "paid" ? invoice.items : []);
  return [...taken, ...invoice.items.filter((i) => !i.productId)];
}

// Products these lines need more of than the shop has left.
export function findShortages(
  lines: StockLine[],
  covered: StockLine[],
  products: StockProduct[]
): Shortage[] {
  const before = quantities(covered, products);
  const shortages: Shortage[] = [];
  for (const [id, qty] of quantities(lines, products)) {
    const needed = qty - (before.get(id) ?? 0);
    const product = products.find((p) => String(p._id) === id);
    const left = Math.max(0, product?.stockQty ?? 0);
    if (product && needed > 0 && needed > left) shortages.push({ productId: id, name: product.name, left });
  }
  return shortages;
}

export function shortageMessage(shortages: Shortage[]): string {
  const soldOut = shortages.filter((s) => s.left === 0).map((s) => s.name);
  const low = shortages.filter((s) => s.left > 0).map((s) => `${s.name} (only ${s.left} left)`);
  return [
    soldOut.length > 0 ? `Out of stock: ${soldOut.join(", ")}.` : "",
    low.length > 0 ? `Not enough stock: ${low.join(", ")}.` : "",
    "Restock before making this invoice.",
  ]
    .filter(Boolean)
    .join(" ");
}

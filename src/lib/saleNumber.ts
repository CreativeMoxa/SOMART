import type { Model } from "mongoose";
import { Invoice } from "@/models/Invoice";
import { Sale } from "@/models/Sale";

// An invoice and its sale share one number: INV-000760 ⇄ SAL-000760. Both kinds
// of document therefore draw from a single sequence, so a direct sale can never
// take a number that a later invoice's sale needs.

async function lastNumber(model: Model<{ number: string }>, prefix: string): Promise<number> {
  // Only the 6-digit format sorts correctly; the few 4-digit ones are the oldest.
  const doc = await model
    .findOne({ number: { $regex: `^${prefix}-\\d{6}$` } })
    .sort({ number: -1 })
    .select("number")
    .lean<{ number: string }>();
  return doc ? Number(doc.number.slice(prefix.length + 1)) : 0;
}

/** The next free number for an invoice ("INV") or a direct sale ("SAL"). */
export async function nextSharedNumber(prefix: "INV" | "SAL"): Promise<string> {
  const [invoice, sale] = await Promise.all([
    lastNumber(Invoice as unknown as Model<{ number: string }>, "INV"),
    lastNumber(Sale as unknown as Model<{ number: string }>, "SAL"),
  ]);
  return `${prefix}-${String(Math.max(invoice, sale) + 1).padStart(6, "0")}`;
}

/** The sale number that matches an invoice. */
export async function saleNumberFor(invoiceNumber: string): Promise<string> {
  const number = invoiceNumber.replace(/^INV-/, "SAL-");
  // Some old sales carry another invoice's number; never fail because of them.
  const taken = await Sale.exists({ number });
  return taken ? nextSharedNumber("SAL") : number;
}

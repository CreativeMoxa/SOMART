import type { HydratedDocument } from "mongoose";
import { Invoice, type InvoiceDoc } from "@/models/Invoice";
import { Product } from "@/models/Product";
import { Sale } from "@/models/Sale";
import { saleNumberFor } from "@/lib/saleNumber";
import { computeProfit, round2 } from "@/lib/profit";
import { releaseInvoiceStock } from "@/lib/invoiceStock";
import { normalizePaymentMethod } from "@/lib/payment";

type InvoiceDocument = HydratedDocument<InvoiceDoc>;

// Invoice ⇄ Sale (money only — stock is handled in invoiceStock.ts):
// every invoice has one linked sale from the moment it is created, with the same
// number and the same details.
//   Invoice paid            → its sale is "completed" and counts as revenue.
//   Invoice draft/unpaid/…  → its sale is "pending" and counts nowhere.
// Safe to call after any change to the invoice; it creates a missing sale too.
export async function syncInvoiceSale(invoice: InvoiceDocument) {
  const paid = invoice.status === "paid";
  const sale = invoice.saleId ? await Sale.findById(invoice.saleId) : null;

  // The sale INHERITS the invoice's profit snapshot; it never recalculates it.
  if (!sale || sale.awaitingFirstPayment) await ensureInvoiceProfitSnapshot(invoice);

  const details = {
    items: invoice.items.map((item) => ({
      productId: item.productId ?? null,
      name: item.name,
      price: item.price,
      qty: item.qty,
      costPrice: item.costPrice ?? 0,
      profitAmount: item.profitAmount ?? 0,
      markupPercent: item.markupPercent ?? 0,
      marginPercent: item.marginPercent ?? 0,
      category: item.category ?? "",
      brand: item.brand ?? "",
    })),
    customerId: invoice.customerId,
    customerName: invoice.customerName || "Walk-in",
    subtotal: invoice.subtotal,
    discount: invoice.discount ?? 0,
    total: invoice.total,
    totalCost: invoice.totalCost ?? 0,
    profit: invoice.profit ?? 0,
    paymentMethod: normalizePaymentMethod(invoice.paymentMethod),
    source: invoice.source ?? "walk-in",
    customerType: invoice.customerType ?? "retail",
    status: paid ? ("completed" as const) : ("pending" as const),
  };

  if (sale) {
    if (paid && sale.awaitingFirstPayment) {
      sale.createdAt = new Date();
      sale.awaitingFirstPayment = false;
    }
    sale.set(details);
    await sale.save();
  } else {
    const created = await Sale.create({
      ...details,
      number: await saleNumberFor(invoice.number),
      awaitingFirstPayment: !paid,
      invoiceId: invoice._id,
      note: `Payment of invoice ${invoice.number}`,
    });
    invoice.saleId = created._id;
  }
  await invoice.save();
}

// Legacy invoices (created before profit tracking) have no cost snapshot.
// Fill it in once from current product costs so the sale inherits real numbers.
async function ensureInvoiceProfitSnapshot(invoice: InvoiceDocument) {
  const alreadyHasSnapshot =
    (invoice.totalCost ?? 0) > 0 ||
    invoice.items.some((i) => (i.costPrice ?? 0) > 0 || (i.profitAmount ?? 0) > 0);
  if (alreadyHasSnapshot) return;

  let totalCost = 0;
  let grossProfit = 0;
  for (const item of invoice.items) {
    let costPrice = 0;
    let category = item.category ?? "";
    let brand = item.brand ?? "";
    if (item.productId) {
      const product = await Product.findById(item.productId)
        .select("costPrice category brand")
        .lean();
      if (product) {
        costPrice = Math.max(0, product.costPrice ?? 0);
        category = product.category ?? "";
        brand = product.brand ?? "";
      }
    }
    const { profitAmount, markupPercent, marginPercent } = computeProfit(
      item.price,
      costPrice
    );
    item.costPrice = costPrice;
    item.profitAmount = profitAmount;
    item.markupPercent = markupPercent;
    item.marginPercent = marginPercent;
    item.category = category;
    item.brand = brand;
    totalCost += costPrice * item.qty;
    grossProfit += profitAmount * item.qty;
  }
  invoice.totalCost = round2(totalCost);
  invoice.profit = round2(grossProfit - (invoice.discount ?? 0));
}

// Deleting an invoice removes its linked sale entirely.
export async function removeInvoiceSale(invoice: InvoiceDocument) {
  if (!invoice.saleId) return;
  const sale = await Sale.findById(invoice.saleId);
  if (sale) await sale.deleteOne();
  invoice.saleId = null;
}

// Call when a completed sale is being deleted from Sales, before the sale itself
// is gone. It is a return: the goods come back and its invoice goes back to draft
// (nothing owed, no stock out). Returns false when there is no invoice, so the
// caller must restore the stock itself.
export async function detachDeletedSale(sale: { invoiceId?: unknown }): Promise<boolean> {
  const invoice = sale.invoiceId ? await Invoice.findById(sale.invoiceId) : null;
  if (!invoice) return false;
  await releaseInvoiceStock(invoice);
  invoice.status = "draft";
  invoice.amountPaid = 0;
  invoice.saleId = null;
  await invoice.save();
  return true;
}

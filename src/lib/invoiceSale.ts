import type { HydratedDocument } from "mongoose";
import { Invoice, type InvoiceDoc } from "@/models/Invoice";
import { Product } from "@/models/Product";
import { Sale } from "@/models/Sale";
import { nextNumber } from "@/lib/numbering";
import { computeProfit, round2 } from "@/lib/profit";
import { releaseInvoiceStock } from "@/lib/invoiceStock";
import { normalizePaymentMethod } from "@/lib/payment";

type InvoiceDocument = HydratedDocument<InvoiceDoc>;

// Invoice ⇄ Sale lifecycle (money only — stock is handled in invoiceStock.ts):
//   Invoice paid            → linked Sale is "completed" and counts as revenue.
//   Invoice draft/unpaid/…  → linked Sale becomes "pending".
// The sale record survives status flips.

export async function applyInvoicePaid(invoice: InvoiceDocument) {
  // Re-payment of an invoice whose sale is pending: complete it again.
  if (invoice.saleId) {
    const sale = await Sale.findById(invoice.saleId);
    if (sale && sale.status === "pending") {
      sale.status = "completed";
      await sale.save();
      // The invoice may have been edited while it was unpaid.
      await syncSaleFromInvoice(invoice);
    }
    return;
  }

  // First payment: back-fill the profit snapshot for legacy invoices created
  // before profit tracking, then build the Sale by INHERITING that snapshot
  // (the Sales module never recalculates profit — it reads invoice data).
  await ensureInvoiceProfitSnapshot(invoice);

  const saleItems = invoice.items.map((item) => ({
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
  }));

  const sale = await Sale.create({
    number: await nextNumber(Sale, "SAL"),
    items: saleItems,
    customerId: invoice.customerId,
    customerName: invoice.customerName || "Walk-in",
    subtotal: invoice.subtotal,
    discount: invoice.discount ?? 0,
    total: invoice.total,
    totalCost: invoice.totalCost ?? 0,
    profit: invoice.profit ?? 0,
    paymentMethod: normalizePaymentMethod(invoice.paymentMethod),
    status: "completed",
    source: invoice.source ?? "walk-in",
    customerType: invoice.customerType ?? "retail",
    invoiceId: invoice._id,
    note: `Payment of invoice ${invoice.number}`,
  });

  invoice.saleId = sale._id;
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

export async function revertInvoicePaid(invoice: InvoiceDocument) {
  if (!invoice.saleId) return;
  const sale = await Sale.findById(invoice.saleId);
  if (sale && sale.status === "completed") {
    sale.status = "pending";
    await sale.save();
  }
}

// Deleting an invoice removes its linked sale entirely.
export async function removeInvoiceSale(invoice: InvoiceDocument) {
  if (!invoice.saleId) return;
  const sale = await Sale.findById(invoice.saleId);
  if (sale) await sale.deleteOne();
  invoice.saleId = null;
}

// Keep the linked Sale in step when an already-paid invoice is edited — the
// line items, customer, type, source, payment method and totals. Without this,
// edits saved on a paid invoice never reached the Sales module or its reports.
export async function syncSaleFromInvoice(invoice: InvoiceDocument) {
  if (!invoice.saleId) return;
  const sale = await Sale.findById(invoice.saleId);
  if (!sale) return;

  sale.set(
    "items",
    invoice.items.map((item) => ({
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
    }))
  );
  sale.customerId = invoice.customerId;
  sale.customerName = invoice.customerName || "Walk-in";
  sale.subtotal = invoice.subtotal;
  sale.discount = invoice.discount ?? 0;
  sale.total = invoice.total;
  sale.totalCost = invoice.totalCost ?? 0;
  sale.profit = invoice.profit ?? 0;
  sale.paymentMethod = normalizePaymentMethod(invoice.paymentMethod);
  sale.source = invoice.source ?? "walk-in";
  sale.customerType = invoice.customerType ?? "retail";
  await sale.save();
}

// Call when a sale is being deleted from Sales, before the sale itself is gone.
// A completed sale is a return: the goods come back and its invoice goes back to
// draft (nothing owed, no stock out). A pending sale is only unlinked — the
// customer still has the goods and still owes. Returns false when there is no
// invoice, so the caller must restore the stock itself.
export async function detachDeletedSale(sale: {
  invoiceId?: unknown;
  status?: string;
}): Promise<boolean> {
  const invoice = sale.invoiceId ? await Invoice.findById(sale.invoiceId) : null;
  if (!invoice) return false;
  if (sale.status !== "pending") {
    await releaseInvoiceStock(invoice);
    invoice.status = "draft";
    invoice.amountPaid = 0;
  }
  invoice.saleId = null;
  await invoice.save();
  return true;
}

import { NextRequest, NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Quotation, QUOTATION_STATUSES } from "@/models/Quotation";
import { Invoice } from "@/models/Invoice";
import { Customer } from "@/models/Customer";
import { Product } from "@/models/Product";
import { nextSharedNumber } from "@/lib/saleNumber";
import { syncInvoiceSale } from "@/lib/invoiceSale";
import { syncInvoiceStock } from "@/lib/invoiceStock";
import { DEFAULT_INVOICE_PAYMENT_METHOD } from "@/lib/payment";
import { shapeDocumentPayload, enrichItemsWithProfit } from "@/lib/documents";
import { isAdmin } from "@/lib/auth";

// Today's date in the shop (UTC+3). The server itself runs on UTC.
function shopToday() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Mogadishu" });
}

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const { id } = await params;
    const quotation = await Quotation.findById(id).lean();
    if (!quotation) return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
    return NextResponse.json(quotation);
  } catch (err) {
    console.error("GET /api/quotations/[id] failed:", err);
    return NextResponse.json({ error: "Failed to load quotation" }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: Params) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const { id } = await params;
    const body = await req.json();

    // Convert an approved quotation into an unpaid invoice.
    if (body.action === "convert") {
      const quotation = await Quotation.findById(id);
      if (!quotation) return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
      if (quotation.invoiceId) {
        return NextResponse.json({ error: "Already converted to an invoice" }, { status: 400 });
      }

      // The invoice is unpaid, so it takes the goods out of stock right away.
      const productIds = quotation.items.map((i) => i.productId).filter(Boolean);
      const soldOut = await Product.find({ _id: { $in: productIds }, stockQty: { $lte: 0 } })
        .select("name")
        .lean();
      if (soldOut.length > 0) {
        const names = soldOut.map((p) => p.name).join(", ");
        return NextResponse.json(
          { error: `Out of stock: ${names}. Restock before converting to an invoice.` },
          { status: 400 }
        );
      }

      // City: from the quotation, or from the customer's record if it was blank.
      let city = quotation.customerAddress ?? "";
      if (!city.trim() && quotation.customerId) {
        const customer = await Customer.findById(quotation.customerId).select("address").lean();
        city = customer?.address ?? "";
      }

      const invoice = await Invoice.create({
        number: await nextSharedNumber("INV"),
        customerId: quotation.customerId,
        customerName: quotation.customerName,
        customerPhone: quotation.customerPhone,
        customerAddress: city,
        // Line snapshots (cost/profit/category/brand) carry over unchanged.
        items: quotation.items,
        subtotal: quotation.subtotal,
        discount: quotation.discount,
        tax: quotation.tax,
        total: quotation.total,
        totalCost: quotation.totalCost ?? 0,
        profit: quotation.profit ?? 0,
        status: "unpaid",
        // Same default as a new invoice: due the day it is created.
        dueDate: shopToday(),
        paymentMethod: DEFAULT_INVOICE_PAYMENT_METHOD,
        stockItems: [],
        source: quotation.source ?? "walk-in",
        customerType: quotation.customerType ?? "retail",
        notes: quotation.notes,
      });
      quotation.invoiceId = invoice._id;
      quotation.status = "approved";
      await quotation.save();
      await syncInvoiceSale(invoice);
      await syncInvoiceStock(invoice);
      return NextResponse.json({ quotation, invoice });
    }

    const update: Record<string, unknown> = {};
    if (body.status) {
      if (!QUOTATION_STATUSES.includes(body.status)) {
        return NextResponse.json({ error: "Unknown status" }, { status: 400 });
      }
      update.status = body.status;
    }
    if (body.items) {
      const shaped = shapeDocumentPayload(body);
      if (!shaped.customerName) {
        return NextResponse.json({ error: "Customer name is required" }, { status: 400 });
      }
      const enriched = await enrichItemsWithProfit(shaped.items, shaped.discount);
      Object.assign(update, shaped, {
        items: enriched.items,
        totalCost: enriched.totalCost,
        profit: enriched.profit,
        validUntil: body.validUntil ?? "",
      });
    } else {
      if (body.validUntil !== undefined) update.validUntil = body.validUntil;
      if (body.customerType !== undefined) update.customerType = body.customerType;
      if (body.source !== undefined) update.source = body.source;
    }

    const quotation = await Quotation.findByIdAndUpdate(
      id,
      { $set: update },
      { new: true, runValidators: true }
    ).lean();
    if (!quotation) return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
    return NextResponse.json(quotation);
  } catch (err) {
    console.error("PATCH /api/quotations/[id] failed:", err);
    const message = err instanceof Error ? err.message : "Failed to update quotation";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const { id } = await params;
    const quotation = await Quotation.findByIdAndDelete(id).lean();
    if (!quotation) return NextResponse.json({ error: "Quotation not found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/quotations/[id] failed:", err);
    return NextResponse.json({ error: "Failed to delete quotation" }, { status: 500 });
  }
}

import { NextRequest, NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Invoice, INVOICE_STATUSES } from "@/models/Invoice";
import { shapeDocumentPayload, enrichItemsWithProfit } from "@/lib/documents";
import { removeInvoiceSale, syncInvoiceSale } from "@/lib/invoiceSale";
import {
  ensureStockRecord,
  stockProblem,
  syncInvoiceStock,
  releaseInvoiceStock,
} from "@/lib/invoiceStock";
import { linesAlreadyCovered } from "@/lib/stockCheck";
import { isAdmin } from "@/lib/auth";
import { actorName, recordAction } from "@/lib/audit";
import { normalizePaymentMethod } from "@/lib/payment";
import { deriveInvoiceStatus } from "@/lib/invoiceStatus";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const { id } = await params;
    const invoice = await Invoice.findById(id).lean();
    if (!invoice) return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    return NextResponse.json(invoice);
  } catch (err) {
    console.error("GET /api/invoices/[id] failed:", err);
    return NextResponse.json({ error: "Failed to load invoice" }, { status: 500 });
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

    // Status-only quick update (e.g. mark paid).
    const update: Record<string, unknown> = {};
    if (body.status) {
      if (!INVOICE_STATUSES.includes(body.status)) {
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
        dueDate: body.dueDate ?? "",
      });
    } else {
      if (body.dueDate !== undefined) update.dueDate = body.dueDate;
      if (body.customerType !== undefined) update.customerType = body.customerType;
      if (body.source !== undefined) update.source = body.source;
      if (body.paymentMethod !== undefined)
        update.paymentMethod = normalizePaymentMethod(body.paymentMethod);
      if (body.pdfSent !== undefined) update.pdfSent = body.pdfSent;
    }

    const invoice = await Invoice.findById(id);
    if (!invoice) return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    await ensureStockRecord(invoice);

    // Partial-payment reconciliation: keep status ⇄ amountPaid consistent.
    const invTotal = (update.total ?? invoice.total) as number;
    if (body.amountPaid !== undefined) {
      const d = deriveInvoiceStatus((update.status as string) ?? invoice.status, Number(body.amountPaid), invTotal);
      update.status = d.status;
      update.amountPaid = d.amountPaid;
    } else if (body.status === "paid") {
      update.amountPaid = invTotal; // marked fully paid
    } else if (body.status === "unpaid" || body.status === "draft") {
      update.amountPaid = 0;
    }

    // Goods this invoice does not have yet must be in the shop.
    const touchesStock = Boolean(body.status || body.items || body.amountPaid !== undefined);
    if (touchesStock) {
      const problem = await stockProblem(
        (update.items as typeof invoice.items | undefined) ?? invoice.items,
        linesAlreadyCovered(invoice, (update.status as string) ?? invoice.status)
      );
      if (problem) return NextResponse.json({ error: problem }, { status: 400 });
    }

    invoice.set(update);
    // Self-heal any legacy stored value so save() passes the current enum.
    invoice.paymentMethod = normalizePaymentMethod(invoice.paymentMethod);
    invoice.updatedBy = await actorName();
    await invoice.save();

    // Keep the linked sale in step: its status, line items and totals.
    await syncInvoiceSale(invoice);

    // Inventory follows the status and line items. Small updates that touch
    // neither (e.g. "PDF sent") must not move stock.
    if (touchesStock) {
      await syncInvoiceStock(invoice);
    }

    // Distinguish a status change (e.g. sent / paid) from a normal edit.
    const verb =
      body.status && body.status !== "draft" ? `marked ${body.status}` : "edited";
    await recordAction(`${verb} Invoice ${invoice.number}`, "invoices", invoice.number);

    return NextResponse.json(invoice.toObject());
  } catch (err) {
    console.error("PATCH /api/invoices/[id] failed:", err);
    const message = err instanceof Error ? err.message : "Failed to update invoice";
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
    const invoice = await Invoice.findById(id);
    if (!invoice) return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    // Deleting an invoice restores its stock and removes its linked sale.
    await releaseInvoiceStock(invoice);
    await removeInvoiceSale(invoice);
    const number = invoice.number;
    await invoice.deleteOne();
    await recordAction(`deleted Invoice ${number}`, "invoices", number);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/invoices/[id] failed:", err);
    return NextResponse.json({ error: "Failed to delete invoice" }, { status: 500 });
  }
}

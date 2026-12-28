import { NextRequest, NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Sale } from "@/models/Sale";
import { Invoice } from "@/models/Invoice";
import { Product } from "@/models/Product";
import { detachDeletedSale } from "@/lib/invoiceSale";
import { applyStock } from "@/lib/inventory";
import { isAdmin } from "@/lib/auth";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const { id } = await params;
    const sale = await Sale.findById(id).lean();
    if (!sale) return NextResponse.json({ error: "Sale not found" }, { status: 404 });
    return NextResponse.json(sale);
  } catch (err) {
    console.error("GET /api/sales/[id] failed:", err);
    return NextResponse.json({ error: "Failed to load sale" }, { status: 500 });
  }
}

// Deleting a sale acts as a return: stock is restored.
export async function DELETE(_req: NextRequest, { params }: Params) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const { id } = await params;
    const sale = await Sale.findById(id);
    if (!sale) return NextResponse.json({ error: "Sale not found" }, { status: 404 });

    // A sale that isn't paid yet exists only because of its invoice.
    if (sale.status === "pending" && sale.invoiceId) {
      const invoice = await Invoice.findById(sale.invoiceId).select("number status").lean();
      if (invoice) {
        return NextResponse.json(
          {
            error: `${sale.number} belongs to ${invoice.number} (${invoice.status}). Delete the invoice instead and its sale goes with it.`,
          },
          { status: 400 }
        );
      }
    }

    // An invoice's stock is returned through the invoice, which knows what it took
    // out. A direct sale deducted its own items, so they go back here.
    const handledByInvoice = await detachDeletedSale(sale);
    if (!handledByInvoice && sale.status !== "pending") {
      for (const item of sale.items) {
        if (!item.productId) continue;
        const product = await Product.findById(item.productId);
        if (product) {
          await applyStock(product, item.qty, "invoice-returned", {
            reference: sale.number,
            bumpSold: true,
            note: item.name,
          });
        }
      }
    }

    await sale.deleteOne();

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("DELETE /api/sales/[id] failed:", err);
    return NextResponse.json({ error: "Failed to delete sale" }, { status: 500 });
  }
}

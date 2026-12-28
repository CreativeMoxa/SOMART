import { NextRequest, NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Product, salePrice } from "@/models/Product";
import { Sale } from "@/models/Sale";
import { Invoice } from "@/models/Invoice";
import { normalizePaymentMethod } from "@/lib/payment";
import { MARKETING_SOURCES, type MarketingSource } from "@/lib/marketing";
import { CUSTOMER_TYPES, type CustomerType } from "@/lib/customerType";
import { Customer } from "@/models/Customer";
import { nextSharedNumber } from "@/lib/saleNumber";
import { computeProfit, round2 } from "@/lib/profit";
import { applyStock } from "@/lib/inventory";
import { isAdmin } from "@/lib/auth";

export async function GET(req: NextRequest) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    // `limit=all` returns the full history (the Sales screen filters client-side,
    // so it needs every record); otherwise a bounded page (default 100).
    const limitParam = req.nextUrl.searchParams.get("limit");
    const limit = limitParam === "all" ? 0 : Math.min(50000, Number(limitParam) || 100);
    const q = Sale.find().sort({ createdAt: -1 });
    if (limit > 0) q.limit(limit).batchSize(limit);
    const sales = await q.lean();

    // Attach each invoice's number and live status, so Sales always shows the
    // same status as the invoice (unpaid, partial, paid, …).
    const invoiceIds = sales.map((s) => s.invoiceId).filter(Boolean);
    const invoices = await Invoice.find({ _id: { $in: invoiceIds } })
      .select("number status")
      .batchSize(10000)
      .lean();
    const invoiceById = new Map(invoices.map((i) => [String(i._id), i]));
    return NextResponse.json(
      sales.map((s) => {
        const invoice = s.invoiceId ? invoiceById.get(String(s.invoiceId)) : undefined;
        return invoice
          ? { ...s, invoiceNumber: invoice.number, invoiceStatus: invoice.status }
          : s;
      })
    );
  } catch (err) {
    console.error("GET /api/sales failed:", err);
    return NextResponse.json({ error: "Failed to load sales" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const body = await req.json();
    const requestedItems: { productId: string; qty: number }[] = body.items ?? [];
    if (requestedItems.length === 0) {
      return NextResponse.json({ error: "At least one item is required" }, { status: 400 });
    }
    // Accept any value and map it onto a current method (handles legacy names).
    body.paymentMethod = normalizePaymentMethod(body.paymentMethod);

    const items = [];
    for (const { productId, qty } of requestedItems) {
      const quantity = Math.max(1, Math.floor(Number(qty) || 1));
      const product = await Product.findById(productId);
      if (!product) {
        return NextResponse.json({ error: "Product not found" }, { status: 400 });
      }
      if (product.stockQty < quantity) {
        return NextResponse.json(
          { error: `Not enough stock for "${product.name}" (${product.stockQty} left)` },
          { status: 400 }
        );
      }
      const price = salePrice(product);
      const costPrice = product.costPrice ?? 0;
      const { profitAmount, markupPercent, marginPercent } = computeProfit(price, costPrice);
      items.push({
        productId: product._id,
        name: product.name,
        price,
        costPrice,
        profitAmount,
        markupPercent,
        marginPercent,
        category: product.category ?? "",
        brand: product.brand ?? "",
        qty: quantity,
      });
    }

    const subtotal = items.reduce((sum, i) => sum + i.price * i.qty, 0);
    const discount = Math.max(0, Number(body.discount) || 0);
    const total = Math.max(0, subtotal - discount);
    const totalCost = round2(items.reduce((sum, i) => sum + i.costPrice * i.qty, 0));
    const profit = round2(
      items.reduce((sum, i) => sum + (i.price - i.costPrice) * i.qty, 0) - discount
    );

    let customerName = "Walk-in";
    if (body.customerId) {
      const customer = await Customer.findById(body.customerId).lean();
      if (customer) customerName = customer.name;
    }

    const sale = await Sale.create({
      number: await nextSharedNumber("SAL"),
      items,
      customerId: body.customerId || null,
      customerName,
      subtotal,
      discount,
      total,
      totalCost,
      profit,
      paymentMethod: body.paymentMethod ?? "cash",
      source: MARKETING_SOURCES.includes(body.source as MarketingSource)
        ? body.source
        : "walk-in",
      customerType: CUSTOMER_TYPES.includes(body.customerType as CustomerType)
        ? body.customerType
        : "retail",
      note: body.note ?? "",
    });

    // Decrement stock, bump sold counts, and log inventory movements.
    for (const item of items) {
      const product = await Product.findById(item.productId);
      if (product) {
        await applyStock(product, -item.qty, "invoice-sale", {
          reference: sale.number,
          bumpSold: true,
          note: item.name,
        });
      }
    }

    return NextResponse.json(sale, { status: 201 });
  } catch (err) {
    console.error("POST /api/sales failed:", err);
    const message = err instanceof Error ? err.message : "Failed to record sale";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

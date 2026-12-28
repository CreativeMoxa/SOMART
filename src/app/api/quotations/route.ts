import { NextRequest, NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import { Quotation, QUOTATION_STATUSES } from "@/models/Quotation";
import { nextNumber } from "@/lib/numbering";
import { shapeDocumentPayload, enrichItemsWithProfit } from "@/lib/documents";
import { isAdmin } from "@/lib/auth";
import { stampAudit, recordAction } from "@/lib/audit";

export async function GET(req: NextRequest) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const status = req.nextUrl.searchParams.get("status");
    // Returns every quotation by default (the screen filters client-side).
    // Pass ?limit=N for a bounded page.
    const limit = Math.max(0, Math.floor(Number(req.nextUrl.searchParams.get("limit")) || 0));
    const filter = status ? { status } : {};
    const q = Quotation.find(filter).sort({ createdAt: -1 });
    if (limit > 0) q.limit(limit).batchSize(limit);
    const quotations = await q.lean();
    return NextResponse.json(quotations);
  } catch (err) {
    console.error("GET /api/quotations failed:", err);
    return NextResponse.json({ error: "Failed to load quotations" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    await connectDB();
    const body = await req.json();
    const shaped = shapeDocumentPayload(body);
    if (!shaped.customerName) {
      return NextResponse.json({ error: "Customer name is required" }, { status: 400 });
    }
    if (shaped.items.length === 0) {
      return NextResponse.json({ error: "At least one item is required" }, { status: 400 });
    }
    const status = QUOTATION_STATUSES.includes(body.status) ? body.status : "draft";
    const enriched = await enrichItemsWithProfit(shaped.items, shaped.discount);

    const quotation = await Quotation.create({
      ...shaped,
      items: enriched.items,
      totalCost: enriched.totalCost,
      profit: enriched.profit,
      number: await nextNumber(Quotation, "QUO"),
      status,
      validUntil: body.validUntil ?? "",
      ...(await stampAudit({}, "create")),
    });
    await recordAction(
      `created Quotation ${quotation.number}`,
      "quotations",
      quotation.number
    );
    return NextResponse.json(quotation, { status: 201 });
  } catch (err) {
    console.error("POST /api/quotations failed:", err);
    const message = err instanceof Error ? err.message : "Failed to create quotation";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

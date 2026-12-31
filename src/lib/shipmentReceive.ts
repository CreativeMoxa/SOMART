import type { HydratedDocument } from "mongoose";
import { Product, PRODUCT_CATEGORIES, type ProductVariant } from "@/models/Product";
import { Shipment, type ShipmentDoc } from "@/models/Shipment";
import { applyStock } from "@/lib/inventory";
import { averageCost, freightCosts } from "@/lib/freight";

type ShipmentDocument = HydratedDocument<ShipmentDoc>;
type ShipmentItem = ShipmentDocument["items"][number];

// Add incoming variant counts onto the product's existing breakdown, matching
// by colour name (case-insensitive) and appending anything new.
function mergeVariants(
  existing: ProductVariant[] | undefined,
  incoming: ProductVariant[] | undefined
): ProductVariant[] {
  const out: ProductVariant[] = (existing ?? []).map((v) => ({
    name: v.name,
    qty: Number(v.qty) || 0,
  }));
  for (const inc of incoming ?? []) {
    const name = String(inc.name ?? "").trim();
    if (!name) continue;
    const match = out.find((v) => v.name.toLowerCase() === name.toLowerCase());
    if (match) match.qty += Number(inc.qty) || 0;
    else out.push({ name, qty: Number(inc.qty) || 0 });
  }
  return out;
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const sameCost = (a: number, b: number) => Math.abs(a - b) < 0.005;

// The product's cost price once this line is added: the average of the pieces
// already there and the new ones (purchase cost + transport share).
function costAfterReceiving(
  shipment: ShipmentDocument,
  item: ShipmentItem,
  stockBefore: number,
  costBefore: number
) {
  // No cost price typed on the line: nothing to average, keep what we know.
  if (costBefore > 0 && !item.costPrice) return costBefore;
  const newCost = item.costPrice + freightCosts(shipment).transportPerItem;
  return averageCost(stockBefore, costBefore, item.qty, newCost);
}

// Redo the average cost of the products received from this freight, after its
// transport cost or quantities changed, or because `undone` is being taken back.
// Later freights of the same product averaged on top of it, so every received
// line of a product is walked in order and corrected. A cost changed by hand in
// between is respected: the correction stops there.
export async function syncReceivedCosts(shipment: ShipmentDocument, undone?: ShipmentItem) {
  const counts = (i: ShipmentItem) => i.received && i.productId && i.costAfter != null;
  const ids = [
    ...new Set((undone ? [undone] : shipment.items).filter(counts).map((i) => String(i.productId))),
  ];
  if (ids.length === 0) return;

  const others = await Shipment.find({
    _id: { $ne: shipment._id },
    "items.productId": { $in: ids },
  });
  const corrected = new Set<ShipmentDocument>();

  for (const id of ids) {
    const lines = [shipment, ...others]
      .flatMap((s) =>
        s.items.filter((i) => counts(i) && String(i.productId) === id).map((item) => ({ s, item }))
      )
      .sort((a, b) => Number(a.item.receivedAt) - Number(b.item.receivedAt));

    let wasCost: number | null = null; // cost after the previous line, as saved
    let nowCost = 0; // the same, corrected
    let qtyUndone = 0;
    for (const { s, item } of lines) {
      const follows: boolean = wasCost != null && sameCost(item.costBefore ?? 0, wasCost);
      const costBefore = follows ? nowCost : (item.costBefore ?? 0);
      wasCost = item.costAfter ?? 0;
      if (item === undone) {
        nowCost = costBefore;
        qtyUndone += item.qty;
        continue;
      }
      const stockBefore = Math.max(0, (item.stockBefore ?? 0) - qtyUndone);
      nowCost = costAfterReceiving(s, item, stockBefore, costBefore);
      if (qtyUndone > 0) item.stockBefore = stockBefore;
      if (qtyUndone > 0 || costBefore !== item.costBefore || nowCost !== item.costAfter) {
        item.costBefore = costBefore;
        item.costAfter = nowCost;
        corrected.add(s);
      }
    }

    if (wasCost == null || sameCost(nowCost, wasCost)) continue;
    const product = await Product.findById(id);
    if (!product || !sameCost(product.costPrice ?? 0, wasCost)) continue;
    // Never leave pieces in the shop without a cost.
    if (nowCost === 0 && (product.stockQty ?? 0) > qtyUndone) continue;
    product.costPrice = nowCost;
    await product.save();
  }

  corrected.delete(shipment); // saved by the caller
  for (const s of corrected) await s.save();
}

// Receive ONE shipment line into store inventory: link or create the product
// (using the silent product info captured on the line), add stock, log history.
export async function receiveItem(shipment: ShipmentDocument, item: ShipmentItem) {
  if (item.received) return;
  const movementType = shipment.freightType === "sea" ? "received-sea" : "received-air";

  let product = item.productId ? await Product.findById(item.productId) : null;
  const costBefore = product?.costPrice ?? 0;
  const stockBefore = product?.stockQty ?? 0;
  const cost = costAfterReceiving(shipment, item, stockBefore, costBefore);

  // All photos captured on this line (fall back to the legacy single image).
  const lineImages = [
    ...new Set(
      ((item.images ?? []).length ? item.images : item.imageUrl ? [item.imageUrl] : [])
        .map((u) => String(u ?? "").trim())
        .filter(Boolean)
    ),
  ];

  if (!product) {
    const category = PRODUCT_CATEGORIES.includes(
      item.category as (typeof PRODUCT_CATEGORIES)[number]
    )
      ? item.category
      : "accessories";
    const base = slugify(item.name) || "product";
    let slug = base;
    for (let attempt = 0; attempt < 5; attempt++) {
      const exists = await Product.exists({ slug });
      if (!exists) break;
      slug = `${base}-${Date.now().toString(36).slice(-4)}${attempt}`;
    }
    product = await Product.create({
      name: item.name,
      slug,
      brand: item.brand || "Imported",
      category,
      price: item.sellingPrice || cost,
      costPrice: cost,
      description: item.description || "",
      link1688: (item.links1688 ?? [])[0] || item.link1688 || "",
      links1688: [...(item.links1688 ?? [])],
      imageUrl: lineImages[0] || "",
      images: lineImages,
      variants: (item.variants ?? []).map((v) => ({ name: v.name, qty: Number(v.qty) || 0 })),
      minStock: item.minStock ?? 5,
      stockQty: 0,
      inStock: false,
    });
    item.productId = product._id;
  } else {
    product.costPrice = cost;
    // Fill gaps on the existing product from the shipment line.
    if ((product.price ?? 0) === 0 && item.sellingPrice) product.price = item.sellingPrice;
    // Union the line's supplier links onto the product (same product can be
    // bought from several 1688 sellers).
    const incomingLinks = (item.links1688 ?? []).length
      ? [...item.links1688]
      : item.link1688
        ? [item.link1688]
        : [];
    if (incomingLinks.length > 0) {
      const existing = (product.links1688 ?? []).length
        ? [...product.links1688]
        : product.link1688
          ? [product.link1688]
          : [];
      const merged = [...new Set([...existing, ...incomingLinks])];
      product.set("links1688", merged);
      product.link1688 = merged[0] ?? "";
    }
    // Merge the line's photos into the product's gallery (add new, keep
    // existing, de-duplicate) — same approach as the supplier links above.
    if (lineImages.length > 0) {
      const existingImages = product.images?.length
        ? [...product.images]
        : product.imageUrl
          ? [product.imageUrl]
          : [];
      const mergedImages = [...new Set([...existingImages, ...lineImages])];
      product.set("images", mergedImages);
      if (!product.imageUrl) product.imageUrl = mergedImages[0] ?? "";
    }
    // Roll this line's colour counts onto the product's breakdown.
    if ((item.variants ?? []).length > 0) {
      product.set("variants", mergeVariants(product.variants, item.variants));
    }
  }

  await applyStock(product, item.qty, movementType, {
    reference: shipment.number,
    bumpRestocked: true,
    note: item.trackingNumber ? `${item.name} · track ${item.trackingNumber}` : item.name,
  });

  item.received = true;
  item.receivedAt = new Date();
  item.stockBefore = stockBefore;
  item.costBefore = costBefore;
  item.costAfter = cost;
  // The tracking number is only needed in transit — once the product is in
  // inventory it is cleared from the shipment line.
  item.trackingNumber = "";
}

// Reverse a received line (product missing / mistake): pull the stock back out
// of inventory and log the reversal. The shipment line stays intact.
export async function unreceiveItem(shipment: ShipmentDocument, item: ShipmentItem) {
  if (!item.received) return;
  const movementType = shipment.freightType === "sea" ? "unreceived-sea" : "unreceived-air";

  if (item.productId) {
    await syncReceivedCosts(shipment, item); // take its pieces out of the average
    const product = await Product.findById(item.productId);
    if (product) {
      // Pull this line's colour counts back out of the breakdown.
      if ((item.variants ?? []).length > 0 && (product.variants ?? []).length > 0) {
        for (const inc of item.variants) {
          const match = product.variants.find(
            (v) => v.name.toLowerCase() === String(inc.name ?? "").trim().toLowerCase()
          );
          if (match) match.qty = Math.max(0, (Number(match.qty) || 0) - (Number(inc.qty) || 0));
        }
      }
      await applyStock(product, -item.qty, movementType, {
        reference: shipment.number,
        note: item.name,
      });
    }
  }

  item.received = false;
  item.receivedAt = null;
  item.stockBefore = null;
  item.costBefore = null;
  item.costAfter = null;
}

// Keep the shipment's status in sync with its items after a receive change.
export function syncShipmentStatus(shipment: ShipmentDocument) {
  const total = shipment.items.length;
  const received = shipment.items.filter((i) => i.received).length;
  if (total > 0 && received === total) {
    shipment.status = "received";
    shipment.receivedAt = shipment.receivedAt ?? new Date();
  } else if (shipment.status === "received") {
    // No longer fully received.
    shipment.status = received > 0 ? "arrived" : "in-transit";
    shipment.receivedAt = null;
  }
}

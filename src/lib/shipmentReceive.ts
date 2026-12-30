import type { HydratedDocument } from "mongoose";
import { Product, PRODUCT_CATEGORIES, type ProductVariant } from "@/models/Product";
import type { ShipmentDoc } from "@/models/Shipment";
import { applyStock } from "@/lib/inventory";
import { finalItemCost, freightCosts } from "@/lib/freight";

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

// The cost price a product gets in inventory: purchase cost + transport share.
// A freight without a transport cost keeps the cost a product already has: that
// one may include transport, while this freight's cost is not complete yet.
function inventoryCost(shipment: ShipmentDocument, item: ShipmentItem, costBefore: number) {
  const { transportCost, transportPerItem } = freightCosts(shipment);
  if (costBefore > 0 && (transportCost === 0 || !item.costPrice)) return costBefore;
  return finalItemCost(item.costPrice, transportPerItem);
}

// The transport cost is often only known after the goods are received. When it
// (or the quantities) changes, correct the products already received from this
// freight, unless their cost was changed since, by hand or by a newer freight.
export async function syncReceivedCosts(shipment: ShipmentDocument) {
  for (const item of shipment.items) {
    if (!item.received || !item.productId || item.costAfter == null) continue;
    const cost = inventoryCost(shipment, item, item.costBefore ?? 0);
    if (sameCost(cost, item.costAfter)) continue;
    const product = await Product.findById(item.productId);
    if (!product || !sameCost(product.costPrice ?? 0, item.costAfter)) continue;
    product.costPrice = cost;
    await product.save();
    item.costAfter = cost;
  }
}

// Receive ONE shipment line into store inventory: link or create the product
// (using the silent product info captured on the line), add stock, log history.
export async function receiveItem(shipment: ShipmentDocument, item: ShipmentItem) {
  if (item.received) return;
  const movementType = shipment.freightType === "sea" ? "received-sea" : "received-air";

  let product = item.productId ? await Product.findById(item.productId) : null;
  const costBefore = product?.costPrice ?? 0;
  const cost = inventoryCost(shipment, item, costBefore);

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
      // Give the product its old cost price back, unless it was changed since. A
      // product with no old cost keeps this one while pieces of it are left.
      const costBefore = item.costBefore ?? 0;
      const soldOut = (product.stockQty ?? 0) <= item.qty;
      if (
        item.costAfter != null &&
        sameCost(product.costPrice ?? 0, item.costAfter) &&
        (costBefore > 0 || soldOut)
      ) {
        product.costPrice = costBefore;
      }
      await applyStock(product, -item.qty, movementType, {
        reference: shipment.number,
        note: item.name,
      });
    }
  }

  item.received = false;
  item.receivedAt = null;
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

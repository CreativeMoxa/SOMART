import type { Metadata } from "next";
import Link from "next/link";
import { connectDB } from "@/lib/db";
import { Product } from "@/models/Product";
import ProductCard, { type ProductJSON } from "@/components/ProductCard";
import { ArrowRightIcon, SparklesIcon } from "@/components/icons";

// Serve a cached page, refreshed in the background at most once a minute.
export const revalidate = 60;

export const metadata: Metadata = {
  title: "Updates",
  description:
    "What's new at SOMART — fresh arrivals and current discounts on eyewear, sunglasses, watches and accessories. See the latest, hand-picked for you.",
  alternates: { canonical: "/updates" },
  openGraph: { title: "Updates | SOMART", url: "/updates" },
};

async function getUpdates() {
  try {
    await connectDB();
    const products = await Product.find({
      updateType: { $in: ["discount", "new-stock"] },
      visible: { $ne: false },
    })
      .sort({ updatedAt: -1 })
      .limit(60)
      .lean();
    const json = JSON.parse(JSON.stringify(products)) as ProductJSON[];
    return {
      newStock: json.filter((p) => p.updateType === "new-stock"),
      discount: json.filter((p) => p.updateType === "discount"),
    };
  } catch (err) {
    console.error("Failed to load updates:", err);
    return { newStock: [] as ProductJSON[], discount: [] as ProductJSON[] };
  }
}

function Section({ title, tone, products }: { title: string; tone: "emerald" | "red"; products: ProductJSON[] }) {
  if (products.length === 0) return null;
  const badge = tone === "emerald" ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30" : "bg-red-500/10 text-red-400 border-red-500/30";
  return (
    <section className="mt-12 first:mt-8">
      <span className={`inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-[11px] font-semibold uppercase tracking-[0.2em] ${badge}`}>
        {title}
      </span>
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {products.map((p, i) => (
          <ProductCard key={p._id} product={p} index={i} />
        ))}
      </div>
    </section>
  );
}

export default async function UpdatesPage() {
  const { newStock, discount } = await getUpdates();
  const empty = newStock.length === 0 && discount.length === 0;

  return (
    <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
      <span className="inline-flex items-center gap-2 rounded-full border border-brand/30 bg-brand/10 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-[0.22em] text-gold">
        <SparklesIcon className="h-4 w-4" /> What&apos;s New
      </span>
      <h1 className="mt-5 text-4xl font-extrabold sm:text-5xl">
        Updates at <span className="text-gradient">SOMART</span>
      </h1>
      <p className="mt-4 max-w-xl text-lg text-muted">
        Our latest arrivals and limited-time discounts — freshly stocked pieces and special offers, hand-picked for you.
      </p>

      {empty ? (
        <div className="mt-12 rounded-3xl border border-line bg-surface p-10 text-center">
          <p className="text-muted">No updates right now — check back soon for new arrivals and offers.</p>
          <Link href="/products" className="group mt-5 inline-flex items-center gap-2 rounded-full bg-gold-bright px-6 py-3 text-sm font-bold uppercase tracking-[0.12em]">
            Browse the collection
            <ArrowRightIcon className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" />
          </Link>
        </div>
      ) : (
        <>
          <Section title="✨ New Stock" tone="emerald" products={newStock} />
          <Section title="🏷 On Discount" tone="red" products={discount} />
        </>
      )}
    </div>
  );
}

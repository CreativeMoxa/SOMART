"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ProductJSON } from "@/components/ProductCard";
import { useSelection, BulkBar, checkboxClass } from "@/components/admin/TableTools";
import { confirmDialog } from "@/components/admin/ConfirmDialog";
import { computeProfit } from "@/lib/profit";

// Stock filters used by the dashboard "Low Stock Items" drill-down.
const STOCK_FILTERS = {
  "low-stock": { label: "Low Stock", test: (q: number) => q <= 5 },
  "out-of-stock": { label: "Out of Stock", test: (q: number) => q === 0 },
} as const;
type StockFilter = keyof typeof STOCK_FILTERS | "";
function normalizeStock(v: string | null | undefined): StockFilter {
  return v && v in STOCK_FILTERS ? (v as StockFilter) : "";
}
import {
  EyeIcon,
  EyeOffIcon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
  UploadIcon,
  XIcon,
} from "@/components/icons";

const emptyForm = {
  name: "",
  slug: "",
  brand: "",
  category: "sunglasses",
  price: "",
  costPrice: "",
  discountPercent: "",
  stockQty: "",
  description: "",
  links1688: [] as string[],
  imageUrl: "",
  images: [] as string[],
  colors: "",
  material: "",
  specs: "",
  gender: "unisex",
  featured: false,
  visible: true,
  variants: [] as { name: string; qty: string }[],
};

type FormState = typeof emptyForm;

const inputClass =
  "mt-1 w-full rounded-xl border border-line bg-background px-3.5 py-2.5 text-sm transition-colors duration-200 focus:border-gold focus:outline-2 focus:outline-offset-1 focus:outline-gold/40";
const variantInputClass =
  "rounded-xl border border-line bg-background px-3.5 py-2.5 text-sm transition-colors duration-200 focus:border-gold focus:outline-2 focus:outline-offset-1 focus:outline-gold/40";

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function toForm(p: ProductJSON): FormState {
  return {
    name: p.name,
    slug: p.slug,
    brand: p.brand,
    category: p.category,
    price: String(p.price),
    costPrice: String(p.costPrice ?? 0),
    discountPercent: String(p.discountPercent ?? 0),
    stockQty: String(p.stockQty ?? 0),
    description: p.description ?? "",
    links1688: (p.links1688 ?? []).length
      ? [...p.links1688]
      : p.link1688
        ? [p.link1688]
        : [],
    imageUrl: p.imageUrl ?? "",
    images: p.images ?? [],
    colors: (p.colors ?? []).join(", "),
    material: p.material ?? "",
    specs: (p.specs ?? []).map((s) => `${s.label}: ${s.value}`).join("\n"),
    gender: p.gender ?? "unisex",
    featured: p.featured,
    visible: p.visible ?? true,
    variants: (p.variants ?? []).map((v) => ({ name: v.name ?? "", qty: String(v.qty ?? 0) })),
  };
}

export default function ProductsManager({ initialFilter = "" }: { initialFilter?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [stockFilter, setStockFilter] = useState<StockFilter>(normalizeStock(initialFilter));
  const [products, setProducts] = useState<ProductJSON[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  function applyStockFilter(next: StockFilter) {
    setStockFilter(next);
    clear();
    router.replace(next ? `${pathname}?filter=${next}` : pathname, { scroll: false });
  }

  const visible = stockFilter
    ? products.filter((p) => STOCK_FILTERS[stockFilter].test(p.stockQty ?? 0))
    : products;

  // editing: null = closed, "" = creating new, slug = editing existing
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const { selected, toggle, toggleAll, clear } = useSelection();
  const [bulkDeleting, setBulkDeleting] = useState(false);

  async function handleBulkDelete() {
    if (
      !(await confirmDialog(
        `Delete ${selected.size} product${selected.size === 1 ? "" : "s"}? This cannot be undone.`
      ))
    )
      return;
    setBulkDeleting(true);
    setError(null);
    try {
      for (const slug of selected) {
        const res = await fetch(`/api/products/${slug}`, { method: "DELETE" });
        if (!res.ok) throw new Error((await res.json()).error ?? "Delete failed");
      }
      clear();
      setLoading(true);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bulk delete failed");
      setLoading(true);
      await load();
    } finally {
      setBulkDeleting(false);
    }
  }

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/products");
      if (!res.ok) throw new Error("Failed to load products");
      setProducts(await res.json());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load products");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  // ── Colour/size variants (name + count) ──────────────────────────────────
  const variantsTotal = form.variants.reduce(
    (s, v) => s + Math.max(0, Math.floor(Number(v.qty) || 0)),
    0
  );
  function addVariant() {
    setForm((f) => ({ ...f, variants: [...f.variants, { name: "", qty: "" }] }));
  }
  function setVariant(i: number, patch: Partial<{ name: string; qty: string }>) {
    setForm((f) => ({
      ...f,
      variants: f.variants.map((v, j) => (j === i ? { ...v, ...patch } : v)),
    }));
  }
  function removeVariant(i: number) {
    setForm((f) => ({ ...f, variants: f.variants.filter((_, j) => j !== i) }));
  }

  // ── Supplier (1688) links — a product can come from several shops ─────────
  function addLink() {
    setForm((f) => ({ ...f, links1688: [...f.links1688, ""] }));
  }
  function setLink(i: number, value: string) {
    setForm((f) => ({
      ...f,
      links1688: f.links1688.map((l, j) => (j === i ? value : l)),
    }));
  }
  function removeLink(i: number) {
    setForm((f) => ({ ...f, links1688: f.links1688.filter((_, j) => j !== i) }));
  }

  function openNew() {
    setForm(emptyForm);
    setEditing("");
    setError(null);
  }

  function openEdit(product: ProductJSON) {
    setForm(toForm(product));
    setEditing(product.slug);
    setError(null);
  }

  async function handleUpload(files: FileList) {
    setUploading(true);
    setError(null);
    try {
      for (const file of Array.from(files)) {
        const data = new FormData();
        data.append("file", file);
        const res = await fetch("/api/upload", { method: "POST", body: data });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Upload failed");
        setForm((f) => ({
          ...f,
          imageUrl: f.imageUrl || body.url,
          images: [...f.images, body.url],
        }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function removeImage(url: string) {
    setForm((f) => {
      const images = f.images.filter((i) => i !== url);
      return {
        ...f,
        images,
        imageUrl: f.imageUrl === url ? images[0] ?? "" : f.imageUrl,
      };
    });
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);

    // With variants, stock is their sum; otherwise the typed quantity.
    const variants = form.variants
      .map((v) => ({ name: v.name.trim(), qty: Math.max(0, Math.floor(Number(v.qty) || 0)) }))
      .filter((v) => v.name);
    const stockQty =
      variants.length > 0
        ? variants.reduce((s, v) => s + v.qty, 0)
        : Math.max(0, Math.floor(Number(form.stockQty) || 0));
    const payload = {
      name: form.name,
      slug: form.slug || slugify(form.name),
      brand: form.brand,
      category: form.category,
      price: Number(form.price),
      costPrice: Math.max(0, Number(form.costPrice) || 0),
      discountPercent: Math.min(90, Math.max(0, Number(form.discountPercent) || 0)),
      stockQty,
      inStock: stockQty > 0,
      variants,
      description: form.description,
      links1688: form.links1688.map((l) => l.trim()).filter(Boolean),
      imageUrl: form.imageUrl,
      images: form.images,
      colors: form.colors.split(",").map((c) => c.trim()).filter(Boolean),
      material: form.material,
      specs: form.specs
        .split("\n")
        .map((line) => {
          const [label, ...rest] = line.split(":");
          return { label: label?.trim() ?? "", value: rest.join(":").trim() };
        })
        .filter((s) => s.label && s.value),
      gender: form.gender,
      featured: form.featured,
      visible: form.visible,
    };

    try {
      const isNew = editing === "";
      const res = await fetch(
        isNew ? "/api/products" : `/api/products/${editing}`,
        {
          method: isNew ? "POST" : "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Save failed");
      setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(product: ProductJSON) {
    if (!(await confirmDialog(`Delete "${product.name}"? This cannot be undone.`))) return;
    setError(null);
    try {
      const res = await fetch(`/api/products/${product.slug}`, { method: "DELETE" });
      if (!res.ok) throw new Error((await res.json()).error ?? "Delete failed");
      setProducts((list) => list.filter((p) => p.slug !== product.slug));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  }

  async function toggleFeatured(product: ProductJSON) {
    try {
      const res = await fetch(`/api/products/${product.slug}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ featured: !product.featured }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Update failed");
      setProducts((list) =>
        list.map((p) =>
          p.slug === product.slug ? { ...p, featured: !p.featured } : p
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  }

  // Cycle the public "Updates" feature: off → On Discount → New Stock → off.
  async function cycleUpdate(product: ProductJSON) {
    const order = ["", "discount", "new-stock"] as const;
    const cur = (product.updateType as string) ?? "";
    const next = order[(order.indexOf(cur as (typeof order)[number]) + 1) % order.length];
    try {
      const res = await fetch(`/api/products/${product.slug}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updateType: next }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Update failed");
      setProducts((list) => list.map((p) => (p.slug === product.slug ? { ...p, updateType: next } : p)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  }

  async function toggleVisible(product: ProductJSON) {
    const nextVisible = !(product.visible ?? true);
    try {
      const res = await fetch(`/api/products/${product.slug}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visible: nextVisible }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Update failed");
      setProducts((list) =>
        list.map((p) => (p.slug === product.slug ? { ...p, visible: nextVisible } : p))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.25em] text-gold">
            Inventory
          </p>
          <h1 className="mt-1 text-3xl font-semibold">Products</h1>
          <p className="mt-1 text-sm text-muted">
            {visible.length} product{visible.length === 1 ? "" : "s"}
            {stockFilter ? ` · ${STOCK_FILTERS[stockFilter].label}` : " in the catalog"}
          </p>
        </div>
        <button
          type="button"
          onClick={openNew}
          className="flex cursor-pointer items-center gap-2 rounded-full bg-gold-bright px-5 py-2.5 text-xs font-bold uppercase tracking-[0.12em] text-black transition-transform duration-200 hover:scale-[1.03]"
        >
          <PlusIcon className="h-4 w-4" /> New Product
        </button>
      </div>

      <div className="mt-6 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => applyStockFilter("")}
          className={`cursor-pointer rounded-full px-4 py-2 text-xs font-semibold uppercase tracking-wider transition-colors duration-200 ${
            stockFilter === ""
              ? "bg-foreground text-background"
              : "border border-line text-muted hover:border-gold hover:text-gold"
          }`}
        >
          All
        </button>
        {(Object.keys(STOCK_FILTERS) as (keyof typeof STOCK_FILTERS)[]).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => applyStockFilter(f)}
            className={`cursor-pointer rounded-full px-4 py-2 text-xs font-semibold uppercase tracking-wider transition-colors duration-200 ${
              stockFilter === f
                ? "bg-foreground text-background"
                : "border border-line text-muted hover:border-gold hover:text-gold"
            }`}
          >
            {STOCK_FILTERS[f].label}
          </button>
        ))}
      </div>

      <BulkBar
        count={selected.size}
        onDelete={handleBulkDelete}
        onClear={clear}
        deleting={bulkDeleting}
      />

      {error && (
        <p role="alert" className="mt-6 rounded-xl bg-red-500/10 px-4 py-3 text-sm font-medium text-red-500">
          {error}
        </p>
      )}

      {loading ? (
        <div className="mt-8 grid gap-3">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="h-20 animate-pulse rounded-2xl bg-surface" />
          ))}
        </div>
      ) : (
        <div className="mt-8 overflow-x-auto rounded-2xl border border-line">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="border-b border-line bg-surface text-xs uppercase tracking-wider text-muted">
              <tr>
                <th className="w-10 px-3 py-3">
                  <input
                    type="checkbox"
                    aria-label="Select all"
                    className={checkboxClass}
                    checked={visible.length > 0 && visible.every((p) => selected.has(p.slug))}
                    onChange={() => toggleAll(visible.map((p) => p.slug))}
                  />
                </th>
                <th className="w-10 px-2 py-3 font-semibold">#</th>
                <th className="px-4 py-3 font-semibold">Product</th>
                <th className="px-4 py-3 font-semibold">Category</th>
                <th className="px-4 py-3 font-semibold">Price</th>
                <th className="px-4 py-3 font-semibold">Profit · Margin</th>
                <th className="px-4 py-3 font-semibold">Discount</th>
                <th className="px-4 py-3 font-semibold">Stock</th>
                <th className="px-4 py-3 font-semibold">Sold</th>
                <th className="px-4 py-3 font-semibold">Featured</th>
                <th className="px-4 py-3 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((product, rowIndex) => (
                <tr
                  key={product._id}
                  className={`border-b border-line last:border-0 ${
                    selected.has(product.slug) ? "bg-gold/5" : ""
                  }`}
                >
                  <td className="px-3 py-3">
                    <input
                      type="checkbox"
                      aria-label={`Select ${product.name}`}
                      className={checkboxClass}
                      checked={selected.has(product.slug)}
                      onChange={() => toggle(product.slug)}
                    />
                  </td>
                  <td className="px-2 py-3 text-xs text-muted">{rowIndex + 1}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      {product.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={product.imageUrl}
                          alt=""
                          className="h-11 w-11 rounded-lg object-cover"
                        />
                      ) : (
                        <div className="h-11 w-11 rounded-lg bg-surface" />
                      )}
                      <div>
                        <p className="flex items-center gap-2 font-semibold">
                          {product.name}
                          {!(product.visible ?? true) && (
                            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-500">
                              Hidden
                            </span>
                          )}
                        </p>
                        <p className="text-xs text-muted">{product.brand}</p>
                        {(() => {
                          const links = (product.links1688 ?? []).length
                            ? product.links1688!
                            : product.link1688
                              ? [product.link1688]
                              : [];
                          return links.length > 0 ? (
                            <span className="mt-0.5 flex flex-wrap gap-2">
                              {links.map((l, li) => (
                                <a
                                  key={li}
                                  href={l}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-gold hover:underline"
                                >
                                  1688{links.length > 1 ? ` #${li + 1}` : ""} ↗
                                </a>
                              ))}
                            </span>
                          ) : null;
                        })()}
                        {(product.variants ?? []).length > 0 && (
                          <span className="mt-1 flex flex-wrap gap-1">
                            {product.variants!.map((v, i) => (
                              <span
                                key={i}
                                className="rounded bg-surface px-1.5 py-0.5 text-[10px] font-medium text-muted"
                              >
                                {v.name} {v.qty}
                              </span>
                            ))}
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 capitalize text-muted">{product.category}</td>
                  <td className="px-4 py-3 font-semibold text-gold">
                    ${product.price.toFixed(2)}
                  </td>
                  <td className="px-4 py-3">
                    {(() => {
                      const { profitAmount, marginPercent } = computeProfit(
                        product.price,
                        product.costPrice ?? 0
                      );
                      return (
                        <div className="text-xs">
                          <span
                            className={`font-semibold ${profitAmount < 0 ? "text-red-500" : "text-emerald-500"}`}
                          >
                            ${profitAmount.toFixed(2)}
                          </span>
                          <span className="text-muted"> · {marginPercent}%</span>
                        </div>
                      );
                    })()}
                  </td>
                  <td className="px-4 py-3 text-muted">
                    {(product.discountPercent ?? 0) > 0
                      ? `${product.discountPercent}%`
                      : "—"}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                        (product.stockQty ?? 0) === 0
                          ? "bg-red-500/15 text-red-500"
                          : (product.stockQty ?? 0) <= 5
                            ? "bg-amber-500/15 text-amber-500"
                            : "bg-emerald-500/15 text-emerald-500"
                      }`}
                    >
                      {product.stockQty ?? 0}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {(product.soldCount ?? 0) > 0 ? (
                      <Link
                        href={`/admin/sales?product=${product._id}`}
                        title={`View every sale of ${product.name}`}
                        className="cursor-pointer font-semibold text-gold hover:underline"
                      >
                        {product.soldCount}
                      </Link>
                    ) : (
                      <span className="text-muted">0</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => toggleFeatured(product)}
                        className={`cursor-pointer rounded-full px-3 py-1 text-xs font-semibold transition-colors duration-200 ${
                          product.featured
                            ? "bg-gold-bright/20 text-gold"
                            : "bg-surface text-muted"
                        }`}
                      >
                        {product.featured ? "Featured" : "—"}
                      </button>
                      <button
                        type="button"
                        onClick={() => cycleUpdate(product)}
                        title="Show on the public Updates page — click to cycle: off → On Discount → New Stock"
                        className={`cursor-pointer rounded-full px-3 py-1 text-xs font-semibold transition-colors duration-200 ${
                          product.updateType === "discount"
                            ? "bg-red-500/15 text-red-500"
                            : product.updateType === "new-stock"
                              ? "bg-emerald-500/15 text-emerald-500"
                              : "bg-surface text-muted"
                        }`}
                      >
                        {product.updateType === "discount" ? "🏷 On Discount" : product.updateType === "new-stock" ? "✨ New Stock" : "Updates —"}
                      </button>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => toggleVisible(product)}
                        aria-label={
                          (product.visible ?? true)
                            ? `Hide ${product.name} from the public site`
                            : `Show ${product.name} on the public site`
                        }
                        title={
                          (product.visible ?? true)
                            ? "Visible on the public site — click to hide"
                            : "Hidden (admin only) — click to show"
                        }
                        className={`cursor-pointer rounded-lg p-2 transition-colors duration-200 hover:bg-surface ${
                          (product.visible ?? true)
                            ? "text-muted hover:text-gold"
                            : "text-amber-500 hover:text-amber-400"
                        }`}
                      >
                        {(product.visible ?? true) ? (
                          <EyeIcon className="h-4.5 w-4.5" />
                        ) : (
                          <EyeOffIcon className="h-4.5 w-4.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEdit(product)}
                        aria-label={`Edit ${product.name}`}
                        className="cursor-pointer rounded-lg p-2 text-muted transition-colors duration-200 hover:bg-surface hover:text-gold"
                      >
                        <PencilIcon className="h-4.5 w-4.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(product)}
                        aria-label={`Delete ${product.name}`}
                        className="cursor-pointer rounded-lg p-2 text-muted transition-colors duration-200 hover:bg-surface hover:text-red-500"
                      >
                        <TrashIcon className="h-4.5 w-4.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {visible.length === 0 && (
                <tr>
                  <td colSpan={11} className="px-4 py-12 text-center text-muted">
                    {products.length === 0
                      ? "No products yet — add your first one."
                      : `No ${stockFilter ? STOCK_FILTERS[stockFilter].label.toLowerCase() : ""} products.`}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {editing !== null && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={editing === "" ? "New product" : "Edit product"}
        >
          <form
            onSubmit={handleSave}
            className="animate-fade-up my-8 w-full max-w-2xl rounded-3xl border border-line bg-background p-6 sm:p-8"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-2xl font-semibold">
                {editing === "" ? "New Product" : "Edit Product"}
              </h2>
              <button
                type="button"
                onClick={() => setEditing(null)}
                aria-label="Close"
                className="cursor-pointer rounded-lg p-2 text-muted transition-colors duration-200 hover:bg-surface"
              >
                <XIcon className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="p-name" className="text-sm font-semibold">Name</label>
                <input
                  id="p-name"
                  required
                  value={form.name}
                  onChange={(e) => {
                    set("name", e.target.value);
                    if (editing === "") set("slug", slugify(e.target.value));
                  }}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="p-brand" className="text-sm font-semibold">Brand</label>
                <input
                  id="p-brand"
                  required
                  value={form.brand}
                  onChange={(e) => set("brand", e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="p-category" className="text-sm font-semibold">Category</label>
                <select
                  id="p-category"
                  value={form.category}
                  onChange={(e) => set("category", e.target.value)}
                  className={inputClass}
                >
                  <option value="eyeglasses">Eyeglasses</option>
                  <option value="sunglasses">Sunglasses</option>
                  <option value="watches">Watches</option>
                  <option value="accessories">Accessories</option>
                </select>
              </div>
              <div>
                <label htmlFor="p-gender" className="text-sm font-semibold">Fit</label>
                <select
                  id="p-gender"
                  value={form.gender}
                  onChange={(e) => set("gender", e.target.value)}
                  className={inputClass}
                >
                  <option value="unisex">Unisex</option>
                  <option value="men">Men</option>
                  <option value="women">Women</option>
                  <option value="kids">Kids</option>
                </select>
              </div>
              <div>
                <label htmlFor="p-price" className="text-sm font-semibold">Selling Price ($)</label>
                <input
                  id="p-price"
                  required
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.price}
                  onChange={(e) => set("price", e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="p-cost" className="text-sm font-semibold">
                  Cost Price ($) <span className="font-normal text-muted">(for profit)</span>
                </label>
                <input
                  id="p-cost"
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.costPrice}
                  onChange={(e) => set("costPrice", e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="p-discount" className="text-sm font-semibold">Discount (%)</label>
                <input
                  id="p-discount"
                  type="number"
                  min="0"
                  max="90"
                  value={form.discountPercent}
                  onChange={(e) => set("discountPercent", e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="p-stock" className="text-sm font-semibold">
                  Stock Quantity
                  {form.variants.length > 0 && (
                    <span className="font-normal text-muted"> (from variants)</span>
                  )}
                </label>
                <input
                  id="p-stock"
                  type="number"
                  min="0"
                  value={form.variants.length > 0 ? variantsTotal : form.stockQty}
                  onChange={(e) => set("stockQty", e.target.value)}
                  disabled={form.variants.length > 0}
                  className={`${inputClass} ${form.variants.length > 0 ? "opacity-60" : ""}`}
                />
              </div>
              <div>
                <label htmlFor="p-material" className="text-sm font-semibold">Material</label>
                <input
                  id="p-material"
                  value={form.material}
                  onChange={(e) => set("material", e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="p-colors" className="text-sm font-semibold">
                  Colors <span className="font-normal text-muted">(comma-separated)</span>
                </label>
                <input
                  id="p-colors"
                  value={form.colors}
                  onChange={(e) => set("colors", e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>

            {/* Variants: colour/size + count (White 30, Blue 30, …) */}
            <div className="mt-4 rounded-2xl border border-line bg-surface p-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold">
                  Variants{" "}
                  <span className="font-normal text-muted">
                    (colour/size + count, e.g. White 30)
                  </span>
                </span>
                {form.variants.length > 0 && (
                  <span className="text-xs font-semibold text-gold">Total: {variantsTotal}</span>
                )}
              </div>
              {form.variants.length > 0 && (
                <div className="mt-3 space-y-2">
                  {form.variants.map((v, i) => (
                    <div key={i} className="flex gap-2">
                      <input
                        aria-label={`Variant ${i + 1} name`}
                        placeholder="e.g. White"
                        value={v.name}
                        onChange={(e) => setVariant(i, { name: e.target.value })}
                        className={`${variantInputClass} flex-1`}
                      />
                      <input
                        aria-label={`Variant ${i + 1} quantity`}
                        type="number"
                        min="0"
                        placeholder="Qty"
                        value={v.qty}
                        onChange={(e) => setVariant(i, { qty: e.target.value })}
                        className={`${variantInputClass} w-24`}
                      />
                      <button
                        type="button"
                        onClick={() => removeVariant(i)}
                        aria-label={`Remove variant ${i + 1}`}
                        className="shrink-0 cursor-pointer rounded-lg p-2 text-muted transition-colors duration-200 hover:bg-background hover:text-red-500"
                      >
                        <TrashIcon className="h-4.5 w-4.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={addVariant}
                className="mt-3 cursor-pointer text-xs font-semibold uppercase tracking-[0.12em] text-gold hover:underline"
              >
                + Add variant
              </button>
              {form.variants.length > 0 && (
                <p className="mt-2 text-xs text-muted">
                  Stock quantity is set automatically from the total of your variants.
                </p>
              )}
            </div>

            {(() => {
              const selling = Number(form.price) || 0;
              const cost = Number(form.costPrice) || 0;
              const { profitAmount, markupPercent, marginPercent } = computeProfit(selling, cost);
              const negative = profitAmount < 0;
              return (
                <div className="mt-4 grid grid-cols-3 gap-3 rounded-2xl bg-surface p-4 text-center">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                      Profit / unit
                    </p>
                    <p className={`mt-1 text-lg font-bold ${negative ? "text-red-500" : "text-emerald-500"}`}>
                      ${profitAmount.toFixed(2)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                      Markup
                    </p>
                    <p className="mt-1 text-lg font-bold">{markupPercent}%</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted">
                      Margin
                    </p>
                    <p className="mt-1 text-lg font-bold">{marginPercent}%</p>
                  </div>
                </div>
              );
            })()}

            <div className="mt-4">
              <label htmlFor="p-slug" className="text-sm font-semibold">Slug (URL)</label>
              <input
                id="p-slug"
                required
                value={form.slug}
                onChange={(e) => set("slug", slugify(e.target.value))}
                className={inputClass}
              />
            </div>

            <div className="mt-4">
              <label htmlFor="p-desc" className="text-sm font-semibold">Description</label>
              <textarea
                id="p-desc"
                rows={3}
                value={form.description}
                onChange={(e) => set("description", e.target.value)}
                className={inputClass}
              />
            </div>

            <div className="mt-4 rounded-2xl border border-line bg-surface p-4">
              <span className="text-sm font-semibold">
                Supplier links{" "}
                <span className="font-normal text-muted">
                  (1688 — internal, not shown to customers. Add one per shop.)
                </span>
              </span>
              {form.links1688.length > 0 && (
                <div className="mt-3 space-y-2">
                  {form.links1688.map((l, i) => (
                    <div key={i} className="flex gap-2">
                      <input
                        aria-label={`Supplier link ${i + 1}`}
                        type="url"
                        inputMode="url"
                        placeholder="https://detail.1688.com/…"
                        value={l}
                        onChange={(e) => setLink(i, e.target.value)}
                        className={`${variantInputClass} min-w-0 flex-1`}
                      />
                      {l.trim() && (
                        <a
                          href={l}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Open supplier link ${i + 1}`}
                          className="shrink-0 cursor-pointer rounded-lg p-2 text-muted transition-colors duration-200 hover:text-gold"
                        >
                          ↗
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => removeLink(i)}
                        aria-label={`Remove supplier link ${i + 1}`}
                        className="shrink-0 cursor-pointer rounded-lg p-2 text-muted transition-colors duration-200 hover:bg-background hover:text-red-500"
                      >
                        <TrashIcon className="h-4.5 w-4.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={addLink}
                className="mt-3 cursor-pointer text-xs font-semibold uppercase tracking-[0.12em] text-gold hover:underline"
              >
                + Add 1688 link
              </button>
            </div>

            <div className="mt-4">
              <label htmlFor="p-specs" className="text-sm font-semibold">
                Specifications{" "}
                <span className="font-normal text-muted">(one per line, e.g. Lens Width: 52mm)</span>
              </label>
              <textarea
                id="p-specs"
                rows={3}
                value={form.specs}
                onChange={(e) => set("specs", e.target.value)}
                className={inputClass}
              />
            </div>

            <div className="mt-4">
              <span className="text-sm font-semibold">Photo Gallery</span>
              <div className="mt-2 flex flex-wrap items-center gap-3">
                {form.images.map((url) => (
                  <div key={url} className="group relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={url}
                      alt=""
                      className={`h-20 w-20 rounded-xl border-2 object-cover ${
                        form.imageUrl === url ? "border-gold" : "border-line"
                      }`}
                    />
                    <div className="absolute inset-0 flex items-center justify-center gap-1 rounded-xl bg-black/50 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => set("imageUrl", url)}
                        title="Set as main photo"
                        className="cursor-pointer rounded bg-white/90 px-1.5 py-0.5 text-[10px] font-bold text-black"
                      >
                        Main
                      </button>
                      <button
                        type="button"
                        onClick={() => removeImage(url)}
                        title="Remove"
                        className="cursor-pointer rounded bg-red-500/90 px-1.5 py-0.5 text-[10px] font-bold text-white"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                ))}
                <label className="flex h-20 w-20 cursor-pointer items-center justify-center rounded-xl border border-dashed border-line text-muted transition-colors duration-200 hover:border-gold hover:text-gold">
                  <UploadIcon className="h-6 w-6" />
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="sr-only"
                    onChange={(e) => {
                      if (e.target.files?.length) handleUpload(e.target.files);
                    }}
                  />
                </label>
              </div>
              {uploading && <p className="mt-2 text-xs text-gold">Uploading to Cloudinary…</p>}
            </div>

            <div className="mt-5 space-y-3">
              <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={form.featured}
                  onChange={(e) => set("featured", e.target.checked)}
                  className="h-4 w-4 cursor-pointer accent-current"
                />
                Featured on homepage
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={form.visible}
                  onChange={(e) => set("visible", e.target.checked)}
                  className="h-4 w-4 cursor-pointer accent-current"
                />
                Show on public website{" "}
                <span className="font-normal text-muted">(uncheck to keep it admin-only)</span>
              </label>
            </div>

            <div className="mt-7 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="cursor-pointer rounded-full border border-line px-6 py-2.5 text-sm font-semibold transition-colors duration-200 hover:border-gold hover:text-gold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || uploading}
                className="cursor-pointer rounded-full bg-gold-bright px-7 py-2.5 text-sm font-bold uppercase tracking-[0.1em] text-black transition-transform duration-200 hover:scale-[1.02] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {saving ? "Saving…" : editing === "" ? "Create Product" : "Save Changes"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

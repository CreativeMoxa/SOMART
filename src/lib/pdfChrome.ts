"use client";

import type { jsPDF } from "jspdf";

// Shared visual language for every generated PDF (invoices, quotations, and
// reports) so they all match the SOMART letterhead: a lavender brand banner
// (logo, name, contact lines), soft lavender corners, and a centered footer.

// Brand document palette — deep navy ink with soft lavender accents. (Names
// kept for compatibility; the decor/band greys are now lavender.)
export const DECOR_GREY: [number, number, number] = [235, 233, 251]; // #ebe9fb
export const BAND_GREY: [number, number, number] = [238, 240, 252]; // #eef0fc
export const INK: [number, number, number] = [22, 34, 92]; // #16225c navy
export const MUTED: [number, number, number] = [91, 100, 120]; // #5b6478

type LoadedImage = { dataUrl: string; width: number; height: number };

// Draw an image file to a canvas and cache it as a PNG data URL. Time-boxed so
// a missing/slow asset never hangs the export. `invert` flips colors (used for
// the white-on-black wordmark so it reads on a white page).
const imageCache = new Map<string, LoadedImage | null>();
export async function loadImageData(
  src: string,
  invert = false
): Promise<LoadedImage | null> {
  const key = `${src}|${invert}`;
  if (imageCache.has(key)) return imageCache.get(key) ?? null;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      const timer = setTimeout(() => reject(new Error("image timeout")), 3000);
      el.onload = () => {
        clearTimeout(timer);
        resolve(el);
      };
      el.onerror = (e) => {
        clearTimeout(timer);
        reject(e);
      };
      el.src = src;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      imageCache.set(key, null);
      return null;
    }
    ctx.drawImage(img, 0, 0);
    if (invert) {
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < data.data.length; i += 4) {
        data.data[i] = 255 - data.data[i];
        data.data[i + 1] = 255 - data.data[i + 1];
        data.data[i + 2] = 255 - data.data[i + 2];
      }
      ctx.putImageData(data, 0, 0);
    }
    const result: LoadedImage = {
      dataUrl: canvas.toDataURL("image/png"),
      width: canvas.width,
      height: canvas.height,
    };
    imageCache.set(key, result);
    return result;
  } catch {
    imageCache.set(key, null);
    return null;
  }
}

// Soft lavender organic curves in the bottom corners (the brand banner covers
// the top). Drawn first so all content paints on top.
export function drawDecor(pdf: jsPDF, pageWidth: number, pageHeight: number) {
  pdf.setFillColor(...DECOR_GREY);
  // Bottom-left and bottom-right corners.
  pdf.ellipse(10, pageHeight + 10, 150, 85, "F");
  pdf.ellipse(pageWidth - 20, pageHeight + 24, 190, 105, "F");
}

// A small navy circular badge with a white glyph (location / phone / website),
// rendered as an SVG data URL so it can be rasterized and placed in the PDF —
// matching the icons on the HTML print document.
type ContactIcon = "location" | "phone" | "website";
function contactBadgeSvg(kind: ContactIcon): string {
  const glyph =
    kind === "location"
      ? '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>'
      : kind === "phone"
      ? '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.4-1.2a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2Z"/>'
      : '<circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19M12 2.5c2.7 2.7 4 6 4 9.5s-1.3 6.8-4 9.5c-2.7-2.7-4-6-4-9.5s1.3-6.8 4-9.5Z"/>';
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="96" height="96">' +
    '<circle cx="12" cy="12" r="12" fill="#16225c"/>' +
    '<g transform="translate(12 12) scale(0.52) translate(-12 -12)" fill="none" stroke="#fff" ' +
    'stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
    glyph +
    "</g></svg>";
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

// Business details shown in the brand banner. Pass the shop's Settings values.
export type BrandInfo = {
  companyName?: string;
  location?: string;
  phone?: string;
  website?: string;
  logoUrl?: string;
};

// Pick the banner fields from a business/settings object.
export function brandOf(b: {
  companyName?: string;
  address?: string;
  phone?: string;
  website?: string;
  elementLogoUrl?: string;
}): BrandInfo {
  return {
    companyName: b.companyName,
    location: b.address,
    phone: b.phone,
    website: b.website,
    logoUrl: b.elementLogoUrl,
  };
}

// Brand banner (matches the SOMART letterhead): a full-width soft-lavender band
// with a gently curved bottom edge. Centered inside it: the navy logo mark, the
// company name in bold navy, then location / website / phone lines, each led by
// a navy round icon. `compact` is a short single-row version for dense one-page
// forms. Returns the y where page content can safely begin.
export async function drawBrandBanner(
  pdf: jsPDF,
  pageWidth: number,
  info: BrandInfo,
  opts: { compact?: boolean } = {}
): Promise<number> {
  const compact = Boolean(opts.compact);
  const cx = pageWidth / 2;
  const name = (info.companyName || "SOMART").toUpperCase();
  const lines: { text: string; kind: ContactIcon }[] = [];
  if (info.location) lines.push({ text: info.location, kind: "location" });
  if (info.website) lines.push({ text: info.website, kind: "website" });
  if (info.phone) lines.push({ text: info.phone, kind: "phone" });

  const logoSize = compact ? 30 : 60;
  const logoY = compact ? 12 : 22;
  const nameSize = compact ? 15 : 26;
  const nameY = logoY + logoSize + (compact ? 15 : 28);
  const textSize = compact ? 8.5 : 11.5;
  const iconSize = compact ? 10 : 16;
  const iconGap = compact ? 4 : 7;
  const firstLineY = nameY + (compact ? 16 : 26);
  const step = 21;

  // Layout first so the band can be sized to its content.
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(textSize);
  const widths = lines.map((l) => iconSize + iconGap + pdf.getTextWidth(l.text));
  const lastY = lines.length === 0 ? nameY : compact ? firstLineY : firstLineY + step * (lines.length - 1);
  const bandBottom = lastY + (compact ? 12 : 18);
  const dip = compact ? 9 : 18;

  // Band + curved lower edge (deepest a little right of center, like the letterhead).
  pdf.setFillColor(...DECOR_GREY);
  pdf.rect(0, 0, pageWidth, bandBottom, "F");
  pdf.ellipse(pageWidth * 0.58, bandBottom, pageWidth * 0.8, dip, "F");

  const mark = await loadImageData(info.logoUrl || "/logo-mark-navy.png");
  if (mark) {
    const w = logoSize * (mark.width / mark.height || 1);
    pdf.addImage(mark.dataUrl, "PNG", cx - w / 2, logoY, w, logoSize);
  }

  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(nameSize);
  pdf.setTextColor(...INK);
  pdf.text(name, cx, nameY, { align: "center" });

  const drawLine = async (l: (typeof lines)[number], x: number, y: number) => {
    const badge = await loadImageData(contactBadgeSvg(l.kind));
    if (badge) pdf.addImage(badge.dataUrl, "PNG", x, y - iconSize * 0.78, iconSize, iconSize);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(textSize);
    pdf.setTextColor(...MUTED);
    pdf.text(l.text, x + iconSize + iconGap, y);
  };

  if (compact) {
    // One centered row: icon text · icon text · icon text.
    const sep = 18;
    const total = widths.reduce((a, w) => a + w, 0) + sep * Math.max(0, lines.length - 1);
    let x = cx - total / 2;
    for (let i = 0; i < lines.length; i++) {
      await drawLine(lines[i], x, firstLineY);
      x += widths[i] + sep;
    }
  } else {
    for (let i = 0; i < lines.length; i++) {
      await drawLine(lines[i], cx - widths[i] / 2, firstLineY + step * i);
    }
  }

  return bandBottom + dip + (compact ? 10 : 16);
}

// Page header used by every generated PDF — now always the brand banner.
// (`tagline`/`contactStack` are accepted for older callers but no longer used.)
export async function drawHeader(
  pdf: jsPDF,
  opts: BrandInfo & {
    pageWidth: number;
    margin?: number;
    tagline?: string;
    contactStack?: boolean;
    compact?: boolean;
  }
): Promise<number> {
  return drawBrandBanner(pdf, opts.pageWidth, opts, { compact: opts.compact });
}

// Centered thank-you footer + page number, drawn on every page.
export function drawFooter(
  pdf: jsPDF,
  opts: {
    pageWidth: number;
    pageHeight: number;
    footer?: string;
    pageNumber: number;
    pageCount: number;
  }
) {
  const { pageWidth, pageHeight, footer, pageNumber, pageCount } = opts;
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9.5);
  pdf.setTextColor(...MUTED);
  if (footer) {
    pdf.text(footer, pageWidth / 2, pageHeight - 46, { align: "center" });
  }
  pdf.setFontSize(8.5);
  pdf.setTextColor(150);
  pdf.text(`Page ${pageNumber} / ${pageCount}`, pageWidth / 2, pageHeight - 32, {
    align: "center",
  });
}

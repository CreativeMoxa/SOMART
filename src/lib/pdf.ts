"use client";

import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import {
  drawDecor,
  drawHeader,
  drawFooter,
  BAND_GREY,
  INK,
  MUTED,
} from "@/lib/pdfChrome";
import { invoiceBalance } from "@/lib/invoiceStatus";

// One-click PDF download for invoices/quotations, generated fully client-side
// to match the branded template (grey corner curves, tagline+logo header,
// customer block, date band, black-header table, totals box, thank-you footer).

export type PdfLineItem = { name: string; price: number; qty: number };

export type PdfDocument = {
  number: string;
  customerName: string;
  customerPhone: string;
  customerAddress?: string;
  items: PdfLineItem[];
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  amountPaid?: number; // part-payment received so far
  status: string;
  dueDate?: string;
  validUntil?: string;
  notes: string;
  createdAt: string;
  // Number of the Sale this invoice is connected to (set once paid), shown in
  // the Payment Communication line so the document points at its sale.
  saleNumber?: string | null;
};

export type PdfBusiness = {
  companyName: string;
  address: string;
  phone: string;
  email: string;
  invoiceFooter: string;
  tagline?: string;
  bankAccount?: string;
  currencySymbol?: string;
  website?: string;
};

function shortDate(d: string | Date) {
  const date = new Date(d);
  if (isNaN(date.getTime())) return String(d);
  return `${String(date.getDate()).padStart(2, "0")}/${String(
    date.getMonth() + 1
  ).padStart(2, "0")}/${date.getFullYear()}`;
}

export async function downloadDocumentPdf(
  doc: PdfDocument,
  business: PdfBusiness,
  kind: "invoice" | "quotation"
) {
  const symbol = business.currencySymbol || "$";
  const money = (n: number) => `${symbol} ${n.toFixed(2)}`;

  const pdf = new jsPDF({ unit: "pt", format: "a4" });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 40;

  drawDecor(pdf, pageWidth, pageHeight);
  await drawHeader(pdf, {
    pageWidth,
    margin,
    tagline: business.tagline || business.companyName,
    companyName: business.companyName,
    location: business.address,
    phone: business.phone,
    website: business.website,
    contactStack: true,
  });

  // Customer block (left) + document title (right).
  const blockY = 176;
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(11);
  pdf.setTextColor(...INK);
  pdf.text(doc.customerName || "Customer", margin, blockY);
  if (doc.customerAddress) {
    pdf.setFontSize(10);
    pdf.setTextColor(...MUTED);
    const addrLines = pdf.splitTextToSize(doc.customerAddress, 220);
    pdf.text(addrLines, margin, blockY + 15);
  }

  const title = kind === "invoice" ? "Invoice" : "Quotation";
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(21);
  pdf.setTextColor(...INK);
  pdf.text(`${title} ${doc.number}`, pageWidth - margin, blockY + 6, {
    align: "right",
  });

  // Date band (full-width soft-grey rounded panel).
  const bandY = 214;
  const bandH = 48;
  pdf.setFillColor(...BAND_GREY);
  pdf.roundedRect(margin, bandY, pageWidth - margin * 2, bandH, 5, 5, "F");
  const col2X = margin + (pageWidth - margin * 2) * 0.44;
  const leftLabel = kind === "invoice" ? "Invoice Date" : "Quotation Date";
  const rightLabel = kind === "invoice" ? "Due Date" : "Valid Until";
  const rightValue = kind === "invoice" ? doc.dueDate : doc.validUntil;
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(9.5);
  pdf.setTextColor(...INK);
  pdf.text(leftLabel, margin + 16, bandY + 19);
  pdf.text(rightLabel, col2X, bandY + 19);
  pdf.setFont("helvetica", "normal");
  pdf.setTextColor(...MUTED);
  pdf.text(shortDate(doc.createdAt), margin + 16, bandY + 35);
  if (rightValue) pdf.text(shortDate(rightValue), col2X, bandY + 35);

  // Items table — soft rounded frame with a navy rounded-top header, light
  // row-only dividers (no hard grid), matching the HTML print document.
  const RADIUS = 7;
  const ROW_LINE: [number, number, number] = [216, 218, 232]; // #d8dae8
  const AMOUNT_FILL: [number, number, number] = [243, 244, 252]; // #f3f4fc
  const tableRef = { top: 0 };

  autoTable(pdf, {
    startY: bandY + bandH + 18,
    margin: { left: margin, right: margin },
    head: [["Description", "Quantity", "Unit Price", "Amount"]],
    body: doc.items.map((i) => [
      i.name,
      i.qty.toFixed(2),
      i.price.toFixed(2),
      money(i.price * i.qty),
    ]),
    theme: "plain",
    styles: {
      font: "helvetica",
      fontSize: 10,
      cellPadding: { top: 8, right: 10, bottom: 8, left: 12 },
      textColor: 40,
      lineWidth: 0,
    },
    headStyles: {
      textColor: 255,
      fontStyle: "normal",
      cellPadding: { top: 9, right: 10, bottom: 9, left: 12 },
    },
    columnStyles: {
      0: { halign: "left" },
      1: { halign: "right", cellWidth: 72 },
      2: { halign: "right", cellWidth: 76 },
      3: { halign: "right", cellWidth: 84 },
    },
    didParseCell: (data) => {
      // Suppress the per-cell head background so we can paint one rounded bar.
      if (data.section === "head") {
        (data.cell.styles as { fillColor: unknown }).fillColor = false;
      }
    },
    willDrawCell: (data) => {
      if (data.section === "head" && data.column.index === 0) {
        const x = margin;
        const w = pageWidth - margin * 2;
        const y = data.cell.y;
        const h = data.row.height;
        tableRef.top = y;
        // Navy header: rounded on top, squared at the bottom so it meets the body.
        pdf.setFillColor(...INK);
        pdf.roundedRect(x, y, w, h, RADIUS, RADIUS, "F");
        pdf.rect(x, y + h / 2, w, h / 2, "F");
      }
      // Light tint behind the Amount column.
      if (data.section === "body" && data.column.index === 3) {
        pdf.setFillColor(...AMOUNT_FILL);
        pdf.rect(data.cell.x, data.cell.y, data.cell.width, data.cell.height, "F");
      }
    },
    didDrawCell: (data) => {
      // Row divider under every body row except the last.
      if (data.section === "body" && data.column.index === 0) {
        const isLast = data.row.index === doc.items.length - 1;
        if (!isLast) {
          pdf.setDrawColor(...ROW_LINE);
          pdf.setLineWidth(0.5);
          const y = data.cell.y + data.row.height;
          pdf.line(margin, y, pageWidth - margin, y);
        }
      }
    },
  });

  const finalY =
    (pdf as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;

  // Rounded outer frame around the whole table.
  pdf.setDrawColor(...ROW_LINE);
  pdf.setLineWidth(0.7);
  pdf.roundedRect(
    margin,
    tableRef.top,
    pageWidth - margin * 2,
    finalY - tableRef.top,
    RADIUS,
    RADIUS,
    "S"
  );

  // Totals box (right), with optional breakdown above the black Total row.
  const boxRight = pageWidth - margin;
  const boxLeft = boxRight - 235;
  const rowH = 26;
  let ry = finalY;

  const drawTotalRow = (
    label: string,
    value: string,
    opts: { black?: boolean; bold?: boolean; italic?: boolean } = {}
  ) => {
    if (opts.black) {
      pdf.setFillColor(...INK);
      pdf.roundedRect(boxLeft, ry, boxRight - boxLeft, rowH, 5, 5, "F");
      pdf.setTextColor(255);
    } else {
      pdf.setDrawColor(210);
      pdf.setLineWidth(0.5);
      pdf.rect(boxLeft, ry, boxRight - boxLeft, rowH, "S");
      pdf.setTextColor(...INK);
    }
    pdf.setFontSize(10.5);
    pdf.setFont("helvetica", opts.italic ? "italic" : opts.bold ? "bold" : "normal");
    pdf.text(label, boxLeft + 12, ry + rowH / 2 + 3.5);
    pdf.setFont("helvetica", opts.black || opts.bold ? "bold" : "normal");
    pdf.text(value, boxRight - 12, ry + rowH / 2 + 3.5, { align: "right" });
    ry += rowH;
  };

  if (doc.discount > 0 || doc.tax > 0) {
    drawTotalRow("Subtotal", money(doc.subtotal));
    if (doc.discount > 0) drawTotalRow("Discount", `- ${money(doc.discount)}`);
    if (doc.tax > 0) drawTotalRow("Tax", money(doc.tax));
  }
  drawTotalRow("Total", money(doc.total), { black: true });
  const isPaid = kind === "invoice" && doc.status === "paid";
  if (isPaid) {
    drawTotalRow(`Paid on ${shortDate(doc.createdAt)}`, money(doc.total), {
      italic: true,
    });
    drawTotalRow("Amount Due", money(0), { bold: true });
  } else if (kind === "invoice") {
    const paid = doc.amountPaid ?? 0;
    if (paid > 0) drawTotalRow("Amount Paid", money(paid), { italic: true });
    drawTotalRow("Amount Due", money(invoiceBalance(doc.total, paid)), { bold: true });
  }

  // Payment info (left), aligned near the top of the totals box.
  let py = finalY + 18;
  pdf.setFontSize(10);
  pdf.setTextColor(...INK);
  const commLabel = "Payment Communication: ";
  const commValue = doc.saleNumber || doc.number;
  pdf.setFont("helvetica", "normal");
  pdf.text(commLabel, margin, py);
  pdf.setFont("helvetica", "bold");
  pdf.text(commValue, margin + pdf.getTextWidth(commLabel), py);
  if (business.bankAccount) {
    py += 16;
    const acctLabel = "on this account: ";
    pdf.setFont("helvetica", "normal");
    pdf.text(acctLabel, margin, py);
    pdf.setFont("helvetica", "bold");
    pdf.text(business.bankAccount, margin + pdf.getTextWidth(acctLabel), py);
  }

  // Notes (below both columns).
  const belowY = Math.max(ry, py) + 24;
  if (doc.notes) {
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(8);
    pdf.setTextColor(...MUTED);
    pdf.text("NOTES", margin, belowY);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(10);
    pdf.setTextColor(40);
    pdf.text(pdf.splitTextToSize(doc.notes, pageWidth - margin * 2), margin, belowY + 14);
  }

  // Footer on every page.
  const pageCount = pdf.getNumberOfPages();
  for (let p = 1; p <= pageCount; p++) {
    pdf.setPage(p);
    drawFooter(pdf, {
      pageWidth,
      pageHeight,
      footer: business.invoiceFooter,
      pageNumber: p,
      pageCount,
    });
  }

  // Manual blob download — reliable in every browser context.
  const blob = pdf.output("blob");
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${doc.number}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

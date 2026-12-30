// orders.js — everything computed from Order records: totals, filters, insights,
// Excel export / import and PDF output. Orders link to the Customer and Product
// masters by id (customerId / line.productId); line.productName is only a fallback
// for imported rows whose quality is not in the Product master.

import * as XLSX from "xlsx";
import { getCompanyName, getIndentHeader } from "../services/companyProfile";
import { formatCurrency, formatDate, newId } from "./helpers";
import { ORDER_CLOSED_STATUS } from "../data/schema";

export const num = (v) => Number(String(v ?? "").replace(/,/g, "")) || 0;
const pad = (n) => String(n).padStart(2, "0");
export const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayIso = () => isoOf(new Date());
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthLabel = (ym) => `${MON[+ym.slice(5, 7) - 1]} ${ym.slice(2, 4)}`;
export const inr = (n) => formatCurrency(n);
export function compact(n) {
  const v = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (v >= 1e7) return `${sign}₹${(v / 1e7).toFixed(2)} Cr`;
  if (v >= 1e5) return `${sign}₹${(v / 1e5).toFixed(2)} L`;
  if (v >= 1e3) return `${sign}₹${(v / 1e3).toFixed(1)}k`;
  return `${sign}₹${Math.round(v)}`;
}
// rates always show two decimals (95 -> 95.00)
export const rateText = (n) => Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function qtyText(n) { return (Math.round(n * 100) / 100).toLocaleString("en-IN"); }

// ---------- per-order maths ----------
export const lineAmt = (l) => num(l.qty) * num(l.rate);
export const orderQty = (o) => (o.lines || []).reduce((s, l) => s + num(l.qty), 0);
export const orderValue = (o) => (o.lines || []).reduce((s, l) => s + lineAmt(l), 0);
// Goods arrive in lots: line.receipts = [{ id, date, ref (challan / bill no), qty }]. Received may exceed the ordered qty.
// line.dispatchedQty always holds the receipts' sum (older orders only have this number).
export const lineReceived = (l) => (l.receipts?.length ? l.receipts.reduce((s, r) => s + num(r.qty), 0) : num(l.dispatchedQty));
export const lineBalance = (l) => num(l.qty) - lineReceived(l); // negative = excess received
export const orderDispatched = (o) => (o.lines || []).reduce((s, l) => s + lineReceived(l), 0);
export const orderPending = (o) => (o.lines || []).reduce((s, l) => s + Math.max(0, lineBalance(l)), 0);
export const orderExcess = (o) => (o.lines || []).reduce((s, l) => s + Math.max(0, -lineBalance(l)), 0);
export const balText = (l) => { const b = lineBalance(l); return b > 0 ? `Balance ${qtyText(b)}` : b < 0 ? `Excess +${qtyText(-b)}` : "Complete"; };
export const sortedLines = (o, ctx) => [...(o.lines || [])].sort((a, b) => ctx.lineName(a).localeCompare(ctx.lineName(b)) || String(a.shade || "").localeCompare(String(b.shade || "")));
export const orderCommission = (o) => (orderValue(o) * num(o.commissionPct)) / 100;
export const isOpen = (o) => !ORDER_CLOSED_STATUS.includes(o.status);
export const daysLate = (o) => {
  if (!isOpen(o) || !o.deliveryDate) return 0;
  const d = Math.floor((new Date(`${todayIso()}T00:00:00`) - new Date(`${o.deliveryDate}T00:00:00`)) / 864e5);
  return d > 0 ? d : 0;
};
export const orderAge = (o) => Math.max(0, Math.floor((new Date(`${todayIso()}T00:00:00`) - new Date(`${(o.date || todayIso()).slice(0, 10)}T00:00:00`)) / 864e5));

export function nextOrderNo(orders) {
  const max = orders.reduce((m, o) => Math.max(m, Number(String(o.orderNo || "").replace(/\D/g, "")) || 0), 0);
  return `ORD-${String(max + 1).padStart(4, "0")}`;
}
export const blankLine = () => ({ id: newId(), productId: "", productName: "", shade: "", qty: "", unit: "Mtr", rate: "", dispatchedQty: 0, receipts: [] });

// Resolve ids against the masters once, so every screen / export reads the same names.
export function makeCtx(customers, products) {
  const cById = new Map(customers.map((c) => [c.id, c]));
  const pById = new Map(products.map((p) => [p.id, p]));
  const customerName = (o) => cById.get(o.customerId)?.name || "—";
  const lineName = (l) => pById.get(l.productId)?.qualityName || l.productName || "—";
  const millOf = (o, l) => (l ? pById.get(l.productId)?.millName : "") || o.millName || "";
  return { cById, pById, customerName, lineName, millOf };
}

// ---------- ranges ----------
export const fyStart = (d = new Date()) => `${d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1}-04-01`;
export function rangeBounds(key) {
  const now = new Date();
  const t = isoOf(now);
  if (key === "month") return [`${t.slice(0, 7)}-01`, t];
  if (key === "3m") return [isoOf(new Date(now.getFullYear(), now.getMonth() - 2, 1)), t];
  if (key === "fy") return [fyStart(now), t];
  return ["", ""];
}
export const RANGES = [["month", "This month"], ["3m", "3 months"], ["fy", "This FY"], ["all", "All"]];

// ---------- filters ----------
export function filterOrders(orders, ctx, { q = "", status = "open", customerId = "", from = "", to = "" }) {
  const needle = q.trim().toLowerCase();
  return orders
    .filter((o) => {
      if (status === "open" ? !isOpen(o) : status !== "all" && o.status !== status) return false;
      if (customerId && o.customerId !== customerId) return false;
      const d = (o.date || "").slice(0, 10);
      if (from && d < from) return false;
      if (to && d > to) return false;
      if (!needle) return true;
      const hay = [o.orderNo, o.poNumber, ctx.customerName(o), o.millName, o.remarks, ...(o.lines || []).map((l) => `${ctx.lineName(l)} ${l.shade}`)].join(" ").toLowerCase();
      return hay.includes(needle);
    })
    .sort((a, b) => (b.date || "").localeCompare(a.date || "") || (b.orderNo || "").localeCompare(a.orderNo || ""));
}

// ---------- insights ----------
const bump = (m, k, add) => { const x = m.get(k) || { key: k, orders: 0, qty: 0, value: 0 }; x.orders += add.orders || 0; x.qty += add.qty || 0; x.value += add.value || 0; m.set(k, x); };
const top = (m, n = 10) => [...m.values()].sort((a, b) => b.value - a.value || b.qty - a.qty).slice(0, n);

export function buildInsights(allOrders, ctx, tickets = [], [from, to] = ["", ""]) {
  const inRange = (o) => { const d = (o.date || "").slice(0, 10); return (!from || d >= from) && (!to || d <= to); };
  const live = allOrders.filter((o) => o.status !== "Cancelled");
  const orders = live.filter(inRange);
  const byCustomer = new Map(); const byQuality = new Map(); const byMill = new Map(); const byMonth = new Map(); const bySource = new Map();
  orders.forEach((o) => {
    const v = orderValue(o);
    bump(byCustomer, ctx.customerName(o), { orders: 1, qty: orderQty(o), value: v });
    bump(bySource, o.source || "—", { orders: 1, qty: orderQty(o), value: v });
    bump(byMonth, (o.date || "").slice(0, 7), { orders: 1, qty: orderQty(o), value: v });
    (o.lines || []).forEach((l) => {
      bump(byQuality, ctx.lineName(l), { orders: 1, qty: num(l.qty), value: lineAmt(l) });
      bump(byMill, ctx.millOf(o, l) || "—", { orders: 1, qty: num(l.qty), value: lineAmt(l) });
    });
  });
  const months = [...byMonth.values()].filter((m) => m.key).sort((a, b) => a.key.localeCompare(b.key)).map((m) => ({ ...m, label: monthLabel(m.key) }));
  const value = orders.reduce((s, o) => s + orderValue(o), 0);
  const qty = orders.reduce((s, o) => s + orderQty(o), 0);
  const open = live.filter(isOpen);
  const overdue = open.filter((o) => daysLate(o) > 0).sort((a, b) => daysLate(b) - daysLate(a));
  const statusCount = {};
  allOrders.filter(inRange).forEach((o) => { statusCount[o.status] = (statusCount[o.status] || 0) + 1; });

  // customers: new vs repeat in range (repeat = had an earlier order before this range, or 2+ in range)
  const firstDate = new Map();
  live.forEach((o) => { const d = (o.date || "").slice(0, 10); if (!firstDate.has(o.customerId) || d < firstDate.get(o.customerId)) firstDate.set(o.customerId, d); });
  const activeCust = new Set(orders.map((o) => o.customerId));
  const newCust = [...activeCust].filter((id) => from && firstDate.get(id) >= from).length;

  // sample → order: customers with an approved / price-stage sample and no order in the last 60 days
  const cutoff = isoOf(new Date(Date.now() - 60 * 864e5));
  const lastOrder = new Map();
  live.forEach((o) => { const d = (o.date || "").slice(0, 10); if (d > (lastOrder.get(o.customerId) || "")) lastOrder.set(o.customerId, d); });
  const pending = new Map();
  tickets.filter((t) => ["Approved", "Price Discussion"].includes(t.stage)).forEach((t) => {
    if ((lastOrder.get(t.customerId) || "") >= cutoff) return;
    const x = pending.get(t.customerId) || { customerId: t.customerId, name: ctx.cById.get(t.customerId)?.name || "—", n: 0, items: [] };
    x.n++; x.items.push(`${ctx.pById.get(t.productId)?.qualityName || "Sample"}${t.shade ? ` ${t.shade}` : ""}`); pending.set(t.customerId, x);
  });

  return {
    orders, value, qty, count: orders.length, avg: orders.length ? value / orders.length : 0, commission: orders.reduce((s, o) => s + orderCommission(o), 0),
    customers: top(byCustomer, 10), qualities: top(byQuality, 10), mills: top(byMill, 8), sources: top(bySource, 8), months,
    open, openValue: open.reduce((s, o) => s + orderValue(o), 0), pendingQty: open.reduce((s, o) => s + orderPending(o), 0),
    overdue, statusCount, activeCustomers: activeCust.size, newCustomers: newCust,
    awaitingOrder: [...pending.values()].sort((a, b) => b.n - a.n),
    ageing: [["0-7 d", 0, 7], ["8-15 d", 8, 15], ["16-30 d", 16, 30], ["30+ d", 31, 9999]].map(([label, lo, hi]) => {
      const list = open.filter((o) => { const a = orderAge(o); return a >= lo && a <= hi; });
      return { label, n: list.length, value: list.reduce((s, o) => s + orderValue(o), 0) };
    }),
  };
}

// ---------- Excel export ----------
const toDate = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00Z`) : "");

export function downloadOrdersExcel(list, ctx, filename, tickets = []) {
  const wb = XLSX.utils.book_new();
  const fmt = (ws, rows, dateCols, numCols) => {
    for (let i = 0; i < rows; i++) {
      const r = i + 2;
      dateCols.forEach((c) => { if (ws[`${c}${r}`]?.t === "d") ws[`${c}${r}`].z = "dd-mmm-yyyy"; });
      numCols.forEach((c) => { if (ws[`${c}${r}`]?.t === "n") ws[`${c}${r}`].z = "#,##0"; });
    }
  };

  // 1) Order Lines — one row per quality + shade, order details repeated on every row (filter / pivot friendly)
  const lhead = ["Order No", "Order Date", "Customer", "PO No", "Quality", "Shade", "Mill", "Ordered Qty", "Unit", "Rate", "Amount", "Received Qty", "Balance Qty", "Excess Qty", "Delivery By", "Status"];
  const lrows = [];
  list.forEach((o) => sortedLines(o, ctx).forEach((l) => {
    const b = lineBalance(l);
    lrows.push([o.orderNo, toDate(o.date), ctx.customerName(o), o.poNumber || "", ctx.lineName(l), l.shade || "", ctx.millOf(o, l), num(l.qty), l.unit || "", num(l.rate) || "", lineAmt(l) || "", lineReceived(l), Math.max(0, b), Math.max(0, -b), toDate(o.deliveryDate), o.status]);
  }));
  const ls = XLSX.utils.aoa_to_sheet([lhead, ...lrows], { cellDates: true });
  fmt(ls, lrows.length, ["B", "O"], ["H", "J", "K", "L", "M", "N"]);
  for (let r = 2; r <= lrows.length + 1; r++) if (ls[`J${r}`]?.t === "n") ls[`J${r}`].z = "#,##0.00";
  ls["!cols"] = [10, 12, 32, 12, 28, 14, 20, 11, 7, 9, 12, 11, 11, 10, 12, 16].map((w) => ({ wch: w }));
  if (lrows.length) {
    ls["!autofilter"] = { ref: `A1:P${lrows.length + 1}` };
    const t = lrows.length + 2;
    XLSX.utils.sheet_add_aoa(ls, [["Total"]], { origin: `A${t}` });
    // formulas stay live under filters; cached values are written too so previews that do not calculate still show totals
    ["H", "K", "L", "M", "N"].forEach((c) => { const i = c.charCodeAt(0) - 65; ls[`${c}${t}`] = { t: "n", f: `SUBTOTAL(9,${c}2:${c}${t - 1})`, v: lrows.reduce((a, r) => a + num(r[i]), 0), z: "#,##0" }; });
    ls["!ref"] = `A1:P${t}`;
  }
  ls["!freeze"] = { xSplit: 0, ySplit: 1 };

  // 2) Item-Shade summary — same quality + shade added up across the listed orders
  const ish = new Map();
  list.forEach((o) => (o.lines || []).forEach((l) => {
    const k = `${ctx.lineName(l)}||${String(l.shade || "").trim().toLowerCase()}`;
    const x = ish.get(k) || { q: ctx.lineName(l), sh: l.shade || "", orders: new Set(), qty: 0, rec: 0, bal: 0, val: 0 };
    x.orders.add(o.id); x.qty += num(l.qty); x.rec += lineReceived(l); x.bal += Math.max(0, lineBalance(l)); x.val += lineAmt(l);
    ish.set(k, x);
  }));
  const irows = [...ish.values()].sort((a, b) => a.q.localeCompare(b.q) || a.sh.localeCompare(b.sh)).map((x) => [x.q, x.sh, x.orders.size, x.qty, x.rec, x.bal, x.val]);
  const is = XLSX.utils.aoa_to_sheet([["Quality", "Shade", "Orders", "Ordered Qty", "Received Qty", "Balance Qty", "Value"], ...irows]);
  fmt(is, irows.length, [], ["D", "E", "F", "G"]);
  is["!cols"] = [30, 16, 8, 13, 13, 12, 14].map((w) => ({ wch: w }));
  if (irows.length) is["!autofilter"] = { ref: `A1:G${irows.length + 1}` };

  // 3) Order Summary — one row per order (consolidated)
  const head = ["Order No", "Date", "Customer", "PO No", "Source", "Status", "Mill", "Delivery By", "Qty", "Value", "Received", "Balance", "Excess", "Commission %", "Commission", "Payment Terms", "Remarks"];
  const rows = list.map((o) => [o.orderNo, toDate(o.date), ctx.customerName(o), o.poNumber || "", o.source || "", o.status, o.millName || "", toDate(o.deliveryDate), orderQty(o), orderValue(o), orderDispatched(o), orderPending(o), orderExcess(o), num(o.commissionPct) || "", orderCommission(o) || "", o.paymentTerms || "", o.remarks || ""]);
  const ws = XLSX.utils.aoa_to_sheet([head, ...rows], { cellDates: true });
  fmt(ws, rows.length, ["B", "H"], ["I", "J", "K", "L", "M", "O"]);
  ws["!cols"] = [10, 12, 32, 12, 11, 16, 20, 12, 10, 12, 10, 10, 10, 10, 12, 16, 30].map((w) => ({ wch: w }));
  if (rows.length) ws["!autofilter"] = { ref: `A1:Q${rows.length + 1}` };

  // 4) Customer / quality / mill / month totals
  const ins = buildInsights(list, ctx, tickets);
  const sum = (title, data) => [[title, "Orders", "Qty", "Value"], ...data.map((d) => [d.key, d.orders, d.qty, d.value]), []];
  const ss = XLSX.utils.aoa_to_sheet([...sum("Customer-wise", ins.customers), ...sum("Quality-wise", ins.qualities), ...sum("Mill-wise", ins.mills), ...sum("Month-wise", ins.months.map((m) => ({ ...m, key: m.label })))]);
  ss["!cols"] = [36, 9, 12, 14].map((w) => ({ wch: w }));

  XLSX.utils.book_append_sheet(wb, ls, "Order Lines");
  XLSX.utils.book_append_sheet(wb, is, "Item-Shade Summary");
  XLSX.utils.book_append_sheet(wb, ws, "Order Summary");
  XLSX.utils.book_append_sheet(wb, ss, "Totals");
  XLSX.writeFile(wb, filename);
}

// ---------- Excel import ----------
const IMPORT_HEAD = ["Order Date", "PO No", "Customer", "Quality", "Shade", "Qty", "Unit", "Rate", "Delivery Date", "Mill", "Payment Terms", "Remarks"];
export function downloadOrderTemplate() {
  const ws = XLSX.utils.aoa_to_sheet([IMPORT_HEAD, ["15-12-2026", "PO/123", "Customer name as in master", "Quality name as in master", "White", 1000, "Mtr", 95, "30-12-2026", "", "30 days", ""]]);
  ws["!cols"] = IMPORT_HEAD.map(() => ({ wch: 20 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Orders");
  XLSX.writeFile(wb, "Order_Import_Template.xlsx");
}

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function toIso(v) {
  if (v instanceof Date) return isoOf(new Date(v.getTime() + 12 * 36e5));
  if (typeof v === "number" && v > 30000) { const d = XLSX.SSF.parse_date_code(v); return d ? `${d.y}-${pad(d.m)}-${pad(d.d)}` : ""; }
  const m = String(v ?? "").trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) return `${+m[3] < 100 ? 2000 + +m[3] : m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : "";
}

// Rows with the same customer + PO no (or customer + date when the PO no is blank) become one order.
export async function parseOrderExcel(file, customers, products) {
  const wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
  const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: "" });
  const hi = aoa.findIndex((r) => r.some((c) => /customer|party/i.test(String(c))) && r.some((c) => /qty|quantity/i.test(String(c))));
  if (hi < 0) throw new Error("header");
  const h = aoa[hi].map((c) => String(c).toLowerCase());
  const col = (re) => h.findIndex((c) => re.test(c));
  const ix = { date: col(/order\s*date|^date/), po: col(/^po|po\s*no/), cust: col(/customer|party/), qual: col(/quality|product|item/), shade: col(/shade|colou?r/), qty: col(/qty|quantity/), unit: col(/unit/), rate: col(/rate|price/), del: col(/deliver/), mill: col(/mill/), terms: col(/terms|payment/), rem: col(/remark/) };
  const cBy = new Map(customers.map((c) => [norm(c.name), c]));
  const pBy = new Map(products.map((p) => [norm(p.qualityName), p]));
  const groups = new Map();
  aoa.slice(hi + 1).forEach((r) => {
    const cell = (k) => (ix[k] >= 0 ? r[ix[k]] : "");
    const cname = String(cell("cust")).trim();
    const qty = num(cell("qty"));
    if (!cname || !qty) return;
    const date = toIso(cell("date")) || todayIso();
    const po = String(cell("po")).trim();
    const gk = `${norm(cname)}|${po || date}`;
    const cust = cBy.get(norm(cname)) || customers.find((c) => norm(c.name).includes(norm(cname)) || norm(cname).includes(norm(c.name)));
    const g = groups.get(gk) || { key: gk, customerName: cname, customerId: cust?.id || "", matched: !!cust, date, poNumber: po, deliveryDate: toIso(cell("del")), millName: String(cell("mill")).trim(), paymentTerms: String(cell("terms")).trim(), remarks: String(cell("rem")).trim(), lines: [], use: true };
    const qn = String(cell("qual")).trim();
    const prod = pBy.get(norm(qn));
    g.lines.push({ id: newId(), productId: prod?.id || "", productName: prod ? "" : qn, shade: String(cell("shade")).trim(), qty, unit: String(cell("unit")).trim() || "Mtr", rate: num(cell("rate")) || num(prod?.price) || "", dispatchedQty: 0, inMaster: !!prod });
    groups.set(gk, g);
  });
  return [...groups.values()];
}

// ---------- PDFs ----------
const rs = (n) => formatCurrency(n);
async function pdfLibs() {
  const { jsPDF } = await import("jspdf");
  const { default: autoTable } = await import("jspdf-autotable");
  return { jsPDF, autoTable };
}

// One order, item-wise and shade-wise. tracking=true adds Received / Balance columns (internal status copy);
// the default is the clean confirmation that goes to the customer.
export async function orderPdf(o, ctx, { tracking = false } = {}) {
  if (!tracking) return indentFormPdf(o, ctx);
  const { jsPDF, autoTable } = await pdfLibs();
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const W = doc.internal.pageSize.getWidth();
  const M = 36;
  const cust = ctx.cById.get(o.customerId) || {};
  doc.setFont("helvetica", "bold"); doc.setFontSize(16); doc.text(getCompanyName(), M, 48);
  doc.setFontSize(10); doc.setFont("helvetica", "normal"); doc.text(tracking ? "ORDER STATUS" : "ORDER CONFIRMATION", W - M, 48, { align: "right" });
  doc.setLineWidth(0.8); doc.line(M, 58, W - M, 58);
  doc.setFontSize(10);
  const L = [["Order No", o.orderNo], ["Order Date", formatDate(o.date)], ...(o.poNumber ? [["Customer PO", o.poNumber + (o.poDate ? ` (${formatDate(o.poDate)})` : "")]] : [])];
  const R = [["Delivery By", o.deliveryDate ? formatDate(o.deliveryDate) : "-"], ...(o.paymentTerms ? [["Payment Terms", o.paymentTerms]] : []), ...(tracking ? [["Status", o.status]] : [])];
  L.forEach(([k, v], i) => { doc.setFont("helvetica", "bold"); doc.text(`${k}:`, M, 78 + i * 15); doc.setFont("helvetica", "normal"); doc.text(String(v), M + 78, 78 + i * 15); });
  R.forEach(([k, v], i) => { doc.setFont("helvetica", "bold"); doc.text(`${k}:`, W / 2 + 10, 78 + i * 15); doc.setFont("helvetica", "normal"); doc.text(String(v), W / 2 + 92, 78 + i * 15); });
  doc.setFont("helvetica", "bold"); doc.text("Customer:", M, 138); doc.setFont("helvetica", "normal");
  doc.text([cust.name || "-", [cust.city, cust.state].filter(Boolean).join(", "), cust.gst ? `GST: ${cust.gst}` : ""].filter(Boolean), M + 56, 138);

  const lines = sortedLines(o, ctx);
  const priced = lines.some((l) => num(l.rate));
  const head = ["S.No", "Item (Quality)", "Shade", "Qty", "Unit", ...(priced ? ["Rate", "Amount"] : []), ...(tracking ? ["Received", "Balance"] : [])];
  const body = lines.map((l, i) => [i + 1, ctx.lineName(l), l.shade || "-", qtyText(num(l.qty)), l.unit || "", ...(priced ? [num(l.rate) ? rateText(l.rate) : "-", num(l.rate) ? rs(lineAmt(l)) : "-"] : []), ...(tracking ? [qtyText(lineReceived(l)), balText(l).replace("Balance ", "").replace("Complete", "-")] : [])]);
  const foot = [{ content: "Total", colSpan: 3, styles: { halign: "right" } }, qtyText(orderQty(o)), "", ...(priced ? ["", rs(orderValue(o))] : []), ...(tracking ? [qtyText(orderDispatched(o)), orderExcess(o) ? `+${qtyText(orderExcess(o))}` : qtyText(orderPending(o))] : [])];
  const right = head.map((h, i) => (["Qty", "Rate", "Amount", "Received", "Balance"].includes(h) ? [i, { halign: "right" }] : null)).filter(Boolean);
  autoTable(doc, {
    startY: 180, margin: { left: M, right: M }, head: [head], body, foot: [foot],
    theme: "grid", styles: { font: "helvetica", fontSize: 9, cellPadding: 4, textColor: [0, 0, 0], lineColor: [150, 150, 150], lineWidth: 0.5 },
    headStyles: { fillColor: [235, 235, 235], textColor: [0, 0, 0], fontStyle: "bold" }, footStyles: { fillColor: [245, 245, 245], textColor: [0, 0, 0], fontStyle: "bold" },
    columnStyles: { 0: { cellWidth: 32, halign: "center" }, ...Object.fromEntries(right) },
  });
  let y = doc.lastAutoTable.finalY + 20;
  if (o.remarks) { doc.setFont("helvetica", "bold"); doc.text("Remarks:", M, y); doc.setFont("helvetica", "normal"); doc.text(doc.splitTextToSize(o.remarks, W - 2 * M - 52), M + 52, y); y += 30; }
  if (tracking) {
    // lot-wise receipts under the table
    const recs = [];
    lines.forEach((l) => (l.receipts || []).forEach((r) => recs.push([r.date ? formatDate(r.date) : "-", ctx.lineName(l), l.shade || "-", qtyText(num(r.qty)), r.ref || ""])));
    if (recs.length) autoTable(doc, { startY: y, margin: { left: M, right: M }, head: [["Received on", "Item", "Shade", "Qty", "Challan / Bill"]], body: recs, theme: "grid", styles: { font: "helvetica", fontSize: 8.5, cellPadding: 3, textColor: [0, 0, 0], lineColor: [150, 150, 150], lineWidth: 0.5 }, headStyles: { fillColor: [235, 235, 235], textColor: [0, 0, 0], fontStyle: "bold" }, columnStyles: { 3: { halign: "right" } } });
  } else {
    doc.setFontSize(8); doc.setTextColor(110, 110, 110);
    doc.text("Rates and delivery as confirmed. Subject to mill availability and approval of shade.", M, doc.internal.pageSize.getHeight() - 28);
  }
  return doc.output("blob");
}

// Orders report (landscape): one row per item + shade, order details shown once per order
export async function ordersReportPdf(list, ctx, title) {
  const { jsPDF, autoTable } = await pdfLibs();
  const doc = new jsPDF({ unit: "pt", format: "a4", orientation: "landscape" });
  const W = doc.internal.pageSize.getWidth();
  const M = 28;
  doc.setFont("helvetica", "bold"); doc.setFontSize(15); doc.text(getCompanyName(), M, 42);
  doc.setFont("helvetica", "normal"); doc.setFontSize(10); doc.text(`Date: ${formatDate(todayIso())}`, W - M, 42, { align: "right" });
  doc.line(M, 52, W - M, 52);
  doc.setFont("helvetica", "bold"); doc.setFontSize(12); doc.text(title, M, 72);
  const body = [];
  list.forEach((o) => sortedLines(o, ctx).forEach((l, i) => {
    const first = i === 0;
    const b = lineBalance(l);
    body.push([first ? o.orderNo : "", first ? formatDate(o.date) : "", first ? ctx.customerName(o) : "", first ? o.poNumber || "" : "", ctx.lineName(l), l.shade || "-", qtyText(num(l.qty)), l.unit || "", qtyText(lineReceived(l)), b > 0 ? qtyText(b) : b < 0 ? `+${qtyText(-b)}` : "-", first && o.deliveryDate ? formatDate(o.deliveryDate) : "", first ? o.status : ""]);
  }));
  const qty = list.reduce((s, o) => s + orderQty(o), 0);
  autoTable(doc, {
    startY: 84, margin: { left: M, right: M, bottom: 36 },
    head: [["Order", "Date", "Customer", "PO No", "Item (Quality)", "Shade", "Qty", "Unit", "Received", "Bal / Excess", "Delivery", "Status"]],
    body: body.length ? body : [[{ content: "No orders.", colSpan: 12, styles: { halign: "center" } }]],
    foot: body.length ? [[{ content: `Total — ${list.length} order${list.length === 1 ? "" : "s"}`, colSpan: 6, styles: { halign: "right" } }, qtyText(qty), "", qtyText(list.reduce((s, o) => s + orderDispatched(o), 0)), qtyText(list.reduce((s, o) => s + orderPending(o), 0)), "", ""]] : undefined,
    showFoot: "lastPage", theme: "grid",
    styles: { font: "helvetica", fontSize: 7.5, cellPadding: 3, textColor: [0, 0, 0], lineColor: [150, 150, 150], lineWidth: 0.5 },
    headStyles: { fillColor: [235, 235, 235], textColor: [0, 0, 0], fontStyle: "bold" }, footStyles: { fillColor: [245, 245, 245], textColor: [0, 0, 0], fontStyle: "bold" },
    columnStyles: { 6: { halign: "right" }, 8: { halign: "right" }, 9: { halign: "right" } },
  });
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(110, 110, 110); doc.text(`Page ${i} of ${pages}`, W - M, doc.internal.pageSize.getHeight() - 18, { align: "right" }); }
  return doc.output("blob");
}

// ---------- Indent form (same layout as the printed indent book) ----------
// A5 portrait: letterhead, supplier / billing / GST / ship-to box, indent no / date / transport box,
// Quality | Color | Quantity | Ex Mill Rate table, packing / delivery / payment / remarks lines, signatures.
export async function indentFormPdf(o, ctx) {
  const { jsPDF } = await pdfLibs();
  const doc = new jsPDF({ unit: "pt", format: "a5" });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 20;
  const hd = getIndentHeader();
  const cust = ctx.cById.get(o.customerId) || {};
  const black = [20, 20, 20];
  doc.setTextColor(...black); doc.setDrawColor(...black);

  // letterhead
  doc.setFont("times", "bold"); doc.setFontSize(18); doc.text(hd.name, W / 2, 34, { align: "center" });
  doc.setFontSize(11); doc.text(hd.tagline, W / 2, 50, { align: "center", charSpace: 0.6 });
  doc.setFont("helvetica", "normal"); doc.setFontSize(7.5);
  doc.text(hd.address, W / 2, 64, { align: "center" });
  doc.text(`Contact - ${hd.contact}`, W / 2, 74, { align: "center" });

  // shrink long text to fit its cell (down to 6 pt) instead of cutting it
  const fit = (text, width, size, style = "normal") => {
    doc.setFont("helvetica", style);
    let sz = size;
    doc.setFontSize(sz);
    while (sz > 6 && doc.getTextWidth(text) > width) { sz -= 0.5; doc.setFontSize(sz); }
    return doc.splitTextToSize(text, width)[0];
  };

  // dotted fill line with the value written on it
  const dotted = (label, value, x, y, xEnd, size = 8) => {
    doc.setFont("helvetica", "bold"); doc.setFontSize(8.5); doc.text(label, x, y);
    const lx = label ? x + doc.getTextWidth(label) + 3 : x;
    doc.setLineWidth(0.5); doc.setLineDashPattern([0.8, 1.8], 0); doc.line(lx, y + 2, xEnd, y + 2); doc.setLineDashPattern([], 0);
    if (value) {
      doc.text(fit(String(value), xEnd - lx - 3, size), lx + 2, y - 0.5);
    }
  };

  // supplier / billing box (left) and indent no / date / transport box (right)
  const bx = M, by = 84, bw = 266, bh = 112, rx = bx + bw + 6, rw = W - M - rx;
  doc.setLineWidth(0.9); doc.roundedRect(bx, by, bw, bh, 7, 7); doc.roundedRect(rx, by, rw, bh, 7, 7);
  const lx0 = bx + 8, lx1 = bx + bw - 6;
  const addr = [cust.address, [cust.city, cust.state].filter(Boolean).join(", ")].filter(Boolean).join(", ");
  dotted("Supplier's Details", o.millName || "", lx0, by + 20, lx1);
  dotted("", "", lx0, by + 36, lx1);
  dotted("Billing Address", cust.name || "", lx0, by + 52, lx1, 8.5);
  dotted("", addr, lx0, by + 68, lx1);
  dotted("GST", cust.gst || "", lx0, by + 84, lx1);
  dotted("Ship To", o.shipTo || "", lx0, by + 100, lx1);
  const rl = (label, value, y) => { doc.setFont("helvetica", "bold"); doc.setFontSize(8.5); doc.text(label, rx + 7, y); if (value) { doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.text(doc.splitTextToSize(String(value), rw - 14)[0], rx + 7, y + 11); } };
  rl("Indent No -", o.orderNo, by + 22); rl("Date -", formatDate(o.date), by + 52); rl("Transport -", o.transport || "", by + 82);

  // table
  const lines = sortedLines(o, ctx);
  const rows = Math.max(7, lines.length);
  const tx = M, tw = W - 2 * M;
  const cw = [0.43, 0.185, 0.185, 0.2].map((f) => f * tw);
  const x = [tx, tx + cw[0], tx + cw[0] + cw[1], tx + cw[0] + cw[1] + cw[2], tx + tw];
  const rowH = rows > 9 ? 17 : 21, headH = 20, footH = 20;
  let y = by + bh + 10;
  doc.setLineWidth(0.9);
  doc.rect(tx, y, tw, headH + rows * rowH + footH);
  doc.setLineWidth(0.7);
  for (let i = 1; i <= rows; i++) doc.line(tx, y + headH + (i - 1) * rowH, x[4], y + headH + (i - 1) * rowH);
  doc.line(tx, y + headH + rows * rowH, x[4], y + headH + rows * rowH);
  [1, 2, 3].forEach((c) => doc.line(x[c], y, x[c], y + headH + rows * rowH + (c >= 2 ? footH : 0)));
  doc.line(tx, y + headH, x[4], y + headH);
  doc.setFont("helvetica", "bold"); doc.setFontSize(9);
  ["Quality", "Color", "Quantity", "Ex Mill Rate"].forEach((t, i) => doc.text(t, (x[i] + x[i + 1]) / 2, y + 13.5, { align: "center" }));
  doc.setFont("helvetica", "normal"); doc.setFontSize(8.5);
  lines.forEach((l, i) => {
    const by2 = y + headH + i * rowH + rowH / 2 + 3;
    doc.text(fit(ctx.lineName(l), cw[0] - 8, 8.5), x[0] + 4, by2);
    doc.text(fit(l.shade || "", cw[1] - 6, 8.5), x[1] + 4, by2);
    doc.setFont("helvetica", "normal"); doc.setFontSize(8.5);
    doc.text(`${qtyText(num(l.qty))} ${l.unit || ""}`.trim(), (x[2] + x[3]) / 2, by2, { align: "center" });
    if (num(l.rate)) doc.text(rateText(l.rate), (x[3] + x[4]) / 2, by2, { align: "center" });
  });
  const fy = y + headH + rows * rowH;
  doc.setFont("helvetica", "bolditalic"); doc.setFontSize(8); doc.text("Subject to Confirmation with Supply", tx + 5, fy + 13);
  const units = [...new Set(lines.map((l) => l.unit || ""))];
  doc.setFont("helvetica", "bold"); doc.setFontSize(8.5);
  doc.text(`${qtyText(orderQty(o))}${units.length === 1 && units[0] ? ` ${units[0]}` : ""}`, (x[2] + x[3]) / 2, fy + 13.5, { align: "center" });

  // requirements
  y = fy + footH + 22;
  const xr = W - M;
  const rem = doc.splitTextToSize(o.remarks || "", xr - lx0 - 60);
  dotted("Packing Requirement -", o.packing || "", M, y, xr);
  dotted("Delivery Requirement -", o.deliveryDate ? `By ${formatDate(o.deliveryDate)}` : "", M, y + 22, xr);
  dotted("Payment Term -", o.paymentTerms || "", M, y + 44, xr);
  dotted("Remarks", rem[0] || "", M, y + 66, xr);
  dotted("", rem.slice(1).join(" "), M, y + 88, xr);
  doc.setFont("helvetica", "bold"); doc.setFontSize(8.5);
  const sy = Math.min(H - 22, y + 130);
  doc.text("Auth Sign (Buyer)", xr, sy - 22, { align: "right" });
  doc.text("Auth Sign (Agent)", M, sy);
  return doc.output("blob");
}

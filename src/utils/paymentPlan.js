// paymentPlan.js — payment planning for customers whose outstanding is beyond N days (default 120).
// The mill asks us for: what has been cleared, what we expect from the customer (amount + date) and remarks.
// Entries live in settings.payPlan[partyKey] = { name, recv:[entry], exp:[entry], remarks, updatedAt }.
// entry = { id, on (date), ref (cheque no / txn), keys:[invoice keys], billAmt (bill-to-bill ₹), acctAmt (on-account ₹) }.
// Several cheques / expectations can be added, each with its own date; bill-wise + on-account amounts are summed.

import * as XLSX from "xlsx";
import { groupParties, fmtDate, partyKey, refKey } from "./outstanding";
import { formatCurrency } from "./helpers";

const rs = (n) => formatCurrency(n);
const toDate = (iso) => (iso ? new Date(`${iso}T12:00:00Z`) : "");
const num = (v) => Number(String(v ?? "").replace(/,/g, "")) || 0;

export const markKey = (b) => `${b.billNo}|${b.date}`;
export const ST_LABEL = { R: "Received", E: "Expected" };

// Older saves (invoice taps / typed amounts) are lifted into entries so everything works off one model.
function entriesOf(p) {
  if (p.recv || p.exp) return { recv: p.recv || [], exp: p.exp || [] };
  const marks = p.marks || {};
  const ks = (st) => Object.keys(marks).filter((k) => marks[k].st === st);
  const sum = (arr) => arr.reduce((s, k) => s + num(marks[k].amt), 0);
  const recv = [];
  const exp = [];
  const rk = ks("R");
  const ek = ks("E");
  if (rk.length) recv.push({ id: "m-r", on: p.clearedOn || "", ref: "", keys: rk, billAmt: sum(rk), acctAmt: 0 });
  else if (num(p.cleared)) recv.push({ id: "l-r", on: p.clearedOn || "", ref: "", keys: [], billAmt: 0, acctAmt: num(p.cleared) });
  if (ek.length) exp.push({ id: "m-e", on: p.expectedOn || "", ref: "", keys: ek, billAmt: sum(ek), acctAmt: 0 });
  else if (num(p.expected)) exp.push({ id: "l-e", on: p.expectedOn || "", ref: "", keys: [], billAmt: 0, acctAmt: num(p.expected) });
  return { recv, exp };
}
const tot = (list, k) => list.reduce((s, e) => s + num(e[k]), 0);
export const entryTotal = (e) => num(e.billAmt) + num(e.acctAmt);

const short = (billNo) => String(billNo || "").replace(/^[A-Za-z]+\/(?:[A-Za-z]+\/)?/, "").replace(/-\d{2}$/, "");
// one line per entry: "24-Nov-2026 Chq 123456 · inv 1413,1414 · bill ₹50,000 + on a/c ₹10,000"
export const entryState = (e) => (e.done ? "adjusted" : e.billRefl > 0 || e.acctAdj ? "part adjusted" : "");
export function entryText(e, bills = []) {
  const byKey = new Map(bills.map((b) => [markKey(b), b.billNo]));
  const inv = (e.keys || []).map((k) => short(byKey.get(k) || k.split("|")[0])).join(",");
  const parts = [e.on ? fmtDate(e.on) : "", e.ref ? `Chq ${e.ref}` : "", inv ? `inv ${inv}` : "", num(e.billAmt) ? `bill ${rs(e.billAmt)}` : "", num(e.acctAmt) ? `on a/c ${rs(e.acctAmt)}` : ""];
  return parts.filter(Boolean).join(" · ");
}

// Every entry remembers what the report looked like when it was recorded:
//   e.base[key]  = invoice outstanding then, e.baseAmt = customer's overdue then, e.rpt = report date then.
// A newer Ranjan upload is compared against that, so payments the mill has already adjusted drop out by themselves.
function makeRow(key, name, old, net, p, asOn, claims0 = []) {
  const amt = old.reduce((s, b) => s + b.outstanding, 0); // overdue exactly as in the report — claims are never carved out of it
  // claims / differences can be subtracted from it on request: p.ded = { [claimId]: true } ticks the ones to deduct
  const ded = p.ded || {};
  const claims = claims0.map((d) => ({ ...d, ded: !!ded[d.id] }));
  const claimLess = claims.filter((d) => d.ded).reduce((t, d) => t + (Number(d.amount) || 0), 0);
  const netOver = Math.max(0, amt - claimLess);
  const { recv, exp } = entriesOf(p);
  const cur = new Map(old.map((b) => [markKey(b), b.outstanding]));

  // received: how much of each cheque is already inside the latest report
  const recvX = recv.map((e) => {
    const keys = e.keys || [];
    let refl = 0;
    if (keys.length) {
      refl = e.base ? keys.reduce((s, k) => s + Math.max(0, num(e.base[k]) - (cur.get(k) || 0)), 0) : keys.every((k) => !cur.has(k)) ? num(e.billAmt) : 0;
      refl = Math.min(refl, num(e.billAmt));
    }
    // your own call wins over the automatic check: adj true = already in the report, false = not yet
    if (e.adj === true) refl = num(e.billAmt);
    if (e.adj === false) refl = 0;
    return { ...e, billRefl: refl, billPend: Math.max(0, num(e.billAmt) - refl), acctAdj: false };
  });
  // on-account has no invoice to watch: adjusted when you say so, or when the overdue fell by more than the invoice-wise payments explain
  let pool = 0;
  const acct = recvX.filter((e) => num(e.acctAmt) > 0 && e.adj === undefined && e.baseAmt != null && e.rpt && asOn && asOn > e.rpt).sort((a, b) => (a.on || "").localeCompare(b.on || ""));
  if (acct.length) pool = Math.max(0, num(acct[0].baseAmt) - amt - recvX.reduce((s, e) => s + e.billRefl, 0));
  recvX.forEach((e) => {
    if (num(e.acctAmt) <= 0) return;
    if (e.adj === true) e.acctAdj = true;
    else if (e.adj === undefined && acct.includes(e) && pool >= num(e.acctAmt) * 0.98) { e.acctAdj = true; pool -= num(e.acctAmt); e.auto = true; }
  });
  recvX.forEach((e) => {
    const acctPend = e.acctAdj ? 0 : num(e.acctAmt);
    e.pend = e.billPend + acctPend;
    e.done = e.pend <= 0.5; // fully inside the report already
  });

  // expected: bill-wise part can never exceed what is still outstanding on those invoices
  const expX = exp.map((e) => {
    const keys = e.keys || [];
    const left = keys.reduce((s, k) => s + (cur.get(k) || 0), 0);
    const bill = keys.length ? Math.min(num(e.billAmt), left) : num(e.billAmt);
    return { ...e, billNow: bill, done: keys.length > 0 && bill <= 0.5 && num(e.acctAmt) <= 0 };
  });

  const rKeys = new Set(recvX.filter((e) => !e.done).flatMap((e) => e.keys || []));
  const eKeys = new Set(expX.filter((e) => !e.done).flatMap((e) => e.keys || []));
  const bills = old.map((b) => ({ ...b, st: rKeys.has(markKey(b)) ? "R" : eKeys.has(markKey(b)) ? "E" : "", claimOn: claims.filter((d) => d.billNo && refKey(d.billNo) === refKey(b.billNo)).reduce((t, d) => t + (Number(d.amount) || 0), 0) }));
  const recvBill = recvX.reduce((s, e) => s + e.billPend, 0);
  const recvAcct = recvX.reduce((s, e) => s + (e.acctAdj ? 0 : num(e.acctAmt)), 0);
  const expBill = expX.reduce((s, e) => s + e.billNow, 0);
  const expAcct = tot(expX, "acctAmt");
  const cleared = recvBill + recvAcct; // received but not yet visible in the report
  const adjustedAmt = recvX.reduce((s, e) => s + entryTotal(e) - e.pend, 0);
  const last = (list) => list.map((e) => e.on).filter(Boolean).sort().pop() || "";
  return {
    key, name, bills, n: old.length, oldest: old[0]?.days || 0, amt, net, recv: recvX, exp: expX,
    claims, claimAmt: claims.reduce((t, d) => t + (Number(d.amount) || 0), 0),
    // amt = overdue as per report; claimLess = ticked claims; net = overdue after subtracting them (what is expected from the customer)
    claimLess, net: netOver,
    recvBill, recvAcct, cleared, adjustedAmt, clearedOn: last(recv),
    expBill, expAcct, expected: expBill + expAcct, expectedOn: last(exp),
    balance: Math.max(0, netOver - cleared), remarks: p.remarks || "", updatedAt: p.updatedAt || "",
  };
}

// bills: [{party, billNo, date, days, outstanding}]; days: threshold; plan: settings.payPlan
// diffs = open Differences & Claims (settings.diffs); they are carved out of the overdue bills, so they are listed
// beside the overdue amount here — the supplier plan needs both. rawBills (before the carve-out) gives each claim's bill age.
export function buildPlanRows({ bills, days, plan = {}, asOn = "", diffs = [], rawBills = [] }) {
  const claimsBy = new Map();
  (diffs || []).filter((d) => d.status !== "closed").forEach((d) => {
    const pk = partyKey(d.party);
    const rk = refKey(d.billNo);
    const b = rk ? rawBills.find((x) => partyKey(x.party) === pk && refKey(x.billNo) === rk) : null;
    const item = { id: d.id, party: d.party, type: d.type, billNo: d.billNo || "", amount: Number(d.amount) || 0, applied: d.linked ? Number(d.applied) || 0 : 0, ref: d.ref || "", note: d.note || "", billDate: b?.date || "", billDays: b ? b.days : null };
    claimsBy.set(pk, [...(claimsBy.get(pk) || []), item]);
  });
  const seen = new Set();
  const rows = [];
  const hasData = (p) => p.remarks || p.cleared || p.expected || p.recv?.length || p.exp?.length || Object.keys(p.marks || {}).length;
  groupParties(bills).forEach((g) => {
    const old = g.bills.filter((b) => b.outstanding > 0 && b.days > days).sort((a, b) => b.days - a.days);
    const p = plan[g.key] || {};
    const claims = claimsBy.get(g.key) || [];
    if (!old.length && !hasData(p) && !claims.length) return;
    seen.add(g.key);
    rows.push(makeRow(g.key, g.name, old, g.total, p, asOn, claims));
  });
  // customers with saved plan details who are no longer beyond the limit (paid / cleared since the last upload)
  Object.entries(plan).forEach(([key, p]) => {
    if (!seen.has(key) && p.name && hasData(p)) { seen.add(key); rows.push(makeRow(key, p.name, [], 0, p, asOn, claimsBy.get(key) || [])); }
  });
  // customers that only have a claim / difference (nothing overdue left)
  claimsBy.forEach((list, key) => { if (!seen.has(key)) rows.push(makeRow(key, list[0].party, [], 0, plan[key] || {}, asOn, list)); });
  // customers fully cleared in the latest report with nothing pending drop off the plan by themselves
  return rows.filter((r) => r.amt > 0 || r.claimAmt > 0 || r.cleared > 0 || r.expected > 0 || r.remarks).sort((a, b) => b.amt - a.amt || a.name.localeCompare(b.name));
}

export const planTotals = (rows) => {
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  return { n: rows.length, bills: sum("n"), amt: sum("amt"), claimAmt: sum("claimAmt"), claimLess: sum("claimLess"), net: sum("net"), claimN: rows.reduce((t, r) => t + r.claims.length, 0), cleared: sum("cleared"), recvBill: sum("recvBill"), recvAcct: sum("recvAcct"), balance: sum("balance"), expected: sum("expected"), expBill: sum("expBill"), expAcct: sum("expAcct") };
};

const details = (r) => {
  const a = r.recv.map((e) => `Rcvd${e.done ? " (adjusted in report)" : ""}: ${entryText(e, r.bills)}`);
  const b = r.exp.filter((e) => !e.done).map((e) => `Exp: ${entryText(e, r.bills)}`);
  const c = r.claims.map((d) => `CLAIM/DIFF: ${d.type}${d.billNo ? ` · bill ${d.billNo}` : ""} · ${rs(d.amount)}${d.ded ? " (subtracted from overdue)" : " (not subtracted)"}${d.ref ? ` · ref ${d.ref}` : ""}`);
  return [...c, ...a, ...b, r.remarks].filter(Boolean).join("\n");
};

// ---------- Excel: "Payment Plan" (filter + total) and "Bill Details" ----------
export function downloadPlanExcel({ rows, days }, filename) {
  // Claims / Differences sit beside the overdue amount: F = open claims, G = overdue + claims
  const head = ["S.No", "Customer", "No. of Bills", "Oldest (Days)", `Overdue > ${days} Days (as per report)`, "Less: Claims / Differences (subtracted)", "Net Overdue", "Received (Bill-wise)", "Received (On A/c)", "Total Received", "Balance (Overdue)", "Expected (Bill-wise)", "Expected (On A/c)", "Total Expected", "Claim / Cheque / Date Details & Remarks"];
  const body = rows.map((r, i) => [i + 1, r.name, r.n, r.oldest || "", r.amt, r.claimLess || "", r.net, r.recvBill || "", r.recvAcct || "", r.cleared, r.balance, r.expBill || "", r.expAcct || "", r.expected, details(r)]);
  const ws = XLSX.utils.aoa_to_sheet([head, ...body]);
  const n = body.length;
  const last = n + 1;
  for (let r = 2; r <= last; r++) {
    ["E", "F", "G", "H", "I", "J", "K", "L", "M", "N"].forEach((c) => { if (ws[`${c}${r}`]?.t === "n") ws[`${c}${r}`].z = "#,##0"; });
    // totals stay live if you edit the amounts in Excel
    ws[`G${r}`] = { t: "n", f: `MAX(0,E${r}-F${r})`, v: rows[r - 2].net, z: "#,##0" };
    ws[`J${r}`] = { t: "n", f: `SUM(H${r}:I${r})`, v: rows[r - 2].cleared, z: "#,##0" };
    ws[`N${r}`] = { t: "n", f: `SUM(L${r}:M${r})`, v: rows[r - 2].expected, z: "#,##0" };
  }
  const t = planTotals(rows);
  const tr = last + 1;
  XLSX.utils.sheet_add_aoa(ws, [["", "Total"]], { origin: `A${tr}` });
  const sum = (col, v) => (n ? { t: "n", f: `SUM(${col}2:${col}${last})`, v, z: "#,##0" } : { t: "n", v: 0, z: "#,##0" });
  ws[`C${tr}`] = { t: "n", f: n ? `SUM(C2:C${last})` : undefined, v: t.bills };
  [["E", t.amt], ["F", t.claimLess], ["G", t.net], ["H", t.recvBill], ["I", t.recvAcct], ["J", t.cleared], ["K", t.balance], ["L", t.expBill], ["M", t.expAcct], ["N", t.expected]].forEach(([c, v]) => { ws[`${c}${tr}`] = sum(c, v); });
  ws["!ref"] = `A1:O${tr}`;
  if (n) ws["!autofilter"] = { ref: `A1:O${last}` };
  ws["!cols"] = [6, 34, 11, 12, 16, 16, 18, 16, 16, 14, 16, 16, 16, 14, 64].map((w) => ({ wch: w }));

  const bhead = ["Customer", "Bill No", "Bill Date", "Days", "Outstanding", "Status"];
  const brows = [];
  rows.forEach((r) => r.bills.forEach((b) => brows.push([r.name, b.billNo, toDate(b.date), b.days, b.outstanding, ST_LABEL[b.st] || "Pending"])));
  const bs = XLSX.utils.aoa_to_sheet([bhead, ...brows], { cellDates: true });
  for (let r = 2; r <= brows.length + 1; r++) {
    if (bs[`C${r}`]?.t === "d") bs[`C${r}`].z = "dd-mmm-yyyy";
    if (bs[`E${r}`]?.t === "n") bs[`E${r}`].z = "#,##0";
  }
  if (brows.length) bs["!autofilter"] = { ref: `A1:F${brows.length + 1}` };
  bs["!cols"] = [34, 16, 12, 8, 14, 12].map((w) => ({ wch: w }));

  // one line per cheque / expectation, with its date
  const chead = ["Customer", "Type", "Date", "Cheque No / Ref", "Invoices", "Bill-wise", "On Account", "Total", "Report status"];
  const crows = [];
  rows.forEach((r) => {
    [["Received", r.recv], ["Expected", r.exp]].forEach(([type, list]) => list.forEach((e) => {
      const byKey = new Map(r.bills.map((b) => [markKey(b), b.billNo]));
      crows.push([r.name, type, toDate(e.on), e.ref || "", (e.keys || []).map((k) => short(byKey.get(k) || k.split("|")[0])).join(", "), num(e.billAmt) || "", num(e.acctAmt) || "", entryTotal(e), type === "Received" ? (e.done ? "Adjusted in report" : e.billRefl > 0 || e.acctAdj ? "Part adjusted" : "Not yet adjusted") : e.done ? "Realised" : "Open"]);
    }));
  });
  const cs = XLSX.utils.aoa_to_sheet([chead, ...crows], { cellDates: true });
  for (let r = 2; r <= crows.length + 1; r++) {
    if (cs[`C${r}`]?.t === "d") cs[`C${r}`].z = "dd-mmm-yyyy";
    ["F", "G", "H"].forEach((c) => { if (cs[`${c}${r}`]?.t === "n") cs[`${c}${r}`].z = "#,##0"; });
  }
  if (crows.length) cs["!autofilter"] = { ref: `A1:I${crows.length + 1}` };
  cs["!cols"] = [34, 10, 12, 18, 24, 14, 14, 14, 18].map((w) => ({ wch: w }));

  // every open claim / difference, one line each
  const dhead = ["Customer", "Type", "Bill No", "Bill Date", "Bill Age (Days)", "Amount", "Ref", "Note", "Subtracted from overdue"];
  const drows = [];
  rows.forEach((r) => r.claims.forEach((d) => drows.push([r.name, d.type, d.billNo || "-", toDate(d.billDate), d.billDays ?? "", d.amount, d.ref, d.note])));
  const ds = XLSX.utils.aoa_to_sheet([dhead, ...drows], { cellDates: true });
  for (let r = 2; r <= drows.length + 1; r++) {
    if (ds[`D${r}`]?.t === "d") ds[`D${r}`].z = "dd-mmm-yyyy";
    if (ds[`F${r}`]?.t === "n") ds[`F${r}`].z = "#,##0";
  }
  if (drows.length) {
    const dt = drows.length + 2;
    XLSX.utils.sheet_add_aoa(ds, [["Total"]], { origin: `A${dt}` });
    ds[`F${dt}`] = { t: "n", f: `SUM(F2:F${dt - 1})`, v: drows.reduce((a, r) => a + r[5], 0), z: "#,##0" };
    ds["!autofilter"] = { ref: `A1:I${dt - 1}` };
  }
  ds["!cols"] = [34, 16, 14, 12, 14, 14, 16, 32, 22].map((w) => ({ wch: w }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Payment Plan");
  XLSX.utils.book_append_sheet(wb, ds, "Claims & Differences");
  XLSX.utils.book_append_sheet(wb, bs, "Bill Details");
  XLSX.utils.book_append_sheet(wb, cs, "Cheques & Expected");
  XLSX.writeFile(wb, filename);
}

// ---------- PDF (landscape, plain table) ----------
export async function buildPlanPdf({ rows, days, asOn, company }) {
  const { jsPDF } = await import("jspdf");
  const { default: autoTable } = await import("jspdf-autotable");
  const doc = new jsPDF({ unit: "pt", format: "a4", orientation: "landscape" });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const M = 28;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.setTextColor(0, 0, 0);
  doc.text(company, M, 44);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text(`Date: ${fmtDate(asOn)}`, W - M, 44, { align: "right" });
  doc.setLineWidth(0.8);
  doc.line(M, 54, W - M, 54);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.text(`Payment Plan — customers with outstanding beyond ${days} days`, M, 76);

  const t = planTotals(rows);
  const d = (v) => (v ? rs(v) : "-");
  const body = rows.map((r, i) => [i + 1, r.name, r.n, r.oldest || "-", rs(r.amt), r.claimLess ? `- ${rs(r.claimLess)}` : "-", rs(r.net), d(r.recvBill), d(r.recvAcct), d(r.cleared), rs(r.balance), d(r.expBill), d(r.expAcct), d(r.expected), details(r)]);
  autoTable(doc, {
    startY: 88, margin: { left: M, right: M, bottom: 40 },
    head: [["S.No", "Customer", "Bills", "Oldest (days)", `Overdue > ${days}d (report)`, "Less Claims / Diff", "Net Overdue", "Received Bill-wise", "Received On A/c", "Total Received", "Balance", "Expected Bill-wise", "Expected On A/c", "Total Expected", "Claim / Cheque / Date Details & Remarks"]],
    body: body.length ? body : [[{ content: "No customers beyond the limit.", colSpan: 15, styles: { halign: "center" } }]],
    foot: body.length ? [[{ content: "Total", colSpan: 4, styles: { halign: "right" } }, rs(t.amt), t.claimLess ? `- ${rs(t.claimLess)}` : "-", rs(t.net), rs(t.recvBill), rs(t.recvAcct), rs(t.cleared), rs(t.balance), rs(t.expBill), rs(t.expAcct), rs(t.expected), ""]] : undefined,
    showFoot: "lastPage",
    theme: "grid",
    styles: { font: "helvetica", fontSize: 7, cellPadding: 3, textColor: [0, 0, 0], lineColor: [150, 150, 150], lineWidth: 0.5, valign: "middle" },
    headStyles: { fillColor: [235, 235, 235], textColor: [0, 0, 0], fontStyle: "bold", halign: "center", fontSize: 6.5 },
    footStyles: { fillColor: [245, 245, 245], textColor: [0, 0, 0], fontStyle: "bold", halign: "right" },
    columnStyles: { 0: { cellWidth: 20, halign: "center" }, 1: { cellWidth: 82 }, 2: { cellWidth: 22, halign: "center" }, 3: { cellWidth: 28, halign: "center" }, 4: { cellWidth: 46, halign: "right" }, 5: { cellWidth: 46, halign: "right" }, 6: { cellWidth: 50, halign: "right" }, 7: { cellWidth: 42, halign: "right" }, 8: { cellWidth: 40, halign: "right" }, 9: { cellWidth: 44, halign: "right" }, 10: { cellWidth: 46, halign: "right" }, 11: { cellWidth: 42, halign: "right" }, 12: { cellWidth: 40, halign: "right" }, 13: { cellWidth: 44, halign: "right" } },
    // rows that carry a claim / difference are tinted so they stand out on the printout
    didParseCell: (h) => { if (h.section === "body" && rows[h.row.index]?.claims.length) { if (h.column.index === 5) { h.cell.styles.fillColor = [253, 230, 180]; h.cell.styles.fontStyle = "bold"; } else h.cell.styles.fillColor = [255, 246, 226]; if (h.column.index === 14) h.cell.styles.textColor = [138, 90, 18]; } },
  });
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(110, 110, 110);
    doc.text(`Page ${i} of ${pages}`, W - M, H - 20, { align: "right" });
  }
  return doc.output("blob");
}

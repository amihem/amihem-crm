// claimReportXlsx.js — simple Excel table of claims / differences (shareable with the mill).
// Sheet 1 "Claims Detail": one row per entry, filter on, total row.  Sheet 2 "Summary": count + amount by claim type.

import * as XLSX from "xlsx";
import { DIFF_TYPES, fmtDate } from "./outstanding";

const norm = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const toDate = (iso) => (iso ? new Date(`${iso}T12:00:00Z`) : "");
const r2 = (n) => Math.round(n * 100) / 100;

export function buildClaimWorkbook({ items, bills = [], includeClosed = true }) {
  const lookup = (party, billNo) => {
    const rk = norm(billNo);
    return rk ? bills.find((b) => norm(b.party) === norm(party) && norm(b.billNo) === rk) || null : null;
  };
  const list = (items || [])
    .filter((d) => includeClosed || d.status !== "closed")
    .sort((a, b) => a.party.localeCompare(b.party) || String(a.billNo).localeCompare(String(b.billNo)));

  // ---------- Claims Detail ----------
  const head = ["S.No", "Party", "Bill No", "Bill Date", "Claim Type", "Claim Ref", "Bill Amount", "Claim Amount", "Status", "Marked On", "Remarks"];
  const rows = list.map((d, i) => {
    const b = lookup(d.party, d.billNo);
    return [i + 1, d.party, d.billNo || "", b ? toDate(b.date) : "", d.type, d.ref || "", b && b.amount > 0 ? b.amount : "", Number(d.amount) || 0, d.status === "closed" ? "Closed" : "Open", toDate(d.date), d.note || ""];
  });
  const ws = XLSX.utils.aoa_to_sheet([head, ...rows], { cellDates: true });
  const n = rows.length;
  const last = n + 1;
  for (let r = 2; r <= last; r++) {
    ["D", "J"].forEach((c) => { if (ws[`${c}${r}`]?.t === "d") ws[`${c}${r}`].z = "dd-mmm-yyyy"; });
    ["G", "H"].forEach((c) => { if (ws[`${c}${r}`]?.t === "n") ws[`${c}${r}`].z = "#,##0"; });
  }
  const openTotal = r2(list.filter((d) => d.status !== "closed").reduce((t, d) => t + (Number(d.amount) || 0), 0));
  const tr = last + 1;
  XLSX.utils.sheet_add_aoa(ws, [["", "Total (Open items)"]], { origin: `A${tr}` });
  ws[`H${tr}`] = n ? { t: "n", f: `SUMIF(I2:I${last},"Open",H2:H${last})`, v: openTotal, z: "#,##0" } : { t: "n", v: 0, z: "#,##0" };
  ws["!ref"] = `A1:K${tr}`;
  if (n) ws["!autofilter"] = { ref: `A1:K${last}` };
  ws["!cols"] = [6, 34, 14, 12, 18, 14, 14, 14, 9, 12, 44].map((w) => ({ wch: w }));

  // ---------- Summary (open items by claim type) ----------
  const open = list.filter((d) => d.status !== "closed");
  const types = [...DIFF_TYPES, ...new Set(open.map((d) => d.type).filter((t) => !DIFF_TYPES.includes(t)))];
  const srows = types.map((t) => {
    const li = open.filter((d) => d.type === t);
    return [t, li.length, r2(li.reduce((s, d) => s + (Number(d.amount) || 0), 0))];
  });
  const ss = XLSX.utils.aoa_to_sheet([["Claim Type", "No. of Items", "Claim Amount"], ...srows]);
  const sl = srows.length + 1;
  srows.forEach((row, i) => {
    const r = i + 2;
    if (n) {
      ss[`B${r}`] = { t: "n", f: `COUNTIFS('Claims Detail'!$E$2:$E$${last},A${r},'Claims Detail'!$I$2:$I$${last},"Open")`, v: row[1] };
      ss[`C${r}`] = { t: "n", f: `SUMIFS('Claims Detail'!$H$2:$H$${last},'Claims Detail'!$E$2:$E$${last},A${r},'Claims Detail'!$I$2:$I$${last},"Open")`, v: row[2], z: "#,##0" };
    } else ss[`C${r}`].z = "#,##0";
  });
  const st = sl + 1;
  XLSX.utils.sheet_add_aoa(ss, [["Total"]], { origin: `A${st}` });
  ss[`B${st}`] = { t: "n", f: `SUM(B2:B${sl})`, v: open.length };
  ss[`C${st}`] = { t: "n", f: `SUM(C2:C${sl})`, v: openTotal, z: "#,##0" };
  XLSX.utils.sheet_add_aoa(ss, [["Open items only."]], { origin: `A${st + 2}` });
  ss["!ref"] = `A1:C${st + 2}`;
  ss["!cols"] = [{ wch: 22 }, { wch: 14 }, { wch: 16 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Claims Detail");
  XLSX.utils.book_append_sheet(wb, ss, "Summary");
  return wb;
}

export function downloadClaimExcel(opts, filename) {
  XLSX.writeFile(buildClaimWorkbook(opts), filename);
}

// ---------- statement for the mill: same layout as the PDF ----------
// layout "table":  company + date, title, claim table with total.
// layout "letter": ref, to, subject, covering lines, claim table, summary by claim type, requests, closing + signatory.
// Columns match the PDF table: S.No | Party | Bill No. | Bill Date | Claim Type | Amount (Rs.) | Remarks
export function buildClaimStatementWorkbook({ layout = "table", company = "", to = "", ref = "", asOn = "", items = [], bills = [], signatory = "", includeClosed = false }) {
  const letter = layout === "letter";
  const lookup = (party, billNo) => {
    const rk = norm(billNo);
    return rk ? bills.find((b) => norm(b.party) === norm(party) && norm(b.billNo) === rk) || null : null;
  };
  const list = (items || []).filter((d) => includeClosed || d.status !== "closed").sort((a, b) => a.party.localeCompare(b.party) || String(a.billNo).localeCompare(String(b.billNo)));
  const open = list.filter((d) => d.status !== "closed");
  const total = r2(open.reduce((t, d) => t + (Number(d.amount) || 0), 0));
  const hasClosed = list.some((d) => d.status === "closed");

  const aoa = [];
  const at = (row) => aoa.length + 1 + (row || 0); // 1-based row number of the next line
  aoa.push([company, "", "", "", "", `Date: ${fmtDate(asOn)}`]);
  aoa.push([]);
  if (letter) {
    aoa.push([`Ref: ${ref}`], [], ["To,"]);
    String(to || "").split("\n").filter(Boolean).forEach((l) => aoa.push([l]));
    aoa.push([], [`Subject: Claims and differences pending settlement — as on ${fmtDate(asOn)}`], [], ["Dear Sir / Madam,"]);
    aoa.push(["We refer to the accounts of the parties serviced through us. Certain parties have raised claims and differences against the goods supplied by your mill."]);
    aoa.push(["These are under discussion and yet to be settled. The details are given below for your review and necessary action."]);
    aoa.push([`In all, ${open.length} item${open.length === 1 ? "" : "s"} amounting to Rs. ${total.toLocaleString("en-IN")} are pending. Until these are settled, the amounts are not being followed up with the parties for payment.`], []);
  } else {
    aoa.push(["Pending Claims / Differences"], []);
  }
  const headRow = at();
  aoa.push(["S.No", "Party", "Bill No.", "Bill Date", "Claim Type", "Amount (Rs.)", "Remarks"]);
  const first = at();
  list.forEach((d, i) => {
    const b = lookup(d.party, d.billNo);
    const rem = [d.ref ? `Ref: ${d.ref}` : "", d.note || "", d.status === "closed" ? "Closed" : ""].filter(Boolean).join("; ");
    aoa.push([i + 1, d.party, d.billNo || "-", b ? toDate(b.date) : "-", d.type, Number(d.amount) || 0, rem || "-"]);
  });
  if (!list.length) aoa.push(["", "No claims / differences."]);
  const lastRow = at(-1);
  const totalRow = at();
  aoa.push(["", "", "", "", hasClosed ? "Total (open items)" : "Total", total]);

  let sumHead = 0;
  if (letter) {
    const types = [...new Set(open.map((d) => d.type))];
    if (types.length) {
      aoa.push([], ["Summary by claim type"]);
      sumHead = at();
      aoa.push(["Claim Type", "", "", "", "", "No. of Items", "Amount (Rs.)"]);
      types.forEach((t) => { const li = open.filter((d) => d.type === t); aoa.push([t, "", "", "", "", li.length, r2(li.reduce((s, d) => s + (Number(d.amount) || 0), 0))]); });
      aoa.push(["Total", "", "", "", "", open.length, total]);
    }
    aoa.push([], ["We request you to kindly:"]);
    ["check the above details against your records and confirm;", "let us know in writing whether each claim is accepted or not, with reasons;", "issue credit / debit notes, or confirm the settled amount, for accepted claims; and", "give us a date for final settlement so that the parties' accounts can be closed."].forEach((t, i) => aoa.push([`${i + 1}.  ${t}`]));
    aoa.push([], [`This statement is as per our records as on ${fmtDate(asOn)} and is subject to reconciliation.`], [], ["Thanking you,"], ["Yours faithfully,"], [`For ${company}`], [], [signatory ? signatory : ""], ["Authorised Signatory"]);
  }

  const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true });
  for (let r = first; r <= lastRow; r++) {
    if (ws[`D${r}`]?.t === "d") ws[`D${r}`].z = "dd-mmm-yyyy";
    if (ws[`F${r}`]?.t === "n") ws[`F${r}`].z = "#,##0";
  }
  // total stays a live formula when every row is open; with closed rows listed it is the open-items value
  ws[`F${totalRow}`] = list.length && !hasClosed ? { t: "n", f: `SUM(F${first}:F${lastRow})`, v: total, z: "#,##0" } : { t: "n", v: total, z: "#,##0" };
  if (sumHead) for (let r = sumHead + 1; r < sumHead + 2 + [...new Set(open.map((d) => d.type))].length; r++) if (ws[`G${r}`]?.t === "n") ws[`G${r}`].z = "#,##0";
  ws["!cols"] = [8, 34, 14, 13, 20, 16, 44].map((w) => ({ wch: w }));
  if (list.length) ws["!autofilter"] = { ref: `A${headRow}:G${lastRow}` };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Claim Statement");
  return wb;
}

export function downloadClaimStatementExcel(opts, filename) {
  XLSX.writeFile(buildClaimStatementWorkbook(opts), filename);
}

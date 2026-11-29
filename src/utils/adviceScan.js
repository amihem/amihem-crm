// adviceScan.js — read an already-prepared Payment Advice (PDF in the standard advice layout, or an
// Excel/CSV copy of it) and turn it back into collection rows, so past weeks can be loaded without retyping.
// Text-based PDFs only (the ones made from this app / Excel). A photo or scanned copy has no text to read.

import * as XLSX from "xlsx";

// column edges of the standard advice (A4 landscape, 841.89 wide) — same as advicePdf.js
const PW = 841.89;
const EDGES = [1.5, 136.4, 200.1, 329.9, 400.3, 461.9, 487.5, 533.8, 580.7, 637.9, 700.3, 794.2, 839.7];
const KEYS = ["party", "deposit", "invoices", "invDate", "billAmt", "pct", "cd", "gr", "freight", "amount", "ref", "mode"];

const num = (v) => {
  const s = String(v ?? "").replace(/[₹,\s%]/g, "");
  if (!s || s === "-") return 0;
  const n = Number(s);
  return isNaN(n) ? 0 : n;
};
const iso = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
function toIso(v) {
  if (v instanceof Date) { const x = new Date(v.getTime() + 12 * 36e5); return iso(x.getFullYear(), x.getMonth() + 1, x.getDate()); }
  if (typeof v === "number" && v > 30000) { const d = XLSX.SSF.parse_date_code(v); return d ? iso(d.y, d.m, d.d) : ""; }
  const m = String(v ?? "").trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (!m) return "";
  const y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
  return iso(y, +m[2], +m[1]); // advices are d-m-y
}
const isDate = (s) => /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(String(s).trim());

// ---------- shared: cells -> row ----------
function toRow(c) {
  const row = {
    party: String(c.party || "").trim(), depositDate: toIso(c.deposit), invoices: String(c.invoices || "").replace(/\s+/g, "").trim(),
    invDate: toIso(c.invDate), billAmt: num(c.billAmt), pct: num(c.pct), cd: num(c.cd), gr: num(c.gr), freight: num(c.freight),
    amount: num(c.amount), ref: String(c.ref || "").trim(), mode: String(c.mode || "").trim().toUpperCase(),
  };
  // sanity: Amount should be Bill − CD − GR − Freight; flag rows where it is not so they can be checked
  const calc = row.billAmt - row.cd - row.gr - row.freight;
  row.warn = row.billAmt > 0 && Math.abs(calc - row.amount) > 2;
  return row;
}
const valid = (r) => r.party && r.depositDate && r.amount > 0 && !/^total$/i.test(r.party);

// ---------- PDF ----------
async function readPdf(buf) {
  const pdfjs = await import("pdfjs-dist");
  const { default: workerUrl } = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const rows = [];
  let advNo = "";
  let date = "";
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const scale = PW / page.getViewport({ scale: 1 }).width;
    const content = await page.getTextContent();
    const items = content.items.filter((it) => it.str && it.str.trim()).map((it) => ({ s: it.str.trim(), x: it.transform[4] * scale, y: it.transform[5] }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    items.forEach((it) => {
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - it.y) <= 3) last.items.push(it); else lines.push({ y: it.y, items: [it] });
    });
    lines.forEach((ln) => {
      ln.items.sort((a, b) => a.x - b.x);
      const text = ln.items.map((i) => i.s).join(" ");
      if (!advNo) { const m = text.match(/ADV\.?\s*NO\.?\s*[:-]?\s*(\d+)/i); if (m) advNo = m[1]; }
      if (!date) { const m = text.match(/DATE\s*[:-]?\s*(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})/i); if (m) date = toIso(m[1]); }
      // a data row has a deposit date in the 2nd column
      const dep = ln.items.find((i) => i.x >= EDGES[1] - 6 && i.x < EDGES[2] + 6 && isDate(i.s));
      if (!dep) return;
      const cells = {};
      ln.items.forEach((it) => {
        // right-aligned numbers end at their column edge, so place by the text's own position (start x + a little)
        let k = EDGES.findIndex((e, i) => i < 12 && it.x >= e - 8 && it.x < EDGES[i + 1] - 8);
        if (k < 0) k = it.x < EDGES[0] ? 0 : 11;
        const key = KEYS[k];
        cells[key] = cells[key] ? `${cells[key]} ${it.s}` : it.s;
      });
      const r = toRow(cells);
      if (valid(r)) rows.push(r);
    });
  }
  return { advNo, date, rows };
}

// ---------- Excel / CSV ----------
function readSheet(buf) {
  const wb = XLSX.read(buf, { type: "array", cellDates: true });
  const rows = [];
  let advNo = "";
  let date = "";
  wb.SheetNames.forEach((name) => {
    const aoa = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: "" });
    let map = null;
    aoa.forEach((line) => {
      const txt = line.map((c) => String(c)).join(" ");
      if (!advNo) { const m = txt.match(/ADV\.?\s*NO\.?\s*[:-]?\s*(\d+)/i); if (m) advNo = m[1]; }
      const lower = line.map((c) => String(c).toLowerCase());
      if (!map && lower.some((c) => c.includes("party")) && lower.some((c) => c.includes("amount"))) {
        map = {};
        const find = (re, key, skip = []) => { const i = lower.findIndex((c, ix) => re.test(c) && !skip.includes(ix)); if (i >= 0) map[key] = i; };
        find(/party/, "party"); find(/deposit/, "deposit"); find(/invoice\s*no|^invoice/, "invoices"); find(/inv\.?\s*date/, "invDate");
        find(/bill\s*amt|bill\s*amount/, "billAmt"); find(/^%$|percent/, "pct"); find(/cd/, "cd"); find(/^gr$/, "gr"); find(/freight/, "freight");
        find(/^amount/, "amount"); find(/chq|tran|ref|utr/, "ref"); find(/^mode/, "mode");
        return;
      }
      if (!map) return;
      const cells = {};
      Object.entries(map).forEach(([k, i]) => { cells[k] = line[i]; });
      if (!date && toIso(cells.deposit)) date = "";
      const r = toRow(cells);
      if (valid(r)) rows.push(r);
    });
  });
  return { advNo, date, rows };
}

export async function scanAdviceFile(file) {
  const buf = await file.arrayBuffer();
  const isPdf = /\.pdf$/i.test(file.name) || file.type === "application/pdf";
  const isSheet = /\.(xlsx|xls|csv)$/i.test(file.name);
  if (!isPdf && !isSheet) throw new Error("image");
  const out = isPdf ? await readPdf(buf) : readSheet(buf);
  const fallbackNo = (file.name.match(/(\d{1,4})/) || [])[1] || "";
  const latest = out.rows.reduce((m, r) => (r.depositDate > m ? r.depositDate : m), "");
  return { fileName: file.name, advNo: out.advNo || fallbackNo, date: out.date || latest, rows: out.rows };
}

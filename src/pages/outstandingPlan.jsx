// outstandingPlan.jsx — "Payment Plan" tab: customers beyond N days (default 120) with editable
// Payment Cleared / Payment Expected (amount + date) / Remarks, ready to send to the mill (Excel or PDF).

import { useMemo, useState } from "react";
import { Download, FileText } from "lucide-react";
import { formatCurrency, downloadBlob } from "../utils/helpers";
import { fmtDate, shortInv, todayIso } from "../utils/outstanding";
import { buildPlanRows, planTotals, downloadPlanExcel, buildPlanPdf, markKey } from "../utils/paymentPlan";

const inr = (n) => `₹${formatCurrency(n)}`;
const inp = "border border-line rounded-lg px-2 py-1.5 text-sm bg-white w-full outline-none focus:border-ink2";

function Field({ label, children }) {
  return (
    <label className="flex flex-col gap-0.5 min-w-0">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">{label}</span>
      {children}
    </label>
  );
}

const NEXT = { "": "E", E: "R", R: "" }; // tap an invoice: Pending → Expected → Received → Pending
const CHIP = { "": "border-line bg-white hover:bg-paper", E: "border-thread bg-thread/10 text-thread", R: "border-loom bg-loom/10 text-loom" };
const MARK = { "": "", E: "⏳ ", R: "✓ " };

function PlanRow({ r, days, onChange }) {
  const [clearedOn, setClearedOn] = useState(r.clearedOn);
  const [expectedOn, setExpectedOn] = useState(r.expectedOn);
  const [remarks, setRemarks] = useState(r.remarks);
  const save = (patch) => onChange(r.key, r.name, patch);
  // amounts come from the invoices themselves; legacy typed amounts are cleared once invoice marks are used
  const setMarks = (marks, extra = {}) => save({ marks, cleared: 0, expected: 0, ...extra });
  const setOne = (b, st) => {
    const marks = { ...r.marks };
    if (st) marks[markKey(b)] = { st, amt: b.outstanding, no: b.billNo }; else delete marks[markKey(b)];
    const extra = {};
    if (st === "R" && !clearedOn) { const t = todayIso(); setClearedOn(t); extra.clearedOn = t; }
    setMarks(marks, extra);
  };
  const setAll = (st) => {
    const marks = { ...r.marks };
    r.bills.forEach((b) => { if (st) marks[markKey(b)] = { st, amt: b.outstanding, no: b.billNo }; else delete marks[markKey(b)]; });
    const extra = {};
    if (st === "R" && !clearedOn) { const t = todayIso(); setClearedOn(t); extra.clearedOn = t; }
    setMarks(marks, extra);
  };
  const legacy = !r.useMarks && (r.cleared || r.expected);
  return (
    <div className="bg-white border border-line rounded-xl p-3 flex flex-col gap-2.5">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <div className="font-semibold text-sm truncate">{r.name}</div>
          <div className="text-[11px] text-muted">{r.n ? `${r.n} overdue bill${r.n > 1 ? "s" : ""} · oldest ${r.oldest} days` : `no longer beyond ${days} days`}</div>
        </div>
        <div className="flex gap-4 text-right">
          <div><div className="text-[10px] font-semibold uppercase tracking-wide text-muted">Overdue</div><div className="text-sm font-bold text-rust">{inr(r.amt)}</div></div>
          <div><div className="text-[10px] font-semibold uppercase tracking-wide text-muted">Received</div><div className="text-sm font-bold text-loom">{inr(r.cleared)}</div></div>
          <div><div className="text-[10px] font-semibold uppercase tracking-wide text-muted">Expected</div><div className="text-sm font-bold text-thread">{inr(r.expected)}</div></div>
        </div>
      </div>
      {r.bills.length > 0 && (
        <div className="flex flex-wrap gap-1.5 items-center">
          {r.bills.map((b) => (
            <button key={markKey(b)} onClick={() => setOne(b, NEXT[b.st])} title="Tap: Expected → Received → Pending"
              className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold ${CHIP[b.st]}`}>
              {MARK[b.st]}{shortInv(b.billNo)} <span className="opacity-70 font-medium">· {inr(b.outstanding)} · {b.days}d</span>
            </button>
          ))}
          <span className="flex gap-1 ml-auto">
            <button onClick={() => setAll("R")} className="px-2 py-1 rounded-md border border-line text-[11px] font-semibold hover:bg-paper">All received</button>
            <button onClick={() => setAll("E")} className="px-2 py-1 rounded-md border border-line text-[11px] font-semibold hover:bg-paper">All expected</button>
            <button onClick={() => setAll("")} className="px-2 py-1 rounded-md border border-line text-[11px] font-semibold hover:bg-paper">Reset</button>
          </span>
        </div>
      )}
      {legacy && <div className="text-[11px] text-muted">Earlier entry — cleared {inr(r.cleared)}, expected {inr(r.expected)}. Tap invoices above to switch to invoice-wise.</div>}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-[130px_130px_1fr]">
        <Field label="Received on"><input type="date" value={clearedOn} onChange={(e) => setClearedOn(e.target.value)} onBlur={() => save({ clearedOn })} className={inp} /></Field>
        <Field label="Expected on"><input type="date" value={expectedOn} onChange={(e) => setExpectedOn(e.target.value)} onBlur={() => save({ expectedOn })} className={inp} /></Field>
        <div className="col-span-2 sm:col-span-1"><Field label="Remarks"><input value={remarks} onChange={(e) => setRemarks(e.target.value)} onBlur={() => save({ remarks: remarks.trim() })} className={inp} placeholder="e.g. cheque promised Friday" /></Field></div>
      </div>
    </div>
  );
}

export default function PaymentPlanTab({ bills, asOn, company, days, onDays, plan, onChange, showToast }) {
  const [limit, setLimit] = useState(String(days));
  const [q, setQ] = useState("");
  const [st, setSt] = useState("all"); // all | pending | E | R
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => buildPlanRows({ bills, days, plan }), [bills, days, plan]);
  const hasSt = (r, k) => (k === "pending" ? r.bills.some((b) => !b.st) : r.bills.some((b) => b.st === k));
  const shown = rows.filter((r) => (!q || r.name.toLowerCase().includes(q.toLowerCase())) && (st === "all" || hasSt(r, st)));
  const t = planTotals(rows);
  const commitDays = () => { const v = Math.max(1, Math.round(Number(limit) || 120)); setLimit(String(v)); if (v !== days) onDays(v); };
  const pdf = async () => {
    setBusy(true);
    try { downloadBlob(`Payment_Plan_${days}d_${asOn}.pdf`, await buildPlanPdf({ rows, days, asOn, company })); }
    catch { showToast("Couldn't build the PDF — please try again.", "error"); }
    finally { setBusy(false); }
  };
  const Stat = ({ label, value, tone = "" }) => (
    <div className="bg-white border border-line rounded-xl px-3 py-2 min-w-0">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-muted">{label}</div>
      <div className={`text-base font-bold whitespace-nowrap ${tone}`}>{value}</div>
    </div>
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <Stat label={`Customers > ${days}d`} value={t.n} />
        <Stat label="Outstanding" value={inr(t.amt)} tone="text-rust" />
        <Stat label="Payment received" value={inr(t.cleared)} tone="text-loom" />
        <Stat label="Expected from customers" value={inr(t.expected)} tone="text-thread" />
      </div>
      <div className="flex gap-2 flex-wrap items-center">
        <label className="flex items-center gap-1.5 text-sm">Beyond
          <input value={limit} inputMode="numeric" onChange={(e) => setLimit(e.target.value.replace(/\D/g, ""))} onBlur={commitDays} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} className="border border-line rounded-lg px-2 py-1.5 text-sm bg-white w-16 text-center outline-none focus:border-ink2" /> days
        </label>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search customer…" className="border border-line rounded-lg px-3 py-2 text-sm bg-white outline-none focus:border-ink2 min-w-[160px] flex-1" />
        <button onClick={() => downloadPlanExcel({ rows, days }, `Payment_Plan_${days}d_${asOn}.xlsx`)} disabled={!rows.length} className="px-3 py-2 rounded-lg text-sm font-semibold border border-line hover:bg-paper disabled:opacity-40 flex items-center gap-1.5"><Download size={14} /> Excel</button>
        <button onClick={pdf} disabled={!rows.length || busy} className="bg-ink text-white px-3 py-2 rounded-lg text-sm font-semibold disabled:opacity-40 flex items-center gap-1.5"><FileText size={14} /> {busy ? "Preparing…" : "PDF for Mill"}</button>
      </div>
      <div className="flex gap-1.5 flex-wrap">
        {[["all", "All"], ["pending", "Pending"], ["E", "Expected"], ["R", "Received"]].map(([k, l]) => (
          <button key={k} onClick={() => setSt(k)} className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${st === k ? "bg-ink text-white border-ink" : "border-line hover:bg-paper"}`}>{l}</button>
        ))}
      </div>
      <p className="text-xs text-muted">Tap an overdue invoice to mark it: first tap = payment expected, second tap = payment received, third = back to pending. Amounts are picked up from the invoice automatically — set the dates and remarks per customer. Saved automatically. Bills under claim / difference are not included. Excel has the party-wise plan and an invoice-wise sheet with status; both exports are as on {fmtDate(asOn)}.</p>
      {!shown.length && <div className="bg-white border border-line rounded-xl p-8 text-center text-sm text-muted">{rows.length ? "No customer matches the search." : `No customer has outstanding beyond ${days} days.`}</div>}
      {shown.map((r) => <PlanRow key={r.key + r.updatedAt} r={r} days={days} onChange={onChange} />)}
    </div>
  );
}

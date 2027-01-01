// outstandingPlan.jsx — "Payment Plan" tab: customers beyond N days (default 120) with editable
// Payment Cleared / Payment Expected (amount + date) / Remarks, ready to send to the mill (Excel or PDF).

import { useMemo, useState } from "react";
import { Download, FileText, Plus } from "lucide-react";
import Modal from "../components/Modal.jsx";
import { formatCurrency, downloadBlob } from "../utils/helpers";
import { fmtDate, shortInv, todayIso } from "../utils/outstanding";
import { buildPlanRows, planTotals, downloadPlanExcel, buildPlanPdf, markKey, entryText, entryTotal, entryState } from "../utils/paymentPlan";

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

const CHIP = { "": "border-line bg-white", E: "border-thread bg-thread/10 text-thread", R: "border-loom bg-loom/10 text-loom" };
const MARK = { "": "", E: "⏳ ", R: "✓ " };
const lab = "text-[11px] font-semibold text-muted uppercase tracking-wide";
const n0 = (v) => Number(String(v ?? "").replace(/,/g, "")) || 0;
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// one cheque (received) or one expectation: date, cheque no, tapped invoices (bill-to-bill) and/or an on-account amount
function EntryModal({ type, entry, bills, takenKeys, onSave, onDelete, onClose }) {
  const recv = type === "recv";
  const [on, setOn] = useState(entry?.on || (recv ? todayIso() : ""));
  const [ref, setRef] = useState(entry?.ref || "");
  const [keys, setKeys] = useState(() => new Set(entry?.keys || []));
  const [billAmt, setBillAmt] = useState(entry ? String(entry.billAmt || "") : "");
  const [billTouched, setBillTouched] = useState(!!entry && !!entry.billAmt);
  const [acct, setAcct] = useState(entry ? String(entry.acctAmt || "") : "");
  const picked = bills.filter((b) => keys.has(markKey(b)));
  const autoBill = picked.reduce((s, b) => s + b.outstanding, 0);
  const bill = billTouched ? n0(billAmt) : autoBill;
  const total = bill + n0(acct);
  const toggle = (b) => setKeys((k) => { const x = new Set(k); const id = markKey(b); x.has(id) ? x.delete(id) : x.add(id); return x; });
  // keys of invoices that dropped out of the report are kept as they were
  const kept = [...(entry?.keys || [])].filter((k) => !bills.some((b) => markKey(b) === k));
  const save = () => onSave({ id: entry?.id || uid(), on, ref: ref.trim(), keys: [...[...keys].filter((k) => bills.some((b) => markKey(b) === k)), ...kept], billAmt: bill, acctAmt: n0(acct) });
  return (
    <Modal open onClose={onClose} title={`${entry ? "Edit" : "Add"} ${recv ? "cheque received" : "payment expected"}`} wide>
      <div className="flex flex-col gap-3">
        <div className={`grid gap-3 ${recv ? "grid-cols-2" : "grid-cols-1"}`}>
          <div><label className={lab}>{recv ? "Cheque presented / deposit date" : "Expected on"}</label><input type="date" className={`${inp} mt-1`} value={on} onChange={(e) => setOn(e.target.value)} /></div>
          {recv && <div><label className={lab}>Cheque no. / Tran ID</label><input className={`${inp} mt-1`} value={ref} onChange={(e) => setRef(e.target.value)} placeholder="optional" /></div>}
        </div>
        {bills.length > 0 && (
          <div>
            <label className={lab}>Bill-to-bill — tap the invoices</label>
            <div className="flex flex-wrap gap-1.5 mt-1.5">
              {bills.map((b) => {
                const id = markKey(b);
                const used = takenKeys.has(id) && !keys.has(id);
                return (
                  <button key={id} onClick={() => toggle(b)} disabled={used} title={used ? "Already in another entry" : ""}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold ${keys.has(id) ? "bg-ink text-white border-ink" : "border-line hover:bg-paper"} ${used ? "opacity-40" : ""}`}>
                    {shortInv(b.billNo)} <span className="opacity-70 font-medium">· {inr(b.outstanding)} · {b.days}d</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={lab}>Bill-wise amount ₹</label>
            <input inputMode="decimal" className={`${inp} mt-1`} value={billTouched ? billAmt : autoBill || ""} onChange={(e) => { setBillTouched(true); setBillAmt(e.target.value.replace(/[^\d.,]/g, "")); }} placeholder="0" />
            <div className="text-[10px] text-muted mt-0.5">Auto = tapped invoices; change it if the cheque is net of CD / part payment.</div>
          </div>
          <div>
            <label className={lab}>On account ₹</label>
            <input inputMode="decimal" className={`${inp} mt-1`} value={acct} onChange={(e) => setAcct(e.target.value.replace(/[^\d.,]/g, ""))} placeholder="0" />
            <div className="text-[10px] text-muted mt-0.5">Amount not tied to any invoice.</div>
          </div>
        </div>
        <div className="flex items-center justify-between border-t border-line pt-3">
          <div className="text-sm">Total <b className="text-base">{inr(total)}</b></div>
          <div className="flex gap-2">
            {entry && <button onClick={onDelete} className="px-3 py-2 rounded-lg text-sm font-semibold border border-line text-rust hover:bg-paper">Delete</button>}
            <button onClick={onClose} className="px-3 py-2 rounded-lg text-sm font-semibold border border-line hover:bg-paper">Cancel</button>
            <button disabled={total <= 0} onClick={save} className="bg-ink text-white px-4 py-2 rounded-lg text-sm font-semibold disabled:opacity-40">Save</button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

function EntryList({ title, tone, list, bills, onAdd, onEdit, onToggle }) {
  const sumBill = list.reduce((s, e) => s + n0(e.billAmt), 0);
  const sumAcct = list.reduce((s, e) => s + n0(e.acctAmt), 0);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className={`text-[11px] font-semibold uppercase tracking-wide ${tone}`}>{title}</span>
        <button onClick={onAdd} className="px-2.5 py-1 rounded-md border border-line text-[11px] font-semibold hover:bg-paper flex items-center gap-1"><Plus size={12} /> Add</button>
      </div>
      {list.map((e) => {
        const st = onToggle ? entryState(e) : e.done ? "realised" : "";
        return (
          <div key={e.id} className={`border border-line rounded-lg flex items-stretch ${e.done ? "opacity-60" : ""}`}>
            <button onClick={() => onEdit(e)} className="text-left px-2.5 py-1.5 hover:bg-paper/60 flex items-start justify-between gap-2 flex-1 min-w-0">
              <span className="text-xs min-w-0">{entryText(e, bills) || "—"}{st && <span className="ml-1.5 text-[10px] font-semibold text-loom">✓ {st}{e.auto ? " (auto)" : ""}</span>}</span>
              <b className="text-xs whitespace-nowrap">{inr(entryTotal(e))}</b>
            </button>
            {onToggle && (
              <button onClick={() => onToggle(e)} title="Mark it once Ranjan has adjusted this payment in the report" className="px-2 text-[10px] font-semibold border-l border-line hover:bg-paper shrink-0">{e.done ? "Un-adjust" : "Mark adjusted"}</button>
            )}
          </div>
        );
      })}
      {list.length > 0 && (
        <div className="text-[11px] text-muted flex justify-between"><span>Bill-wise {inr(sumBill)} + On a/c {inr(sumAcct)}</span><b className="text-ink">{inr(sumBill + sumAcct)}</b></div>
      )}
    </div>
  );
}

function PlanRow({ r, days, asOn, onChange, onEditClaim, onAddClaim, onToggleClaim }) {
  const [remarks, setRemarks] = useState(r.remarks);
  const [modal, setModal] = useState(null); // { type: "recv"|"exp", entry? }
  const save = (patch) => onChange(r.key, r.name, patch);
  const ded = Object.fromEntries(r.claims.filter((d) => d.ded).map((d) => [d.id, true])); // claims ticked to subtract
  const setDed = (next) => save({ ded: next });
  // writing entries retires the older single-amount fields
  const clean = (list) => list.map(({ id, on, ref, keys, billAmt, acctAmt, base, rpt, baseAmt, adj }) => ({ id, on, ref, keys, billAmt, acctAmt, base, rpt, baseAmt, ...(adj !== undefined ? { adj } : {}) }));
  const saveLists = (recv, exp) => save({ recv: clean(recv), exp: clean(exp), marks: null, cleared: 0, expected: 0, clearedOn: "", expectedOn: "" });
  const put = (type, e0) => {
    const list = type === "recv" ? r.recv : r.exp;
    // remember the report this entry was made against, so the next upload can tell what has been adjusted
    const old = list.find((x) => x.id === e0.id) || {};
    const base = { ...(old.base || {}) };
    r.bills.forEach((b) => { if ((e0.keys || []).includes(markKey(b)) && base[markKey(b)] === undefined) base[markKey(b)] = b.outstanding; });
    const e = { ...e0, base, rpt: old.rpt || asOn, baseAmt: old.baseAmt ?? r.amt, ...(old.adj !== undefined ? { adj: old.adj } : {}) };
    const next = list.some((x) => x.id === e.id) ? list.map((x) => (x.id === e.id ? e : x)) : [...list, e];
    next.sort((a, b) => (a.on || "9").localeCompare(b.on || "9"));
    type === "recv" ? saveLists(next, r.exp) : saveLists(r.recv, next);
    setModal(null);
  };
  const toggleAdj = (e) => { const adj = !e.done; saveLists(r.recv.map((x) => (x.id === e.id ? { ...x, adj } : x)), r.exp); };
  const del = (type, id) => { type === "recv" ? saveLists(r.recv.filter((x) => x.id !== id), r.exp) : saveLists(r.recv, r.exp.filter((x) => x.id !== id)); setModal(null); };
  const taken = (type) => new Set((type === "recv" ? r.recv : r.exp).flatMap((e) => e.keys || []));
  const Fig = ({ label, v, cls, minus }) => (<div><div className="text-[10px] font-semibold uppercase tracking-wide text-muted">{label}</div><div className={`text-sm font-bold ${cls}`}>{minus ? "− " : ""}{inr(v)}</div></div>);
  return (
    <div className={`bg-white border rounded-xl p-3 flex flex-col gap-3 ${r.claims.length ? "border-[#E3B25D] border-l-4 bg-[#FFFBF3]" : "border-line"}`}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <div className="font-semibold text-sm truncate">{r.name}</div>
          <div className="text-[11px] text-muted">{r.n ? `${r.n} overdue bill${r.n > 1 ? "s" : ""} · oldest ${r.oldest} days` : `no longer beyond ${days} days`}</div>
        </div>
        <div className="flex gap-4 text-right">
          <Fig label="Overdue (report)" v={r.amt} cls="text-rust" />
          {r.claims.length > 0 && <Fig label="Claims / Diff" v={r.claimAmt} cls="text-[#8A5A12] bg-[#FDE6B4] rounded px-1.5" />}
          {r.claimLess > 0 && <Fig label="Net after claims" v={r.net} cls="" />}
          <Fig label="Received (not in report yet)" v={r.cleared} cls="text-loom" />
          <Fig label="Balance" v={r.balance} cls="" />
          <Fig label="Expected" v={r.expected} cls="text-thread" />
        </div>
      </div>
      {r.claims.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#8A5A12]">Claims / Differences — tick to subtract from overdue</span>
            <span className="flex gap-1.5 shrink-0">
              <button onClick={() => setDed(Object.fromEntries(r.claims.map((d) => [d.id, true])))} className="px-2 py-1 rounded-md border border-[#E3B25D] text-[11px] font-semibold text-[#6B430A] hover:bg-[#FDE6B4]">Subtract all</button>
              {r.claimLess > 0 && <button onClick={() => setDed({})} className="px-2 py-1 rounded-md border border-line text-[11px] font-semibold hover:bg-paper">Clear</button>}
              <button onClick={() => onAddClaim(r.name)} className="px-2.5 py-1 rounded-md border border-[#E3B25D] text-[11px] font-semibold text-[#6B430A] hover:bg-[#FDE6B4] flex items-center gap-1"><Plus size={12} /> Add</button>
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {r.claims.map((d) => (
              <span key={d.id} className={`inline-flex items-stretch rounded-lg border text-xs font-semibold overflow-hidden ${d.ded ? "border-[#8A5A12] bg-[#F9D88F] text-[#4A2D05]" : "border-[#E3B25D] bg-[#FDE6B4] text-[#6B430A]"}`}>
                <button onClick={() => setDed({ ...ded, [d.id]: !d.ded })} title="Subtract this claim from the overdue" className="px-2 border-r border-[#E3B25D] hover:bg-[#F9D88F] flex items-center gap-1">
                  <span className={`w-3.5 h-3.5 rounded border flex items-center justify-center text-[10px] ${d.ded ? "bg-[#4A2D05] border-[#4A2D05] text-white" : "border-[#8A5A12] bg-white"}`}>{d.ded ? "✓" : ""}</span>
                  <span className="text-[10px]">Subtract</span>
                </button>
                <button onClick={() => onEditClaim(d.id)} title="Edit this claim / difference" className="px-2.5 py-1.5 hover:bg-[#F9D88F] text-left">
                  ⚠ {d.type}{d.billNo ? ` · ${shortInv(d.billNo)}` : ""} · {inr(d.amount)}{d.billDays != null ? ` · ${d.billDays}d` : ""}{d.ref ? ` · ${d.ref}` : ""}{d.note ? ` · ${d.note}` : ""} <span className="opacity-60">✎</span>
                </button>
                <button onClick={() => { if (window.confirm(`Mark this ${d.type} (${inr(d.amount)}) as settled? It will leave the plan.`)) onToggleClaim(d.id); }} title="Mark as settled" className="px-2 border-l border-[#E3B25D] hover:bg-[#F9D88F]">✓</button>
              </span>
            ))}
          </div>
          {r.claimLess > 0 && (
            <div className="text-xs font-semibold text-[#4A2D05] bg-[#FDE6B4] rounded-lg px-2.5 py-1.5">
              {inr(r.amt)} − {inr(r.claimLess)} = <b>{inr(r.net)}</b>
            </div>
          )}
        </div>
      ) : (
        <button onClick={() => onAddClaim(r.name)} className="self-start text-[11px] font-semibold text-[#8A5A12] hover:underline flex items-center gap-1"><Plus size={12} /> Claim / Difference</button>
      )}
      {r.adjustedAmt > 0 && <div className="text-[11px] text-loom">✓ {inr(r.adjustedAmt)} of your received cheques is already adjusted in the latest report and is not deducted again.</div>}
      {r.bills.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {r.bills.map((b) => (
            <span key={markKey(b)} className={`px-2.5 py-1 rounded-lg border text-xs font-semibold ${CHIP[b.st]}`}>
              {MARK[b.st]}{shortInv(b.billNo)} <span className="opacity-70 font-medium">· {inr(b.outstanding)} · {b.days}d</span>
              {b.claimOn > 0 && <span className="ml-1 text-[#8A5A12]">· claim {inr(b.claimOn)}</span>}
            </span>
          ))}
        </div>
      )}
      {r.claims.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#8A5A12]">Claims / Differences — deducted from overdue above, to be settled with the mill</span>
            <button onClick={() => onAddClaim(r.name)} className="px-2.5 py-1 rounded-md border border-[#E3B25D] text-[11px] font-semibold text-[#6B430A] hover:bg-[#FDE6B4] flex items-center gap-1 shrink-0"><Plus size={12} /> Add</button>
          </div>
          {r.claimAmt - r.claimLess > 0.5 && <div className="text-[11px] text-muted">{inr(r.claimAmt - r.claimLess)} of these claims is not on an overdue bill in the report, so it is not deducted above.</div>}
          <div className="flex flex-wrap gap-1.5">
            {r.claims.map((d) => (
              <span key={d.id} className="inline-flex items-stretch rounded-lg border border-[#E3B25D] bg-[#FDE6B4] text-[#6B430A] text-xs font-semibold overflow-hidden">
                <button onClick={() => onEditClaim(d.id)} title="Edit this claim / difference" className="px-2.5 py-1.5 hover:bg-[#F9D88F] text-left">
                  ⚠ {d.type}{d.billNo ? ` · ${shortInv(d.billNo)}` : ""} · {inr(d.amount)}{d.billDays != null ? ` · ${d.billDays}d` : ""}{d.ref ? ` · ${d.ref}` : ""} <span className="opacity-60">✎</span>
                </button>
                <button onClick={() => { if (window.confirm(`Mark this ${d.type} (${inr(d.amount)}) as settled? It will leave the plan.`)) onToggleClaim(d.id); }} title="Mark as settled" className="px-2 border-l border-[#E3B25D] hover:bg-[#F9D88F]">✓</button>
              </span>
            ))}
          </div>
        </div>
      ) : (
        <button onClick={() => onAddClaim(r.name)} className="self-start text-[11px] font-semibold text-[#8A5A12] hover:underline flex items-center gap-1"><Plus size={12} /> Claim / Difference</button>
      )}
      {r.adjustedAmt > 0 && <div className="text-[11px] text-loom">✓ {inr(r.adjustedAmt)} of your received cheques is already adjusted in the latest report and is not deducted again.</div>}
      {(r.grossBills.length > 0 || r.bills.length > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {(r.grossBills.length ? r.grossBills : r.bills).map((b) => {
            const st = r.bills.find((x) => markKey(x) === markKey(b))?.st || "";
            return (
              <span key={markKey(b)} className={`px-2.5 py-1 rounded-lg border text-xs font-semibold ${CHIP[st]}`}>
                {MARK[st]}{shortInv(b.billNo)} <span className="opacity-70 font-medium">· {inr(b.outstanding)} · {b.days}d</span>
                {b.claimOn > 0 && <span className="ml-1 text-[#8A5A12]">· claim {inr(b.claimOn)}</span>}
              </span>
            );
          })}
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <EntryList title="Cheques received" tone="text-loom" list={r.recv} bills={r.bills} onToggle={toggleAdj} onAdd={() => setModal({ type: "recv" })} onEdit={(entry) => setModal({ type: "recv", entry })} />
        <EntryList title="Payment expected" tone="text-thread" list={r.exp} bills={r.bills} onAdd={() => setModal({ type: "exp" })} onEdit={(entry) => setModal({ type: "exp", entry })} />
      </div>
      <label className="flex flex-col gap-0.5">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">Remarks</span>
        <input value={remarks} onChange={(e) => setRemarks(e.target.value)} onBlur={() => save({ remarks: remarks.trim() })} className={inp} placeholder="e.g. cheque promised Friday" />
      </label>
      {modal && <EntryModal type={modal.type} entry={modal.entry} bills={r.bills} takenKeys={taken(modal.type)} onSave={(e) => put(modal.type, e)} onDelete={() => del(modal.type, modal.entry.id)} onClose={() => setModal(null)} />}
    </div>
  );
}

export default function PaymentPlanTab({ bills, rawBills = [], diffs = [], onEditClaim, onAddClaim, onToggleClaim, asOn, company, days, onDays, plan, onChange, onChangeMany, showToast }) {
  const [limit, setLimit] = useState(String(days));
  const [q, setQ] = useState("");
  const [st, setSt] = useState("all"); // all | pending | E | R
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => buildPlanRows({ bills, days, plan, asOn, diffs, rawBills }), [bills, days, plan, asOn, diffs, rawBills]);
  const hasSt = (r, k) => (k === "claims" ? r.claims.length > 0 : k === "pending" ? r.bills.some((b) => !b.st) : r.bills.some((b) => b.st === k));
  const shown = rows.filter((r) => (!q || r.name.toLowerCase().includes(q.toLowerCase())) && (st === "all" || hasSt(r, st)));
  const t = planTotals(rows);
  // one tap after loading a new Ranjan report: every cheque deposited up to the report date is treated as already adjusted in it
  const adjustToReport = () => {
    const strip = ({ id, on, ref, keys, billAmt, acctAmt, base, rpt, baseAmt, adj }) => ({ id, on, ref, keys, billAmt, acctAmt, base, rpt, baseAmt, ...(adj !== undefined ? { adj } : {}) });
    const todo = rows.map((r) => ({ r, n: r.recv.filter((e) => !e.done && (!e.on || e.on <= asOn)).length })).filter((x) => x.n);
    const count = todo.reduce((s, x) => s + x.n, 0);
    if (!count) { showToast("No pending cheques up to the report date.", "info"); return; }
    if (!window.confirm(`Treat ${count} received cheque${count > 1 ? "s" : ""} (deposited on or before ${fmtDate(asOn)}) as already adjusted in this report? You can undo any single entry with “Un-adjust”.`)) return;
    onChangeMany(todo.map(({ r }) => ({ key: r.key, name: r.name, patch: { recv: r.recv.map((e) => strip(!e.done && (!e.on || e.on <= asOn) ? { ...e, adj: true } : e)), exp: r.exp.map(strip), marks: null, cleared: 0, expected: 0, clearedOn: "", expectedOn: "" } })));
    showToast(`${count} cheque${count > 1 ? "s" : ""} marked as adjusted in the ${fmtDate(asOn)} report.`);
  };
  const commitDays = () => { const v = Math.max(1, Math.round(Number(limit) || 120)); setLimit(String(v)); if (v !== days) onDays(v); };
  const pdf = async () => {
    setBusy(true);
    try { downloadBlob(`Payment_Plan_${days}d_${asOn}.pdf`, await buildPlanPdf({ rows, days, asOn, company })); }
    catch { showToast("Couldn't build the PDF — please try again.", "error"); }
    finally { setBusy(false); }
  };
  const Stat = ({ label, value, tone = "", highlight = false }) => (
    <div className={`rounded-xl px-3 py-2 min-w-0 border ${highlight ? "bg-[#FDE6B4] border-[#E3B25D]" : "bg-white border-line"}`}>
      <div className="text-[10px] font-semibold uppercase tracking-wide text-muted">{label}</div>
      <div className={`text-base font-bold whitespace-nowrap ${tone}`}>{value}</div>
    </div>
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="text-xs text-muted">Overdue as per <b className="text-ink">{company}</b> outstanding report as on <b className="text-ink">{fmtDate(asOn)}</b> — upload a new report and this tab recalculates by itself.</div>
      <div className="flex items-center gap-2 flex-wrap">
        <button onClick={adjustToReport} className="px-3 py-2 rounded-lg text-xs font-semibold border border-line bg-white hover:bg-paper">Adjust received to {fmtDate(asOn)} report</button>
        <span className="text-[11px] text-muted">Use after uploading a new report: cheques already in it stop being deducted.</span>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <Stat label={`Customers > ${days}d`} value={t.n} />
        <Stat label="Overdue (as per report)" value={inr(t.amt)} tone="text-rust" />
        <Stat label={`Claims / Differences${t.claimN ? ` (${t.claimN})` : ""}`} value={inr(t.claimAmt)} tone="text-[#8A5A12]" highlight />
        <Stat label="Net after subtracted claims" value={inr(t.net)} />
        <Stat label="Received, not in report yet" value={inr(t.cleared)} tone="text-loom" />
        <Stat label="Expected (bill + on a/c)" value={inr(t.expected)} tone="text-thread" />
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
        {[["all", "All"], ["pending", "Pending"], ["E", "Expected"], ["R", "Received"], ["claims", "Claims / Diff"]].map(([k, l]) => (
          <button key={k} onClick={() => setSt(k)} className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${st === k ? "bg-ink text-white border-ink" : "border-line hover:bg-paper"}`}>{l}</button>
        ))}
      </div>
      <p className="text-xs text-muted">Add each cheque received (with its deposit date and cheque no.) and each expected payment — either bill-to-bill (tap the invoices) or on account (type the amount), or both in one entry. Bill-wise and on-account amounts are added together in the totals. Saved automatically. Overdue is shown as per the report; tick a claim / difference on a customer to subtract it (e.g. ₹9,51,629 − ₹76,629 = ₹8,75,000). Excel has the party-wise plan, an invoice-wise sheet and a cheque-by-cheque sheet; exports are as on {fmtDate(asOn)}.</p>
      {!shown.length && <div className="bg-white border border-line rounded-xl p-8 text-center text-sm text-muted">{rows.length ? "No customer matches the search." : `No customer has outstanding beyond ${days} days.`}</div>}
      {shown.map((r) => <PlanRow key={r.key + r.updatedAt} r={r} days={days} asOn={asOn} onChange={onChange} onEditClaim={onEditClaim} onAddClaim={onAddClaim} onToggleClaim={onToggleClaim} />)}
    </div>
  );
}

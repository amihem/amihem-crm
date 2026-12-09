import { useMemo, useRef, useState } from "react";
import { Plus, Upload, Download, FileText, MessageCircle, Search, Pencil, Copy, Trash2, Share2, ClipboardList, PackageCheck, CalendarClock, IndianRupee } from "lucide-react";
import { useCustomers, useProducts, useTickets, useOrders } from "../context/domains.jsx";
import { useToast } from "../context/ToastContext.jsx";
import { useConfirm } from "../context/ConfirmContext.jsx";
import Modal from "../components/Modal.jsx";
import KpiCard from "../components/KpiCard.jsx";
import OrderForm, { blankOrder } from "./orderForm.jsx";
import OrderInsights from "./orderInsights.jsx";
import { ORDER_STATUS, ORDER_CLOSED_STATUS } from "../data/schema";
import { buildWhatsAppLink, getOrderMessage, ORDER_MESSAGE_LABELS } from "../services/whatsapp";
import { formatDate, downloadBlob, shareOrDownloadPDF, newId } from "../utils/helpers";
import {
  makeCtx, filterOrders, orderQty, orderValue, orderPending, orderDispatched, orderExcess, lineReceived, lineBalance, balText, sortedLines, isOpen, daysLate, lineAmt, num, qtyText, inr, compact, nextOrderNo, rangeBounds, todayIso,
  downloadOrdersExcel, downloadOrderTemplate, parseOrderExcel, orderPdf, ordersReportPdf,
} from "../utils/orders";

const BADGE = {
  "Order Received": "bg-ink/10 text-ink", Confirmed: "bg-thread/15 text-thread", "Placed with Mill": "bg-thread/15 text-thread",
  "Part Dispatched": "bg-loom/15 text-loom", Dispatched: "bg-loom/15 text-loom", Delivered: "bg-loom text-white", Cancelled: "bg-rust/15 text-rust",
};
const Badge = ({ s }) => <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ${BADGE[s] || "bg-paper"}`}>{s}</span>;

const FILTERS = [["open", "Open"], ["all", "All"], ...ORDER_STATUS.filter((s) => !["Part Dispatched"].includes(s)).map((s) => [s, s])];

export default function Orders() {
  const { items: customers, save: saveCustomer } = useCustomers();
  const { items: products, save: saveProduct } = useProducts();
  const { items: tickets } = useTickets();
  const { items: orders, loading, save, remove } = useOrders();
  const showToast = useToast();
  const confirmDialog = useConfirm();
  const ctx = useMemo(() => makeCtx(customers, products), [customers, products]);

  const [tab, setTab] = useState("orders");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("open");
  const [customerId, setCustomerId] = useState("");
  const [range, setRange] = useState("all");
  const [editing, setEditing] = useState(null); // order draft
  const [openId, setOpenId] = useState(null);
  const [importing, setImporting] = useState(false);
  const fileRef = useRef(null);

  const [from, to] = rangeBounds(range);
  const list = useMemo(() => filterOrders(orders, ctx, { q, status, customerId, from, to }), [orders, ctx, q, status, customerId, from, to]);
  const opened = orders.find((o) => o.id === openId) || null;

  const kpi = useMemo(() => {
    const live = orders.filter((o) => o.status !== "Cancelled");
    const open = live.filter(isOpen);
    const m = rangeBounds("month")[0];
    const mo = live.filter((o) => (o.date || "") >= m);
    return {
      open: open.length, openValue: open.reduce((s, o) => s + orderValue(o), 0), pending: open.reduce((s, o) => s + orderPending(o), 0),
      overdue: open.filter((o) => daysLate(o) > 0).length, month: mo.reduce((s, o) => s + orderValue(o), 0), monthN: mo.length,
    };
  }, [orders]);

  const persist = async (o) => { const saved = await save(o); return saved; };
  const onSaveOrder = async (o) => { try { await persist(o); } catch { return; } setEditing(null); showToast(editing?.id ? "Order updated" : `Order ${o.orderNo} created`); };
  // receipts are lot-wise (date, challan / bill no, qty) and may add up to more than the ordered qty
  const withReceipt = (l, r) => {
    const base = l.receipts?.length ? l.receipts : num(l.dispatchedQty) ? [{ id: newId(), date: "", ref: "Earlier", qty: num(l.dispatchedQty) }] : [];
    const receipts = r ? [...base, r] : base;
    return { ...l, receipts, dispatchedQty: receipts.reduce((x, y) => x + num(y.qty), 0) };
  };
  const autoStatus = (o, lines) => {
    if (ORDER_CLOSED_STATUS.includes(o.status)) return o.status;
    const all = lines.every((l) => lineReceived(l) >= num(l.qty));
    const any = lines.some((l) => lineReceived(l) > 0);
    return all ? "Dispatched" : any ? "Part Dispatched" : o.status;
  };
  const setReceipts = (o, lineId, receipts) => {
    const lines = o.lines.map((l) => (l.id === lineId ? { ...l, receipts, dispatchedQty: receipts.reduce((x, y) => x + num(y.qty), 0) } : l));
    return persist({ ...o, lines, status: autoStatus(o, lines) });
  };
  const addReceipt = (o, lineId, r) => {
    const lines = o.lines.map((l) => (l.id === lineId ? withReceipt(l, { id: newId(), ...r }) : l));
    return persist({ ...o, lines, status: autoStatus(o, lines) });
  };
  const setStatusOf = (o, s) => {
    // marking Dispatched / Delivered books whatever is still short as one receipt
    const fill = ["Dispatched", "Delivered"].includes(s);
    const lines = fill ? o.lines.map((l) => (lineBalance(l) > 0 ? withReceipt(l, { id: newId(), date: todayIso(), ref: `Marked ${s}`, qty: lineBalance(l) }) : l)) : o.lines;
    return persist({ ...o, status: s, lines });
  };
  const dup = (o) => { const { id, createdAt, updatedAt, ...rest } = o; setEditing({ ...rest, orderNo: nextOrderNo(orders), date: blankOrder(orders).date, status: "Order Received", poNumber: "", poDate: "", lines: o.lines.map((l) => ({ ...l, id: newId(), dispatchedQty: 0, receipts: [] })) }); setOpenId(null); }; // eslint-disable-line no-unused-vars
  const del = async (o) => {
    if (!(await confirmDialog(`Delete order ${o.orderNo}? This cannot be undone.`))) return;
    await remove(o.id); setOpenId(null); showToast("Order deleted");
  };

  const exportExcel = () => downloadOrdersExcel(list, ctx, `Orders_${new Date().toISOString().slice(0, 10)}.xlsx`, tickets);
  const exportPdf = async () => downloadBlob(`Orders_${new Date().toISOString().slice(0, 10)}.pdf`, await ordersReportPdf(list, ctx, `Orders — ${FILTERS.find(([k]) => k === status)?.[1] || status}`));
  const onImportPick = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    try {
      const groups = await parseOrderExcel(f, customers, products);
      if (!groups.length) return showToast("No order rows found in this file", "error");
      setImporting(groups);
    } catch (err) {
      showToast(err?.message === "header" ? "Couldn't find the Customer / Qty columns — use the template" : "Couldn't read this file", "error");
    }
  };

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-6 max-w-6xl mx-auto w-full">
      <div className="flex items-center gap-2 flex-wrap">
        <div>
          <h1 className="font-display font-extrabold text-xl sm:text-2xl">Orders / Indents</h1>
          <p className="text-xs text-muted">PO received from customers — linked to Customer &amp; Product masters</p>
        </div>
        <span className="ml-auto flex gap-2 flex-wrap">
          <button onClick={() => fileRef.current?.click()} className="px-3 py-2 rounded-lg text-sm font-semibold border border-line bg-white hover:bg-paper flex items-center gap-1.5"><Upload size={14} /> Import</button>
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={onImportPick} />
          <button onClick={() => setEditing(blankOrder(orders))} className="px-4 py-2 rounded-lg text-sm font-semibold bg-ink text-white hover:bg-ink2 flex items-center gap-1.5"><Plus size={15} /> New Order</button>
        </span>
      </div>

      <div className="flex gap-1 border-b border-line">
        {[["orders", "Orders"], ["insights", "Insights"]].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-4 py-2 text-sm font-semibold -mb-px border-b-2 ${tab === k ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink"}`}>{l}</button>
        ))}
      </div>

      {tab === "insights" ? (
        <OrderInsights orders={orders} ctx={ctx} tickets={tickets} onOpen={(o) => { setOpenId(o.id); }} />
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <KpiCard compact icon={ClipboardList} label="Open orders" value={kpi.open} sub={compact(kpi.openValue)} />
            <KpiCard compact icon={PackageCheck} tone="thread" label="Pending qty" value={qtyText(kpi.pending)} sub="yet to dispatch" />
            <KpiCard compact icon={CalendarClock} tone="rust" label="Delivery overdue" value={kpi.overdue} sub="past delivery date" />
            <KpiCard compact icon={IndianRupee} tone="loom" label="This month" value={compact(kpi.month)} sub={`${kpi.monthN} orders`} />
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex gap-2 flex-wrap">
              <div className="relative flex-1 min-w-[180px]">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search order, customer, quality…" className="border border-line rounded-lg pl-8 pr-3 py-2 text-sm bg-white w-full outline-none focus:border-ink2" />
              </div>
              <select value={customerId} onChange={(e) => setCustomerId(e.target.value)} className="border border-line rounded-lg px-2 py-2 text-sm bg-white max-w-[190px]">
                <option value="">All customers</option>
                {[...customers].sort((a, b) => (a.name || "").localeCompare(b.name || "")).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <select value={range} onChange={(e) => setRange(e.target.value)} className="border border-line rounded-lg px-2 py-2 text-sm bg-white">
                <option value="all">All dates</option><option value="month">This month</option><option value="3m">Last 3 months</option><option value="fy">This FY</option>
              </select>
            </div>
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {FILTERS.map(([k, l]) => <button key={k} onClick={() => setStatus(k)} className={`px-3 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap ${status === k ? "bg-ink text-white border-ink" : "border-line bg-white hover:bg-paper"}`}>{l}</button>)}
            </div>
            <div className="flex items-center gap-2 text-xs text-muted">
              <span>{list.length} order{list.length === 1 ? "" : "s"} · {qtyText(list.reduce((s, o) => s + orderQty(o), 0))} · <b className="text-ink">{inr(list.reduce((s, o) => s + orderValue(o), 0))}</b></span>
              <span className="ml-auto flex gap-1.5">
                <button disabled={!list.length} onClick={exportExcel} className="px-2.5 py-1.5 rounded-lg border border-line bg-white hover:bg-paper font-semibold flex items-center gap-1 disabled:opacity-40"><Download size={12} /> Excel</button>
                <button disabled={!list.length} onClick={exportPdf} className="px-2.5 py-1.5 rounded-lg border border-line bg-white hover:bg-paper font-semibold flex items-center gap-1 disabled:opacity-40"><FileText size={12} /> PDF</button>
                <button onClick={downloadOrderTemplate} className="px-2.5 py-1.5 rounded-lg border border-line bg-white hover:bg-paper font-semibold">Import template</button>
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            {loading && <div className="text-sm text-muted py-8 text-center">Loading…</div>}
            {!loading && !list.length && (
              <div className="border border-dashed border-line rounded-2xl py-10 text-center text-sm text-muted">
                {orders.length ? "No orders match these filters." : "No orders yet — tap “New Order” or import an Excel."}
              </div>
            )}
            {list.map((o) => {
              const late = daysLate(o);
              const total = orderQty(o);
              const pct = total ? Math.round((orderDispatched(o) / total) * 100) : 0;
              return (
                <button key={o.id} onClick={() => setOpenId(o.id)} className="text-left bg-panel border border-line rounded-xl p-3 hover:border-ink2/40 transition flex flex-col gap-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-sm truncate">{ctx.customerName(o)}</div>
                      <div className="text-[11px] text-muted">{o.orderNo} · {formatDate(o.date)}{o.poNumber ? ` · PO ${o.poNumber}` : ""}{o.source ? ` · ${o.source}` : ""}</div>
                    </div>
                    <Badge s={o.status} />
                  </div>
                  <div className="text-xs text-muted truncate">{(o.lines || []).map((l) => `${ctx.lineName(l)}${l.shade ? ` ${l.shade}` : ""} ${qtyText(num(l.qty))}`).join(" · ")}</div>
                  <div className="flex items-center justify-between text-xs gap-2">
                    <span><b>{qtyText(total)}</b> · <b>{inr(orderValue(o))}</b></span>
                    <span className={late ? "text-rust font-semibold" : "text-muted"}>{o.deliveryDate ? (late ? `${late}d late · ` : "due ") + formatDate(o.deliveryDate) : ""}</span>
                  </div>
                  {pct > 0 && pct < 100 && <div className="h-1 rounded-full bg-paper"><div className="h-1 rounded-full bg-loom" style={{ width: `${pct}%` }} /></div>}
                </button>
              );
            })}
          </div>
        </>
      )}

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? `Edit ${editing.orderNo}` : "New Order"} wide>
        {editing && (
          <OrderForm initial={editing} customers={customers} products={products} onSaveCustomer={(d) => saveCustomer({ ...d, id: newId() })} onSaveProduct={(d) => saveProduct({ ...d, id: newId() })} onSave={onSaveOrder} onCancel={() => setEditing(null)} />
        )}
      </Modal>

      <Modal open={!!opened} onClose={() => setOpenId(null)} title={opened ? `${opened.orderNo} · ${ctx.customerName(opened)}` : ""} wide>
        {opened && <OrderDetail o={opened} ctx={ctx} onStatus={setStatusOf} onAddReceipt={addReceipt} onSetReceipts={setReceipts} onEdit={() => { setEditing(opened); setOpenId(null); }} onDup={() => dup(opened)} onDelete={() => del(opened)} />}
      </Modal>

      {importing && <ImportModal groups={importing} orders={orders} customers={customers} onClose={() => setImporting(false)}
        onDone={(n) => { setImporting(false); showToast(`${n} order${n === 1 ? "" : "s"} imported`); }} saveOrder={save} saveCustomer={saveCustomer} />}
    </div>
  );
}

// ---------- order detail: dispatch tracking, WhatsApp, PDF ----------
function OrderDetail({ o, ctx, onStatus, onAddReceipt, onSetReceipts, onEdit, onDup, onDelete }) {
  const cust = ctx.cById.get(o.customerId);
  const showToast = useToast();
  const wa = (kind) => {
    const msg = getOrderMessage(kind, cust, o, ctx);
    const phone = kind === "mill" ? "" : cust?.whatsapp || cust?.phone;
    if (kind !== "mill" && !phone) showToast("No WhatsApp number in the customer master — pick the contact in WhatsApp", "error");
    window.open(buildWhatsAppLink(phone, msg), "_blank");
  };
  const pdfName = `${o.orderNo}.pdf`;
  const sharePdf = async () => shareOrDownloadPDF(pdfName, await orderPdf(o, ctx), cust?.whatsapp || cust?.phone);
  const dlPdf = async () => downloadBlob(pdfName, await orderPdf(o, ctx));
  const dlStatus = async () => downloadBlob(`${o.orderNo}-status.pdf`, await orderPdf(o, ctx, { tracking: true }));
  const late = daysLate(o);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2 flex-wrap">
        <Badge s={o.status} />
        <select value={o.status} onChange={(e) => onStatus(o, e.target.value)} className="border border-line rounded-lg px-2 py-1.5 text-xs bg-white">{ORDER_STATUS.map((s) => <option key={s}>{s}</option>)}</select>
        {late > 0 && <span className="text-xs font-semibold text-rust">{late} days past delivery date</span>}
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
        {[["Order date", formatDate(o.date)], ["Customer PO", [o.poNumber, o.poDate && formatDate(o.poDate)].filter(Boolean).join(" · ") || "—"], ["Delivery by", o.deliveryDate ? formatDate(o.deliveryDate) : "—"], ["Mill", o.millName || "—"], ["Payment terms", o.paymentTerms || "—"], ["Received via", o.source || "—"]].map(([k, v]) => (
          <div key={k}><span className="text-muted">{k}</span><div className="font-semibold">{v}</div></div>
        ))}
      </div>

      <div className="flex flex-col gap-2">
        {sortedLines(o, ctx).map((l) => <LineReceipts key={l.id} l={l} name={ctx.lineName(l)} onAdd={(r) => onAddReceipt(o, l.id, r)} onSet={(rs) => onSetReceipts(o, l.id, rs)} />)}
        <div className="flex justify-between text-sm px-1">
          <span className="text-muted">Ordered {qtyText(orderQty(o))} · received {qtyText(orderDispatched(o))} · {orderExcess(o) ? <b className="text-thread">excess +{qtyText(orderExcess(o))}</b> : `pending ${qtyText(orderPending(o))}`}</span>
          <b>{inr(orderValue(o))}</b>
        </div>
      </div>

      {(o.remarks || o.poText) && (
        <div className="text-xs bg-paper rounded-lg p-2.5 whitespace-pre-wrap">{o.remarks}{o.remarks && o.poText ? "\n\n" : ""}{o.poText && <span className="text-muted">PO text: {o.poText}</span>}</div>
      )}

      <div>
        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted mb-1.5">WhatsApp</div>
        <div className="flex gap-1.5 flex-wrap">
          {Object.entries(ORDER_MESSAGE_LABELS).map(([k, l]) => <button key={k} onClick={() => wa(k)} className="px-3 py-1.5 rounded-lg border border-line text-xs font-semibold hover:bg-paper flex items-center gap-1.5"><MessageCircle size={12} /> {l}</button>)}
        </div>
      </div>
      <div className="flex gap-2 flex-wrap items-center border-t border-line pt-3">
        <button onClick={sharePdf} className="px-3 py-2 rounded-lg border border-line text-xs font-semibold hover:bg-paper flex items-center gap-1.5"><Share2 size={13} /> Share PDF</button>
        <button onClick={dlPdf} className="px-3 py-2 rounded-lg border border-line text-xs font-semibold hover:bg-paper flex items-center gap-1.5"><FileText size={13} /> PDF</button>
        <button onClick={dlStatus} className="px-3 py-2 rounded-lg border border-line text-xs font-semibold hover:bg-paper flex items-center gap-1.5"><FileText size={13} /> Status PDF</button>
        <span className="ml-auto flex gap-2">
          <button onClick={onDup} className="p-2 rounded-lg border border-line hover:bg-paper" aria-label="Duplicate"><Copy size={14} /></button>
          <button onClick={onEdit} className="px-3 py-2 rounded-lg bg-ink text-white text-xs font-semibold flex items-center gap-1.5"><Pencil size={13} /> Edit</button>
          <button onClick={onDelete} className="p-2 rounded-lg border border-line text-rust hover:bg-paper" aria-label="Delete"><Trash2 size={14} /></button>
        </span>
      </div>
    </div>
  );
}

// one item + shade: ordered vs received, lot-wise receipts (excess allowed)
function LineReceipts({ l, name, onAdd, onSet }) {
  const [adding, setAdding] = useState(false);
  const [date, setDate] = useState(todayIso());
  const [qty, setQty] = useState("");
  const [ref, setRef] = useState("");
  const rec = lineReceived(l);
  const b = lineBalance(l);
  const list = l.receipts?.length ? l.receipts : num(l.dispatchedQty) ? [{ id: "earlier", date: "", ref: "Earlier record", qty: num(l.dispatchedQty) }] : [];
  const save = () => { if (num(qty) <= 0) return; onAdd({ date, ref: ref.trim(), qty: num(qty) }); setQty(""); setRef(""); setAdding(false); };
  return (
    <div className="border border-line rounded-xl p-2.5 flex flex-col gap-1.5">
      <div className="flex justify-between gap-2 text-sm"><b className="truncate">{name}{l.shade ? ` — ${l.shade}` : ""}</b><b className="whitespace-nowrap">{num(l.rate) ? inr(lineAmt(l)) : ""}</b></div>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-muted">Ordered <b className="text-ink">{qtyText(num(l.qty))}</b> {l.unit} · Received <b className="text-ink">{qtyText(rec)}</b></span>
        <b className={b < 0 ? "text-thread" : b === 0 ? "text-loom" : "text-ink"}>{balText(l)}</b>
      </div>
      {list.map((r) => (
        <div key={r.id} className="flex items-center justify-between gap-2 text-[11px] bg-paper rounded-md px-2 py-1">
          <span className="truncate">{r.date ? formatDate(r.date) : "—"}{r.ref ? ` · ${r.ref}` : ""}</span>
          <span className="flex items-center gap-2 shrink-0"><b>{qtyText(num(r.qty))}</b>{l.receipts?.length > 0 && <button onClick={() => onSet(l.receipts.filter((x) => x.id !== r.id))} className="text-rust" aria-label="Remove receipt"><Trash2 size={11} /></button>}</span>
        </div>
      ))}
      {adding ? (
        <div className="grid grid-cols-[1fr_1fr] gap-1.5">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="border border-line rounded-md px-2 py-1.5 text-xs bg-white" />
          <input inputMode="decimal" placeholder="Qty received" value={qty} onChange={(e) => setQty(e.target.value.replace(/[^\d.,]/g, ""))} className="border border-line rounded-md px-2 py-1.5 text-xs bg-white" />
          <input placeholder="Challan / bill no (optional)" value={ref} onChange={(e) => setRef(e.target.value)} className="border border-line rounded-md px-2 py-1.5 text-xs bg-white col-span-2" />
          <button onClick={() => setAdding(false)} className="px-2 py-1.5 rounded-md border border-line text-xs font-semibold">Cancel</button>
          <button onClick={save} disabled={num(qty) <= 0} className="px-2 py-1.5 rounded-md bg-ink text-white text-xs font-semibold disabled:opacity-40">Add receipt</button>
        </div>
      ) : (
        <button onClick={() => setAdding(true)} className="self-start text-[11px] font-semibold text-ink2 flex items-center gap-1"><Plus size={12} /> Add received qty</button>
      )}
    </div>
  );
}

// ---------- Excel import preview ----------
function ImportModal({ groups, orders, customers, onClose, onDone, saveOrder, saveCustomer }) {
  const [list, setList] = useState(groups);
  const [createMissing, setCreateMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(null);
  const toggle = (i) => setList((l) => l.map((g, j) => (j === i ? { ...g, use: !g.use } : g)));
  const ok = (g) => g.matched || createMissing;
  const chosen = list.filter((g) => g.use && ok(g));
  const go = async () => {
    setBusy(true);
    const made = new Map();
    let n = 0;
    let all = [...orders];
    try {
      for (const g of chosen) {
        let customerId = g.customerId;
        if (!customerId) {
          const key = g.customerName.toLowerCase();
          if (!made.has(key)) made.set(key, (await saveCustomer({ id: newId(), name: g.customerName, status: "Active", category: "Manufacturer" })).id);
          customerId = made.get(key);
        }
        const orderNo = nextOrderNo(all);
        const o = { id: newId(), orderNo, date: g.date, customerId, poNumber: g.poNumber, poDate: "", source: "Excel", status: "Order Received", millName: g.millName, deliveryDate: g.deliveryDate, paymentTerms: g.paymentTerms, commissionPct: "", poText: "", remarks: g.remarks, lines: g.lines.map(({ inMaster, ...l }) => l) }; // eslint-disable-line no-unused-vars
        await saveOrder(o); all = [...all, o]; n++;
      }
      onDone(n);
    } catch (err) {
      // stop at the first failure (the save toast already shows the reason) instead of retrying every order
      setBusy(false);
      setFailed({ n, total: chosen.length, msg: String(err?.message || "") });
    }
  };
  const missing = list.filter((g) => !g.matched).length;
  return (
    <Modal open onClose={onClose} title="Import orders — check and load" wide>
      <div className="flex flex-col gap-3">
        {missing > 0 && (
          <label className="flex items-start gap-2 text-xs bg-thread/10 rounded-lg p-2.5">
            <input type="checkbox" className="mt-0.5" checked={createMissing} onChange={(e) => setCreateMissing(e.target.checked)} />
            <span>{missing} customer name{missing > 1 ? "s are" : " is"} not in the Customer master. Tick to add them as new customers; otherwise those orders are skipped.</span>
          </label>
        )}
        <div className="flex flex-col gap-1.5 max-h-[50vh] overflow-auto">
          {list.map((g, i) => (
            <label key={g.key} className={`flex items-start gap-2 border border-line rounded-lg px-2.5 py-2 text-xs ${g.use && ok(g) ? "" : "opacity-50"}`}>
              <input type="checkbox" className="mt-0.5" checked={g.use} onChange={() => toggle(i)} />
              <span className="min-w-0 flex-1">
                <b className="block truncate">{g.customerName}{!g.matched && <span className="ml-1 text-thread font-semibold">not in master</span>}</b>
                <span className="text-muted">{formatDate(g.date)}{g.poNumber ? ` · PO ${g.poNumber}` : ""} · {g.lines.length} item{g.lines.length > 1 ? "s" : ""}{g.lines.some((l) => !l.inMaster) ? " · some qualities not in master" : ""}</span>
                <span className="block text-muted truncate">{g.lines.map((l) => `${l.productName || "linked"}${l.shade ? ` ${l.shade}` : ""} ${qtyText(l.qty)}`).join(" · ")}</span>
              </span>
              <b className="whitespace-nowrap">{inr(g.lines.reduce((s, l) => s + lineAmt(l), 0))}</b>
            </label>
          ))}
        </div>
        {failed && (
          <div className="text-xs bg-rust/10 text-rust rounded-lg p-2.5 flex flex-col gap-1">
            <b>Import stopped — {failed.n} of {failed.total} orders saved.</b>
            {/orders/i.test(failed.msg) && /schema cache|does not exist|relation/i.test(failed.msg)
              ? <span>Supabase me <b>orders</b> table abhi nahi bani hai. Supabase → SQL Editor me <b>orders-migration.sql</b> run karo, 1 minute baad dobara Import karo. Jo orders save ho chuke hain unhe dobara import mat karna (duplicate honge).</span>
              : <span>{failed.msg || "Check your connection and try again."}</span>}
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted">{chosen.length} order{chosen.length === 1 ? "" : "s"} will be created</span>
          <span className="flex gap-2">
            <button onClick={onClose} className="px-4 py-2 rounded-lg text-sm font-semibold border border-line hover:bg-paper">Cancel</button>
            <button disabled={!chosen.length || busy} onClick={go} className="bg-ink text-white px-4 py-2 rounded-lg text-sm font-semibold disabled:opacity-40">{busy ? "Importing…" : "Import"}</button>
          </span>
        </div>
        <p className="text-[11px] text-muted">Qualities not found in the Product master are kept as typed; open the order and pick the quality to link it.</p>
      </div>
    </Modal>
  );
}

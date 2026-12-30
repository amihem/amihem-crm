import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import Modal from "../components/Modal.jsx";
import EntitySearchField from "../components/EntitySearchField.jsx";
import CustomerForm, { BLANK_CUSTOMER } from "../components/CustomerForm.jsx";
import ProductForm, { BLANK_PRODUCT } from "../components/ProductForm.jsx";
import { Field, TextInput, Select, TextArea } from "../components/FormField.jsx";
import { ORDER_STATUS, ORDER_SOURCE, ORDER_UNITS } from "../data/schema";
import { newId } from "../utils/helpers";
import { blankLine, lineAmt, num, qtyText, inr, todayIso, nextOrderNo } from "../utils/orders";

export function blankOrder(orders) {
  return { orderNo: nextOrderNo(orders), date: todayIso(), customerId: "", poNumber: "", poDate: "", source: "WhatsApp", status: "Order Received", millName: "", deliveryDate: "", paymentTerms: "", transport: "", packing: "", shipTo: "", commissionPct: "", poText: "", remarks: "", lines: [blankLine()] };
}

// Customer + quality come from the masters; a new one can be added without leaving the form.
export default function OrderForm({ initial, customers, products, onSaveCustomer, onSaveProduct, onSave, onCancel }) {
  const [f, setF] = useState(initial);
  const [quickAdd, setQuickAdd] = useState(null); // null | "customer" | { line: id }
  // PO / terms / commission are rarely needed (few customers send a formal PO) — kept under "More details"
  const [more, setMore] = useState(() => !!(initial.poNumber || initial.poDate || initial.poText || initial.paymentTerms || initial.commissionPct || initial.millName || initial.transport || initial.packing || initial.shipTo || initial.id));
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const cust = customers.find((c) => c.id === f.customerId);

  const setLine = (id, patch) => setF((x) => ({ ...x, lines: x.lines.map((l) => (l.id === id ? { ...l, ...patch } : l)) }));
  const pickProduct = (id, productId) => {
    const p = products.find((x) => x.id === productId);
    setLine(id, { productId, productName: "", ...(p && !num(f.lines.find((l) => l.id === id)?.rate) && num(p.price) ? { rate: p.price } : {}) });
    if (p?.millName && !f.millName) setF((x) => ({ ...x, millName: p.millName }));
  };
  const addLine = () => setF((x) => ({ ...x, lines: [...x.lines, blankLine()] }));
  const addShade = (l) => setF((x) => { const i = x.lines.findIndex((y) => y.id === l.id); const copy = { ...blankLine(), productId: l.productId, productName: l.productName, unit: l.unit, rate: l.rate }; const lines = [...x.lines]; lines.splice(i + 1, 0, copy); return { ...x, lines }; });
  const removeLine = (id) => setF((x) => ({ ...x, lines: x.lines.length > 1 ? x.lines.filter((l) => l.id !== id) : x.lines }));

  const valid = f.lines.filter((l) => (l.productId || l.productName) && num(l.qty) > 0);
  const total = valid.reduce((s, l) => s + lineAmt(l), 0);
  const totalQty = valid.reduce((s, l) => s + num(l.qty), 0);

  const submit = (e) => {
    e.preventDefault();
    if (!f.customerId || !valid.length) return;
    onSave({ ...f, id: f.id || newId(), lines: valid.map((l) => ({ ...l, qty: num(l.qty), rate: l.rate === "" ? "" : num(l.rate), dispatchedQty: num(l.dispatchedQty), receipts: l.receipts || [] })), commissionPct: f.commissionPct === "" ? "" : num(f.commissionPct) });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Order Date"><TextInput type="date" value={f.date} onChange={set("date")} /></Field>
        <Field label="Delivery By"><TextInput type="date" value={f.deliveryDate} onChange={set("deliveryDate")} /></Field>
      </div>
      <Field label="Customer *">
        <EntitySearchField
          items={customers} value={f.customerId} onChange={(id) => setF({ ...f, customerId: id })}
          displayFn={(c) => c.name} subFn={(c) => [c.city, c.buyerName].filter(Boolean).join(" · ")}
          searchFields={["name", "city", "buyerName", "phone"]} placeholder="Search or select customer…"
          onAddNew={() => setQuickAdd("customer")} addNewLabel="Add New Customer"
        />
      </Field>

      <div>
        <div className="flex items-center justify-between mb-2">
          <span className="text-sm font-medium text-ink/80">Items</span>
          <button type="button" onClick={addLine} className="text-xs font-semibold text-ink2 flex items-center gap-1"><Plus size={13} /> Add item</button>
        </div>
        <div className="flex flex-col gap-3">
          {f.lines.map((l, i) => (
            <div key={l.id} className="border border-line rounded-xl p-3 flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs text-muted">
                <span className="font-semibold">Item {i + 1}</span>
                {f.lines.length > 1 && <button type="button" onClick={() => removeLine(l.id)} className="text-rust" aria-label="Remove item"><Trash2 size={14} /></button>}
              </div>
              <EntitySearchField
                items={products} value={l.productId} onChange={(id) => pickProduct(l.id, id)}
                displayFn={(p) => p.qualityName} subFn={(p) => [p.category, p.millName, p.price ? inr(p.price) : ""].filter(Boolean).join(" · ")}
                searchFields={["qualityName", "category", "millName", "colour"]} placeholder="Search or select quality…"
                onAddNew={() => setQuickAdd({ line: l.id })} addNewLabel="Add New Product"
              />
              {!l.productId && l.productName && <div className="text-[11px] text-thread">Not in product master: “{l.productName}” — pick or add the quality above to link it.</div>}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <TextInput placeholder="Shade" value={l.shade} onChange={(e) => setLine(l.id, { shade: e.target.value })} />
                <TextInput placeholder="Qty" inputMode="decimal" value={l.qty} onChange={(e) => setLine(l.id, { qty: e.target.value.replace(/[^\d.,]/g, "") })} />
                <Select options={ORDER_UNITS} value={l.unit} onChange={(e) => setLine(l.id, { unit: e.target.value })} />
                <TextInput placeholder="Rate ₹" inputMode="decimal" value={l.rate} onChange={(e) => setLine(l.id, { rate: e.target.value.replace(/[^\d.,]/g, "") })} />
              </div>
              <div className="flex items-center justify-between text-xs">
                {l.productId || l.productName ? <button type="button" onClick={() => addShade(l)} className="font-semibold text-ink2 flex items-center gap-1"><Plus size={12} /> Same quality, another shade</button> : <span />}
                {num(l.rate) > 0 && num(l.qty) > 0 && <span className="text-muted">Amount <b className="text-ink">{inr(lineAmt(l))}</b></span>}
              </div>
            </div>
          ))}
        </div>
        <div className="flex justify-between text-sm mt-2 px-1"><span className="text-muted">{valid.length} item{valid.length === 1 ? "" : "s"} · {qtyText(totalQty)}</span><b>{inr(total)}</b></div>
      </div>

      <Field label="Remarks"><TextArea rows={2} value={f.remarks} onChange={set("remarks")} /></Field>

      <button type="button" onClick={() => setMore(!more)} className="text-xs font-semibold text-ink2 text-left">{more ? "− Hide" : "+ More details"} <span className="text-muted font-normal">(customer PO, mill, payment terms, commission, status)</span></button>
      {more && (
        <div className="flex flex-col gap-3 border border-line rounded-xl p-3 bg-paper/50">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Customer PO No (if any)"><TextInput value={f.poNumber} onChange={set("poNumber")} /></Field>
            <Field label="PO Date"><TextInput type="date" value={f.poDate} onChange={set("poDate")} /></Field>
            <Field label="Mill / Supplier"><TextInput value={f.millName} onChange={set("millName")} /></Field>
            <Field label="Payment Terms"><TextInput value={f.paymentTerms} onChange={set("paymentTerms")} placeholder="e.g. 30 days" /></Field>
            <Field label="Transport"><TextInput value={f.transport} onChange={set("transport")} /></Field>
            <Field label="Packing Requirement"><TextInput value={f.packing} onChange={set("packing")} /></Field>
            <Field label="Commission %"><TextInput inputMode="decimal" value={f.commissionPct} onChange={set("commissionPct")} /></Field>
            <Field label="Received via"><Select options={ORDER_SOURCE} value={f.source} onChange={set("source")} /></Field>
            <Field label="Status"><Select options={ORDER_STATUS} value={f.status} onChange={set("status")} /></Field>
            <Field label="Order No"><TextInput value={f.orderNo} onChange={set("orderNo")} /></Field>
          </div>
          <Field label="Ship To (if different from billing)"><TextInput value={f.shipTo} onChange={set("shipTo")} /></Field>
          <Field label="Original order message (paste from WhatsApp / email)"><TextArea rows={3} value={f.poText} onChange={set("poText")} /></Field>
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted">{cust ? cust.name : "Select a customer"}</span>
        <span className="flex gap-2">
          <button type="button" onClick={onCancel} className="px-4 py-2 rounded-lg text-sm font-semibold text-muted hover:bg-paper">Cancel</button>
          <button type="submit" disabled={!f.customerId || !valid.length} className="px-4 py-2 rounded-lg text-sm font-semibold bg-ink text-white hover:bg-ink2 disabled:opacity-40">{f.id ? "Save Order" : "Create Order"}</button>
        </span>
      </div>

      <Modal open={quickAdd === "customer"} onClose={() => setQuickAdd(null)} title="Add New Customer" wide>
        <CustomerForm initial={BLANK_CUSTOMER} existingCustomers={customers} onCancel={() => setQuickAdd(null)}
          onSave={async (data) => { const saved = await onSaveCustomer(data); setF((x) => ({ ...x, customerId: saved.id })); setQuickAdd(null); }} />
      </Modal>
      <Modal open={!!quickAdd?.line} onClose={() => setQuickAdd(null)} title="Add New Product" wide>
        <ProductForm initial={BLANK_PRODUCT} onCancel={() => setQuickAdd(null)}
          onSave={async (data) => { const saved = await onSaveProduct(data); if (quickAdd?.line) pickProduct(quickAdd.line, saved.id); setQuickAdd(null); }} />
      </Modal>
    </form>
  );
}

import { useMemo, useState } from "react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";
import { Download, FileText, MessageCircle } from "lucide-react";
import KpiCard from "../components/KpiCard.jsx";
import { buildInsights, rangeBounds, RANGES, compact, inr, qtyText, daysLate, orderValue, orderPending, downloadOrdersExcel, ordersReportPdf } from "../utils/orders";
import { downloadBlob, shareOrDownloadPDF, formatDate } from "../utils/helpers";
import { buildWhatsAppLink } from "../services/whatsapp";
import { getCompanyName } from "../services/companyProfile";

const COLORS = ["#1B2340", "#C9862D", "#2F6E5D", "#B4453A", "#6B7280", "#2D3A6B"];

function Card({ title, children, right }) {
  return (
    <div className="bg-panel border border-line rounded-2xl p-4 shadow-sm min-w-0">
      <div className="flex items-center justify-between gap-2 mb-3"><h3 className="font-display font-bold text-sm">{title}</h3>{right}</div>
      {children}
    </div>
  );
}

// ranked list with a proportional bar — reads better than a chart for long names on a phone
function Ranked({ rows, unit = "value" }) {
  const max = Math.max(1, ...rows.map((r) => r[unit]));
  if (!rows.length) return <div className="text-sm text-muted py-4 text-center">No data in this period.</div>;
  return (
    <div className="flex flex-col gap-2">
      {rows.map((r) => (
        <div key={r.key}>
          <div className="flex justify-between gap-2 text-xs"><span className="font-semibold truncate">{r.key}</span><span className="whitespace-nowrap text-muted">{qtyText(r.qty)} · <b className="text-ink">{compact(r.value)}</b></span></div>
          <div className="h-1.5 rounded-full bg-paper mt-1"><div className="h-1.5 rounded-full bg-ink" style={{ width: `${(r[unit] / max) * 100}%` }} /></div>
        </div>
      ))}
    </div>
  );
}

export default function OrderInsights({ orders, ctx, tickets, onOpen }) {
  const [range, setRange] = useState("fy");
  const bounds = useMemo(() => rangeBounds(range), [range]);
  const ins = useMemo(() => buildInsights(orders, ctx, tickets, bounds), [orders, ctx, tickets, bounds]);
  const label = RANGES.find(([k]) => k === range)[1];

  const excel = () => downloadOrdersExcel(ins.orders, ctx, `Order_Report_${range}.xlsx`, tickets);
  const pdf = async () => downloadBlob(`Order_Report_${range}.pdf`, await ordersReportPdf(ins.orders, ctx, `Order Report — ${label}`));
  const sharePdf = async () => shareOrDownloadPDF(`Order_Report_${range}.pdf`, await ordersReportPdf(ins.orders, ctx, `Order Report — ${label}`));
  const overdueChase = (o) => {
    const c = ctx.cById.get(o.customerId);
    const msg = `${getCompanyName()}\n\nDear *${c?.name || ""}*,\n\nYour order ${o.orderNo}${o.poNumber ? ` (PO ${o.poNumber})` : ""} was due on ${formatDate(o.deliveryDate)}. We are following up with the mill and will update you shortly.\n\nRegards\n${getCompanyName()}`;
    window.open(buildWhatsAppLink(c?.whatsapp || c?.phone, msg), "_blank");
  };

  const statusPie = Object.entries(ins.statusCount).map(([name, value]) => ({ name, value }));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex gap-1.5 flex-wrap">
          {RANGES.map(([k, l]) => <button key={k} onClick={() => setRange(k)} className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${range === k ? "bg-ink text-white border-ink" : "border-line bg-white hover:bg-paper"}`}>{l}</button>)}
        </div>
        <span className="ml-auto flex gap-2">
          <button onClick={excel} className="px-3 py-2 rounded-lg text-xs font-semibold border border-line bg-white hover:bg-paper flex items-center gap-1.5"><Download size={13} /> Excel</button>
          <button onClick={pdf} className="px-3 py-2 rounded-lg text-xs font-semibold border border-line bg-white hover:bg-paper flex items-center gap-1.5"><FileText size={13} /> PDF</button>
          <button onClick={sharePdf} className="px-3 py-2 rounded-lg text-xs font-semibold border border-line bg-white hover:bg-paper flex items-center gap-1.5"><MessageCircle size={13} /> Share</button>
        </span>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <KpiCard compact label={`Orders · ${label}`} value={ins.count} sub={`${ins.activeCustomers} customers${ins.newCustomers ? ` · ${ins.newCustomers} new` : ""}`} />
        <KpiCard compact tone="loom" label="Order value" value={compact(ins.value)} sub={`${qtyText(ins.qty)} qty · avg ${compact(ins.avg)}`} />
        <KpiCard compact tone="thread" label="Open (all time)" value={ins.open.length} sub={`${compact(ins.openValue)} · pending ${qtyText(ins.pendingQty)}`} />
        <KpiCard compact tone="rust" label="Delivery overdue" value={ins.overdue.length} sub={ins.commission ? `Commission ${compact(ins.commission)}` : "past delivery date"} />
      </div>

      <div className="grid lg:grid-cols-2 gap-4">
        <Card title="Month-wise order value">
          {ins.months.length ? (
            <ResponsiveContainer width="100%" height={230}>
              <BarChart data={ins.months}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E4E0D6" />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} tickFormatter={compact} width={52} />
                <Tooltip formatter={(v, n) => (n === "value" ? inr(v) : v)} />
                <Bar dataKey="value" fill="#1B2340" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : <div className="text-sm text-muted py-8 text-center">No orders in this period.</div>}
        </Card>
        <Card title="Orders by status">
          {statusPie.length ? (
            <ResponsiveContainer width="100%" height={230}>
              <PieChart>
                <Pie data={statusPie} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={80} label={(e) => `${e.name} (${e.value})`}>
                  {statusPie.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          ) : <div className="text-sm text-muted py-8 text-center">No orders in this period.</div>}
        </Card>
        <Card title="Top customers"><Ranked rows={ins.customers} /></Card>
        <Card title="Top qualities"><Ranked rows={ins.qualities} /></Card>
        <Card title="Mill-wise"><Ranked rows={ins.mills} /></Card>
        <Card title="Received via"><Ranked rows={ins.sources} /></Card>
      </div>

      <Card title="Open orders — ageing">
        <div className="grid grid-cols-4 gap-2">
          {ins.ageing.map((a) => (
            <div key={a.label} className="border border-line rounded-xl p-2 text-center">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-muted">{a.label}</div>
              <div className="font-bold text-lg">{a.n}</div>
              <div className="text-[11px] text-muted">{compact(a.value)}</div>
            </div>
          ))}
        </div>
      </Card>

      <Card title={`Delivery overdue (${ins.overdue.length})`}>
        {ins.overdue.length ? (
          <div className="flex flex-col gap-1.5">
            {ins.overdue.slice(0, 15).map((o) => (
              <div key={o.id} className="flex items-center gap-2 border border-line rounded-lg px-2.5 py-1.5">
                <button onClick={() => onOpen(o)} className="min-w-0 flex-1 text-left">
                  <div className="text-sm font-semibold truncate">{ctx.customerName(o)} · {o.orderNo}</div>
                  <div className="text-[11px] text-muted">due {formatDate(o.deliveryDate)} · <b className="text-rust">{daysLate(o)} days late</b> · pending {qtyText(orderPending(o))} · {compact(orderValue(o))}</div>
                </button>
                <button onClick={() => overdueChase(o)} className="p-2 rounded-lg border border-line hover:bg-paper shrink-0" aria-label="WhatsApp customer"><MessageCircle size={14} /></button>
              </div>
            ))}
          </div>
        ) : <div className="text-sm text-muted text-center py-3">Nothing overdue.</div>}
      </Card>

      <Card title={`Samples approved, no order in 60 days (${ins.awaitingOrder.length})`}>
        {ins.awaitingOrder.length ? (
          <div className="flex flex-col gap-1.5">
            {ins.awaitingOrder.slice(0, 15).map((a) => (
              <div key={a.customerId} className="border border-line rounded-lg px-2.5 py-1.5">
                <div className="text-sm font-semibold">{a.name} <span className="text-muted font-normal">· {a.n} sample{a.n > 1 ? "s" : ""}</span></div>
                <div className="text-[11px] text-muted truncate">{[...new Set(a.items)].slice(0, 4).join(", ")}</div>
              </div>
            ))}
          </div>
        ) : <div className="text-sm text-muted text-center py-3">No pending conversions.</div>}
      </Card>
    </div>
  );
}

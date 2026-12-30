import { displayMobile } from "@dsp/shared";
import { Flask, MagnifyingGlass, UserPlus } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { usePhoneMatches } from "../components/BookingSheet";
import SendTestsSheet, { type SendTestsPatient } from "../components/SendTestsSheet";
import { Empty, Field, PageHead, Sheet, Skeleton, Toggle, useToast } from "../components/ui";
import { get, post } from "../lib/api";
import { useAuth } from "../lib/auth";

type Row = { id: string; uid: string; name: string; phone: string; age: number | null; gender: string | null; updated_at: string };
export default function Patients() {
  const { can } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", phone: "", age: "", gender: "", address: "", whatsappOptIn: true });
  const [sending, setSending] = useState<SendTestsPatient | null>(null);
  const matches = usePhoneMatches(adding ? form.phone : "");
  const canSend = can("frontdesk.manage") || can("records.clinical");

  useEffect(() => {
    const t = setTimeout(() => {
      get<{ patients: Row[] }>(`/patients?q=${encodeURIComponent(q.trim())}`)
        .then((r) => setRows(r.patients))
        .catch((e) => toast(e.message, "error"));
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <>
      <PageHead
        title="Patients"
        sub="Search by mobile number, name or patient ID"
        actions={
          can("patients.manage") && (
            <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
              <UserPlus size={18} /> New patient
            </button>
          )
        }
      />
      <div className="relative mb-5">
        <MagnifyingGlass size={20} className="absolute top-1/2 left-4 -translate-y-1/2 text-faint" />
        <input className="input !min-h-13 !pl-12 text-lg" placeholder="98765…, Ramesh, DSP-26-00012" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      </div>
      {!rows ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-16" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <Empty title={q ? "No patient found" : "No patients yet"}>{q && can("patients.manage") ? "Check the spelling or add them as a new patient." : null}</Empty>
      ) : (
        <ul className="card divide-y divide-rule overflow-hidden">
          {rows.map((p) => (
            <li key={p.id} className="flex items-center hover:bg-paper">
              <Link to={`/patients/${p.id}`} className="flex min-w-0 flex-1 items-center justify-between gap-4 px-4 py-3.5">
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{p.name}</span>
                  <span className="num block text-sm text-muted">
                    {p.uid}
                    {p.age ? ` · ${p.age}y` : ""}
                    {p.gender ? ` · ${p.gender}` : ""}
                  </span>
                </span>
                <span className="num shrink-0 text-sm text-muted">{p.phone ? displayMobile(p.phone) : ""}</span>
              </Link>
              {canSend && (
                <button type="button" className="btn btn-ghost btn-sm mr-3 shrink-0" title="Send for lab test or diagnostics" onClick={() => setSending({ id: p.id, name: p.name, uid: p.uid, phone: p.phone })}>
                  <Flask size={16} /> <span className="hidden sm:inline">Send for tests</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <Sheet open={adding} onClose={() => setAdding(false)} title="New patient">
        <form
          className="grid gap-4 sm:grid-cols-6"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const r = await post<{ id: string; uid: string }>("/patients", { ...form, age: form.age ? Number(form.age) : null, gender: form.gender || null, address: form.address || null });
              toast(`Registered ${form.name} as ${r.uid}`);
              nav(`/patients/${r.id}`);
            } catch (err) {
              toast(err instanceof Error ? err.message : String(err), "error");
            }
          }}
        >
          <Field label="Full name" className="sm:col-span-6">
            <input className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Mobile" className="sm:col-span-3">
            <input className="input num" required inputMode="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          </Field>
          {matches.length > 0 && (
            <div className="rounded-2xl bg-amber-soft px-4 py-3 text-sm sm:col-span-6">
              <p className="font-semibold text-amber">Already registered on this number</p>
              <ul className="mt-1 space-y-1">
                {matches.map((m) => (
                  <li key={m.id} className="flex items-center justify-between gap-3">
                    <span>
                      <b>{m.name}</b> <span className="num text-muted">{m.uid}</span>
                      {m.age ? ` · ${m.age}y` : ""}
                      {m.today.length > 0 && <span className="text-muted"> · today {m.today.map((a) => a.token).join(", ")}</span>}
                    </span>
                    <Link to={`/patients/${m.id}`} className="btn btn-ghost btn-sm">
                      Open
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs text-muted">Family members can share a number: register only if this is a different person.</p>
            </div>
          )}
          <Field label="Age" className="sm:col-span-1">
            <input className="input num" inputMode="numeric" value={form.age} onChange={(e) => setForm({ ...form, age: e.target.value.replace(/\D/g, "") })} />
          </Field>
          <Field label="Gender" className="sm:col-span-2">
            <select className="input" value={form.gender} onChange={(e) => setForm({ ...form, gender: e.target.value })}>
              <option value="">—</option>
              <option value="male">Male</option>
              <option value="female">Female</option>
              <option value="other">Other</option>
            </select>
          </Field>
          <Field label="Address (optional)" className="sm:col-span-6">
            <input className="input" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          </Field>
          <div className="sm:col-span-6">
            <Toggle checked={form.whatsappOptIn} onChange={(v) => setForm({ ...form, whatsappOptIn: v })} label="Patient agreed to WhatsApp messages" />
          </div>
          <button type="submit" className="btn btn-primary sm:col-span-6">
            Register patient
          </button>
        </form>
      </Sheet>
      {sending && <SendTestsSheet patient={sending} onClose={() => setSending(null)} onDone={() => setSending(null)} />}
    </>
  );
}

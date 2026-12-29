import { DEPARTMENTS, DEPARTMENT_KEYS, PERMISSIONS, STAFF_TYPES, STAFF_TYPE_DEPARTMENTS, displayMobile, type Department, type Permission, type Role } from "@dsp/shared";
import { CalendarX, Copy, Stethoscope, UserPlus } from "@phosphor-icons/react";
import { DoctorFeeAndAccess, DoctorLeaveSheet, DoctorLetterhead, EMPTY_DOCTOR, type DoctorInput } from "../components/DoctorForm";
import { useState } from "react";
import { Empty, Field, PageHead, Sheet, Skeleton, Toggle, useAsync, useDialog, useToast } from "../components/ui";
import { get, patch, post, put } from "../lib/api";
import { useAuth } from "../lib/auth";

type U = { id: string; name: string; username: string; phone: string | null; email: string | null; role: Role; staff_type: string | null; permissions: Permission[]; departments: Department[]; active: boolean; must_change_password: boolean; last_login_at: string | null; doctor: DoctorInput | null };
type Data = { users: U[]; presets: Record<string, Permission[]>; forbidden: Permission[]; doctorPresets: { consultant: Permission[]; visiting: Permission[] }; doctorForbidden: Permission[] };

const TYPE_LABEL: Record<string, string> = { reception: "Reception", technician: "Technician (X-ray / NCV / EEG)", nurse: "Nurse / day-care", lab: "Lab / pathology", physio: "Physiotherapist", pharmacy: "Pharmacy" };

export default function Staff() {
  const { user, can } = useAuth();
  const toast = useToast();
  const d = useAsync(() => get<Data>("/staff"), []);
  const [editing, setEditing] = useState<U | "new" | null>(null);
  const [secret, setSecret] = useState<{ name: string; username: string; password: string } | null>(null);
  const [myProfile, setMyProfile] = useState(false);
  const [leaveFor, setLeaveFor] = useState<{ id: string; name: string } | null>(null);

  return (
    <>
      <PageHead
        title="Staff"
        sub={user?.role === "admin" ? "Create accounts for doctors and staff and choose what each person can do." : "Create staff accounts and choose what each person can do."}
        actions={
          <>
            {user?.isDoctor && (
              <button type="button" className="btn btn-ghost" onClick={() => setMyProfile(true)}>
                <Stethoscope size={18} /> My prescription letterhead
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={() => setEditing("new")}>
              <UserPlus size={18} /> Add person
            </button>
          </>
        }
      />
      {!d.data ? (
        <Skeleton className="h-64" />
      ) : d.data.users.length === 0 ? (
        <Empty title="No accounts" />
      ) : (
        <ul className="card divide-y divide-rule">
          {d.data.users.map((u) => {
            const manageable = u.id !== user?.id && (user?.role === "admin" || u.role === "staff");
            return (
              <li key={u.id} className={`flex flex-wrap items-center justify-between gap-3 px-5 py-4 ${u.active ? "" : "opacity-55"}`}>
                <div>
                  <p className="font-semibold">
                    {u.name}
                    {u.id === user?.id && <span className="ml-2 text-sm font-normal text-faint">(you)</span>}
                    {u.doctor?.specialityEn && <span className="chip ml-2 bg-sky-soft text-sky">{u.doctor.specialityEn}</span>}
                    {u.doctor?.isPrimary && <span className="chip ml-1 bg-ember-soft text-ember-deep">Clinic doctor</span>}
                  </p>
                  <p className="num text-sm text-muted">
                    <span className="font-semibold text-ink-2">@{u.username}</span> · {u.phone ? `${displayMobile(u.phone)} · ` : ""}{u.role === "staff" ? (TYPE_LABEL[u.staff_type ?? ""] ?? "Staff") : u.role === "admin" ? "Admin" : "Doctor"}
                    {!u.active && " · disabled"}
                    {u.must_change_password && u.active && " · hasn't logged in yet"}
                  </p>
                </div>
                <span className="flex gap-2">
                  {u.doctor && u.active && (user?.role === "admin" || u.id === user?.id) && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLeaveFor({ id: u.id, name: u.name })}>
                      <CalendarX size={16} /> Leave days
                    </button>
                  )}
                  {manageable && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(u)}>
                      Manage
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {editing && d.data && (
        <PersonSheet
          person={editing === "new" ? null : editing}
          data={d.data}
          myRole={user!.role}
          myPerms={user!.permissions}
          onClose={() => setEditing(null)}
          onSaved={(s) => {
            setEditing(null);
            d.reload();
            if (s) setSecret(s);
            else toast("Saved");
          }}
        />
      )}

      <Sheet open={!!secret} onClose={() => setSecret(null)} title="Share these login details">
        {secret && (
          <div>
            <p className="text-muted">Give these to {secret.name}. The password is shown only once and must be changed at first login.</p>
            <dl className="mt-4 space-y-3 rounded-2xl bg-ink p-5 text-paper">
              <div>
                <dt className="text-xs text-paper/60">Portal</dt>
                <dd className="font-semibold">{location.origin}</dd>
              </div>
              <div>
                <dt className="text-xs text-paper/60">Username</dt>
                <dd className="font-mono text-lg font-semibold">{secret.username}</dd>
              </div>
              <div>
                <dt className="text-xs text-paper/60">Temporary password</dt>
                <dd className="num font-mono text-xl tracking-wide">{secret.password}</dd>
              </div>
            </dl>
            <button
              type="button"
              className="btn btn-primary mt-4 w-full"
              onClick={() => {
                navigator.clipboard.writeText(`DSP Neuro Center staff portal\n${location.origin}\nUsername: ${secret.username}\nPassword: ${secret.password}`).then(() => toast("Copied"));
              }}
            >
              <Copy size={18} /> Copy
            </button>
          </div>
        )}
      </Sheet>
      {myProfile && <MyDoctorProfile onClose={() => setMyProfile(false)} />}
      {leaveFor && <DoctorLeaveSheet doctorId={leaveFor.id} doctorName={leaveFor.name} onClose={() => setLeaveFor(null)} />}
      {!can("staff.manage") && null}
    </>
  );
}

function PersonSheet({ person, data, myRole, myPerms, onClose, onSaved }: { person: U | null; data: Data; myRole: Role; myPerms: Permission[]; onClose: () => void; onSaved: (secret?: { name: string; username: string; password: string }) => void }) {
  const dialog = useDialog();
  const toast = useToast();
  const [name, setName] = useState(person?.name ?? "");
  const [phone, setPhone] = useState(person?.phone ? person.phone.replace(/^91/, "") : "");
  const [username, setUsername] = useState(person?.username ?? "");
  const userOk = /^[a-z][a-z0-9._-]{2,29}$/.test(username);
  const [role, setRole] = useState<Role>(person?.role ?? "staff");
  const [staffType, setStaffType] = useState(person?.staff_type ?? "reception");
  const [perms, setPerms] = useState<Permission[]>(person?.permissions ?? data.presets.reception ?? []);
  const [deps, setDeps] = useState<Department[]>(person?.departments?.length ? person.departments : (STAFF_TYPE_DEPARTMENTS[person?.staff_type ?? "reception"] ?? []));
  const [busy, setBusy] = useState(false);
  const [doctor, setDoctor] = useState<DoctorInput>(person?.doctor ?? EMPTY_DOCTOR);
  const [docPerms, setDocPerms] = useState<Permission[]>(person?.role === "doctor" ? person.permissions : data.doctorPresets.visiting);
  const grantable = (Object.keys(PERMISSIONS) as Permission[]).filter((p) => !data.forbidden.includes(p) && myPerms.includes(p));
  const doctorGrantable = (Object.keys(PERMISSIONS) as Permission[]).filter((p) => !data.doctorForbidden.includes(p) && myPerms.includes(p));
  const isDoctor = role === "doctor";
  const editDoctor = myRole === "admin" && isDoctor;

  return (
    <Sheet open onClose={onClose} title={person ? `Manage ${person.name}` : "Add person"} wide>
      <div className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Full name">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Username (used to log in)" hint={username && !userOk ? "3-30 small letters or numbers, starting with a letter. Dot, dash and underscore allowed." : "Small letters, e.g. reception or neeraj"}>
            <input className="input font-mono" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/\s+/g, ""))} />
          </Field>
          <Field label="Mobile (optional)">
            <input className="input num" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
        </div>
        {!person && myRole === "admin" && (
          <div>
            <span className="label">Role</span>
            <div className="grid grid-cols-3 gap-2">
              {(["staff", "doctor", "admin"] as Role[]).map((r) => (
                <button key={r} type="button" onClick={() => setRole(r)} aria-pressed={role === r} className={`btn ${role === r ? "btn-primary" : "btn-ghost"}`}>
                  {r === "staff" ? "Staff" : r === "doctor" ? "Doctor" : "Admin"}
                </button>
              ))}
            </div>
            {role !== "staff" && <p className="mt-2 text-sm text-muted">{role === "doctor" ? "A doctor gets their own queue and prescription pad. You choose their rights, fee and what they see below." : "Admins have full access, including WhatsApp setup and the audit log."}</p>}
          </div>
        )}
        {role === "staff" && (
          <>
            <Field label="Job">
              <select
                className="input"
                value={staffType}
                onChange={(e) => {
                  setStaffType(e.target.value);
                  setPerms((data.presets[e.target.value] ?? []).filter((p) => grantable.includes(p)));
                  setDeps(STAFF_TYPE_DEPARTMENTS[e.target.value] ?? []);
                }}
              >
                {STAFF_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {TYPE_LABEL[t]}
                  </option>
                ))}
              </select>
            </Field>
            <div>
              <span className="label">Gets patients from (shows up in their “My tasks”)</span>
              <div className="flex flex-wrap gap-1.5">
                {DEPARTMENT_KEYS.filter((d) => d !== "consult").map((d) => {
                  const on = deps.includes(d);
                  return (
                    <button key={d} type="button" aria-pressed={on} onClick={() => setDeps(on ? deps.filter((x) => x !== d) : [...deps, d])} className={`btn btn-sm ${on ? "btn-primary" : "btn-ghost"}`}>
                      {DEPARTMENTS[d].en}
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <span className="label">What this person can do</span>
              <div className="divide-y divide-rule rounded-xl bg-paper-2 px-4">
                {grantable.map((p) => (
                  <Toggle key={p} checked={perms.includes(p)} onChange={(v) => setPerms(v ? [...perms, p] : perms.filter((x) => x !== p))} label={PERMISSIONS[p]} />
                ))}
              </div>
              <p className="mt-2 text-xs text-faint">Staff can never write diagnosis or prescriptions, manage accounts or change settings.</p>
            </div>
          </>
        )}
        {editDoctor && (
          <>
            <div className="border-t border-rule pt-5">
              <div className="mb-4 rounded-2xl bg-paper-2 px-3">
                <Toggle checked={Boolean(doctor.isPrimary)} onChange={(v) => setDoctor({ ...doctor, isPrimary: v })} label="Clinic's main doctor" hint="General OPD and visits not booked with a particular doctor go to this doctor by default." />
              </div>
              <p className="mb-3 font-semibold">Prescription letterhead</p>
              <DoctorLetterhead d={doctor} set={setDoctor} />
            </div>
            <div className="border-t border-rule pt-5">
              <DoctorFeeAndAccess d={doctor} set={setDoctor} />
            </div>
          </>
        )}
        {isDoctor && myRole === "admin" && (
          <div className="border-t border-rule pt-5">
            <span className="label">What this doctor can do</span>
            <div className="mb-2 flex flex-wrap gap-2">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDocPerms(data.doctorPresets.visiting)}>
                Visiting doctor (own patients only)
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDocPerms(data.doctorPresets.consultant)}>
                Full rights (like the clinic doctor)
              </button>
            </div>
            <div className="divide-y divide-rule rounded-xl bg-paper-2 px-4">
              {doctorGrantable.map((p) => (
                <Toggle key={p} checked={docPerms.includes(p) || ["bookings.view", "patients.view", "records.clinical"].includes(p)} onChange={(v) => setDocPerms(v ? [...docPerms, p] : docPerms.filter((x) => x !== p))} label={PERMISSIONS[p]} />
              ))}
            </div>
            <p className="mt-2 text-xs text-faint">Every doctor can see their queue, open the patient file (as allowed above) and write prescriptions. WhatsApp setup and the audit log stay with the admin.</p>
          </div>
        )}
        <div className="flex flex-wrap justify-between gap-2 border-t border-rule pt-5">
          {person ? (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={async () => {
                  if (!(await dialog.confirm({ title: `Reset ${person.name}'s password?`, body: "They will be logged out on every device and get a new temporary password.", confirm: "Reset password", danger: true }))) return;
                  const r = await post<{ temporaryPassword: string }>(`/staff/${person.id}/reset-password`);
                  onSaved({ name: person.name, username: person.username, password: r.temporaryPassword });
                }}
              >
                Reset password
              </button>
              <button
                type="button"
                className={`btn btn-sm ${person.active ? "btn-danger" : "btn-ghost"}`}
                onClick={async () => {
                  await patch(`/staff/${person.id}`, { active: !person.active });
                  onSaved();
                }}
              >
                {person.active ? "Disable account" : "Enable account"}
              </button>
            </div>
          ) : (
            <span />
          )}
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || name.trim().length < 2 || !userOk || (phone.trim() !== "" && phone.replace(/\D/g, "").length < 10)}
            onClick={async () => {
              setBusy(true);
              try {
                if (person) {
                  await patch(`/staff/${person.id}`, {
                    name,
                    username,
                    phone: phone.trim() || null,
                    ...(person.role === "staff" ? { staffType, permissions: perms, departments: deps } : {}),
                    ...(person.role === "doctor" ? { permissions: docPerms } : {}),
                    ...(editDoctor ? { doctor } : {}),
                  });
                  onSaved();
                } else {
                  const r = await post<{ temporaryPassword: string }>("/staff", { name, username, phone: phone.trim() || null, role, staffType: role === "staff" ? staffType : null, permissions: role === "staff" ? perms : role === "doctor" ? docPerms : undefined, departments: role === "staff" ? deps : undefined, doctor: role === "doctor" ? doctor : undefined });
                  onSaved({ name, username, password: r.temporaryPassword });
                }
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e), "error");
              } finally {
                setBusy(false);
              }
            }}
          >
            {person ? "Save" : "Create account"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

function MyDoctorProfile({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const cur = useAsync(() => get<{ doctor: DoctorInput | null }>("/auth/doctor-profile"), []);
  const [d, setD] = useState<DoctorInput | null>(null);
  const v = d ?? cur.data?.doctor ?? null;
  return (
    <Sheet open onClose={onClose} title="My prescription letterhead" wide>
      {!cur.data ? (
        <Skeleton className="h-60" />
      ) : (
        <div className="space-y-5">
          <p className="text-sm text-muted">This is what prints in the doctor block of your prescriptions. Clinic name, address, phone and timings come from Settings.</p>
          <DoctorLetterhead d={v ?? EMPTY_DOCTOR} set={setD} />
          <button
            type="button"
            className="btn btn-primary w-full"
            onClick={async () => {
              try {
                await put("/auth/doctor-profile", v ?? EMPTY_DOCTOR);
                toast("Letterhead saved");
                onClose();
              } catch (e) {
                toast(e instanceof Error ? e.message : String(e), "error");
              }
            }}
          >
            Save
          </button>
        </div>
      )}
    </Sheet>
  );
}

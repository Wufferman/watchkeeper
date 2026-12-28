import { useEffect, useState } from "react";
import { logoOf, useBranding } from "../brand.js";
import { api } from "../api.js";
import { Link } from "../router.js";
import { StatusPill, useSubmit } from "../ui.js";

type Target = { id: string; number: number; title: string; status: string };

/** Where the link in an alert lands. Opening it only shows the incident: mail scanners open links too. */
export function AckPage({ token, signedIn }: { token: string; signedIn: boolean }) {
  const brand = useBranding();
  const [inc, setInc] = useState<Target | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const s = useSubmit();
  useEffect(() => {
    api
      .get<Target>(`/api/ack/${token}`)
      .then(setInc)
      .catch((e: Error) => setErr(e.message));
  }, [token]);
  return (
    <div className="center">
      <div className="card">
        <div className="brand">
          <img src={logoOf(brand)} alt="" />
          {brand.name}
        </div>
        {err && <div className="form-error">{err}</div>}
        {inc && (
          <>
            <h2>
              #{inc.number} {inc.title}
            </h2>
            <p>
              <StatusPill status={done ? "acknowledged" : inc.status} />
            </p>
            {done ? (
              <p>Acknowledged. Escalation has stopped; you are on it.</p>
            ) : inc.status === "open" ? (
              <>
                {s.general && <div className="form-error">{s.general}</div>}
                <button
                  className="btn primary"
                  style={{ width: "100%", justifyContent: "center", padding: 12, fontSize: 15 }}
                  disabled={s.busy}
                  onClick={() =>
                    void s
                      .run(() => api.post<Target>(`/api/ack/${token}`))
                      .then((r) => r && (setInc(r), setDone(true)))
                  }
                >
                  I'm on it: acknowledge
                </button>
              </>
            ) : (
              <p className="muted">
                Someone has {inc.status === "resolved" ? "resolved" : "acknowledged"} it already.
              </p>
            )}
            <p className="small" style={{ marginTop: 16 }}>
              {signedIn ? (
                <Link to={`/incidents/${inc.id}`}>Open the incident</Link>
              ) : (
                <Link to="/">Sign in to see the incident</Link>
              )}
            </p>
          </>
        )}
      </div>
    </div>
  );
}

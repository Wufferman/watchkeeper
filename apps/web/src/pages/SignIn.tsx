import { useState } from "react";
import { api } from "../api.js";
import type { Session } from "../types.js";
import { logoOf, useBranding } from "../brand.js";
import { Field, useSubmit } from "../ui.js";

/** Sign-in, or creating the first administrator. */
export function SignIn({ session, onDone }: { session: Session; onDone: () => void }) {
  const setup = session.setupNeeded;
  const brand = useBranding();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const s = useSubmit();
  const error = new URLSearchParams(window.location.search).get("error");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      (await s.run(() =>
        api.post(
          setup ? "/api/setup" : "/api/login",
          setup ? { name, email, password } : { email, password },
        ),
      )) !== undefined
    )
      onDone();
  };
  return (
    <div className="center">
      <form className="card" onSubmit={(e) => void submit(e)}>
        <div className="brand">
          <img src={logoOf(brand)} alt="" />
          {brand.name}
        </div>
        {brand.tagline && <p className="tagline muted small">{brand.tagline}</p>}
        <h2>{setup ? "Create the administrator account" : "Sign in"}</h2>
        {setup && (
          <p className="muted small">
            This is a new installation of {brand.name}. The first account administers it.
          </p>
        )}
        {(s.general || error) && <div className="form-error">{s.general ?? error}</div>}
        {session.sso && !setup && (
          <>
            <a
              className="btn primary"
              style={{ width: "100%", justifyContent: "center" }}
              href={session.sso.start}
            >
              Sign in with {session.sso.name}
            </a>
            <p className="faint small" style={{ textAlign: "center" }}>
              or with a password
            </p>
          </>
        )}
        {setup && (
          <Field label="Your name">
            <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
          </Field>
        )}
        <Field label="Email" error={s.field("email")}>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="username"
            autoFocus={!setup}
          />
        </Field>
        <Field
          label="Password"
          hint={setup ? "At least 10 characters." : undefined}
          error={s.field("password")}
        >
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={setup ? 10 : 1}
            autoComplete={setup ? "new-password" : "current-password"}
          />
        </Field>
        <button
          className={`btn ${session.sso && !setup ? "" : "primary"}`}
          style={{ width: "100%", justifyContent: "center" }}
          disabled={s.busy}
        >
          {setup ? "Create and sign in" : "Sign in"}
        </button>
        {!brand.hidePoweredBy && brand.name !== "Watchkeeper" && (
          <p className="powered faint small">Powered by Watchkeeper</p>
        )}
      </form>
    </div>
  );
}

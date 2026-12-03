"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { LoginCard, LoginHeading, LoginShell, LOGIN_FIELD, LOGIN_LABEL, LOGIN_LINK } from "@/components/LoginShell";
import { TotpEnroll } from "@/components/security/TotpEnroll";

type GateState = "checking" | "ok" | "verify" | "enroll";

// Two-factor sign-in, the screen half (block 093 is the database half: without
// the code the database itself answers "no access", so this screen is about
// telling the person what to do, not about keeping data away).
//
// After the password: someone who has connected an authenticator app types
// its 6-digit code; someone whose role requires it and who has not connected
// one yet is walked through connecting it. Everyone else passes straight on.
export function useMfaGate(userId: string | null, enabled: boolean) {
  const [state, setState] = useState<GateState>("checking");
  const [factorId, setFactorId] = useState<string | null>(null);

  const check = useCallback(async () => {
    const supabase = createClient();
    const [status, factors] = await Promise.all([
      supabase.schema("crm").rpc("my_mfa_status"),
      supabase.auth.mfa.listFactors(),
    ]);
    // A database without block 093: nobody needs a code yet.
    if (status.error) {
      setState("ok");
      return;
    }
    const st = (status.data ?? {}) as { ok?: boolean; required?: boolean };
    if (st.ok) {
      setState("ok");
      return;
    }
    const verified = factors.data?.totp?.find((f) => f.status === "verified") ?? null;
    setFactorId(verified?.id ?? null);
    setState(verified ? "verify" : "enroll");
  }, []);

  useEffect(() => {
    if (!enabled || !userId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset while the new user's state loads
    setState("checking");
    void check();
  }, [enabled, userId, check]);

  return { state, factorId };
}

export function MfaScreen({ state, factorId }: { state: "verify" | "enroll"; factorId: string | null }) {
  const { t } = useLocale();
  const s = t.security;
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A full reload after the code: every screen and the settings were first
  // read without it (and got nothing), so they must be read again.
  const passed = () => window.location.replace(window.location.href);

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factorId) return;
    setBusy(true);
    setError(null);
    const { error: verifyError } = await createClient().auth.mfa.challengeAndVerify({
      factorId,
      code: code.replace(/\s/g, ""),
    });
    setBusy(false);
    if (verifyError) {
      setError(s.wrongCode);
      setCode("");
      return;
    }
    passed();
  };

  const logout = async () => {
    await createClient().auth.signOut();
    router.push("/login");
    router.refresh();
  };

  return (
    <LoginShell>
      <LoginCard onSubmit={verify}>
        <LoginHeading
          title={state === "verify" ? s.gateTitle : s.enrollTitle}
          subtitle={state === "verify" ? s.gateHint : s.enrollRequired}
        />
        {state === "verify" ? (
          <>
            <label className="flex flex-col gap-1.5">
              <span className={LOGIN_LABEL}>{s.code}</span>
              <input
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
                required
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/[^\d\s]/g, ""))}
                className={`${LOGIN_FIELD} tracking-[0.4em]`}
                placeholder="123456"
              />
            </label>
            {error && (
              <p role="alert" className="text-sm text-red-600">
                {error}
              </p>
            )}
            <button type="submit" disabled={busy || code.replace(/\s/g, "").length < 6} className="btn btn-yellow btn-lg mt-1">
              {busy ? s.verifying : s.verify}
            </button>
            <p className="text-xs leading-relaxed text-slate-500">{s.lostPhone}</p>
          </>
        ) : (
          <div className="text-slate-800">
            <TotpEnroll onDone={passed} fieldClass={LOGIN_FIELD} labelClass={LOGIN_LABEL} />
          </div>
        )}
        <button type="button" onClick={() => void logout()} className={LOGIN_LINK}>
          ← {s.logout}
        </button>
      </LoginCard>
    </LoginShell>
  );
}

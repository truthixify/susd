import { useEffect, useId, useState, useRef, type ReactNode } from "react";
import { Check, Copy, ExternalLink, Clock3 } from "lucide-react";
import { ApiError, type Config } from "../api";
import { duration } from "../format";
export function CopyButton({
  text,
  label = "Copy",
}: {
  text: string;
  label?: string;
}) {
  const [state, set] = useState(label);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className="copy"
      aria-label={state === label ? label : state}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          set("Copied");
        } catch {
          set("Select to copy");
        }
        clearTimeout(timer.current);
        timer.current = setTimeout(() => set(label), 1800);
      }}
    >
      {state === "Copied" ? <Check /> : <Copy />}
      <span aria-live="polite">{state}</span>
    </button>
  );
}
export function Code({ label, value }: { label: string; value: string }) {
  return (
    <div className="code">
      <div>
        <span>{label}</span>
        <CopyButton text={value} label={"Copy " + label} />
      </div>
      <pre tabIndex={0}>{value}</pre>
    </div>
  );
}
export function External({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children} <ExternalLink size={13} />
    </a>
  );
}
export function GuardFields({ config }: { config: Config | null }) {
  const id = useId(),
    frame = useRef<HTMLIFrameElement>(null),
    [token, set] = useState("");
  useEffect(() => {
    function receive(e: MessageEvent) {
      if (
        e.origin === location.origin &&
        e.source === frame.current?.contentWindow &&
        typeof e.data?.turnstileToken === "string"
      )
        set(e.data.turnstileToken);
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);
  return (
    <>
      {config?.accessCodeRequired && (
        <label htmlFor={id}>
          Builder access code
          <input
            id={id}
            name="accessCode"
            type="password"
            required
            autoComplete="off"
          />
        </label>
      )}
      {config?.turnstileSiteKey && (
        <>
          <iframe
            ref={frame}
            title="Verification challenge"
            src="/challenge.html"
          />
          <input type="hidden" name="turnstileToken" value={token} />
        </>
      )}
    </>
  );
}
export function Feedback({ error }: { error: Error | null }) {
  const [now, set] = useState(Date.now());
  const until = error instanceof ApiError ? error.nextAllowedAt : undefined;
  useEffect(() => {
    if (!until) return;
    set(Date.now());
    const t = setInterval(() => set(Date.now()), 1000);
    return () => clearInterval(t);
  }, [until]);
  if (!error) return null;
  return (
    <div role="alert" className={until ? "notice cooldown" : "notice error"}>
      {until ? (
        <>
          <Clock3 size={16} />{" "}
          {now < until
            ? "Next request in " + duration((until - now) / 1000)
            : "Cooldown complete. You can try again."}
        </>
      ) : error instanceof ApiError && error.status === 503 ? (
        "Treasury paused · " + error.message
      ) : (
        error.message
      )}
    </div>
  );
}
export function useAction() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<Error | null>(null);
  const lock = useRef(false);
  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e : new Error("Request failed"));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}

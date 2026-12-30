import { Moon, Sun } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, api } from "../../lib/api";
import type { ThemeMode } from "../../lib/theme";
import { sanitizeNextPath } from "../../lib/utils";
import type { AuthSession } from "../../types";
import { Button } from "../ui/Button";
import { Input, Label } from "../ui/Input";
import { LookoutMascot, type LookoutHandle, type LookoutMood } from "../ui/LookoutMascot";
import { PasswordInput } from "../ui/PasswordInput";
import { SatchelLogo } from "../ui/SatchelLogo";
import { InlineAlert } from "../ui/StateBlock";

interface LoginViewProps {
  nextParam: string | null;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onSuccess: (session: AuthSession, redirectTo: string) => void;
}

export function LoginView({ nextParam, theme, onToggleTheme, onSuccess }: LoginViewProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [succeeded, setSucceeded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moodOverride, setMoodOverride] = useState<LookoutMood | null>(null);

  const cardRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const passwordWrapRef = useRef<HTMLDivElement>(null);
  const lookoutRef = useRef<LookoutHandle>(null);
  const moodTimerRef = useRef<number>(0);
  const redirectTimerRef = useRef<number>(0);

  const safeRedirect = sanitizeNextPath(nextParam);

  useEffect(() => {
    return () => {
      window.clearTimeout(moodTimerRef.current);
      window.clearTimeout(redirectTimerRef.current);
    };
  }, []);

  const flashMood = (mood: LookoutMood, ms = 1800) => {
    window.clearTimeout(moodTimerRef.current);
    setMoodOverride(mood);
    moodTimerRef.current = window.setTimeout(() => {
      setMoodOverride(null);
    }, ms);
  };

  const handleTogglePassword = () => {
    setShowPassword((prev) => !prev);
    const btn = passwordWrapRef.current?.querySelector<HTMLButtonElement>(
      '[data-lookout="reveal"]',
    );
    if (btn) {
      const r = btn.getBoundingClientRect();
      lookoutRef.current?.peek({ x: r.left + r.width / 2, y: r.top + r.height / 2 }, 1400);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting || succeeded) return;

    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setError("Enter your username or email and password.");
      flashMood("sad");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const session = await api.login(trimmedUser, password);
      setSucceeded(true);
      setMoodOverride("happy");
      redirectTimerRef.current = window.setTimeout(() => {
        onSuccess(session, safeRedirect);
      }, 450);
    } catch (err) {
      flashMood("sad");
      if (err instanceof ApiError) {
        if (err.status === 401) {
          setError("Invalid username/email or password.");
        } else if (err.status === 429) {
          setError("Too many sign-in attempts. Please wait and try again.");
        } else {
          setError(err.message);
        }
      } else {
        setError("Unable to connect to the server.");
      }
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-dvh w-full flex-col bg-[var(--bg)] text-[var(--fg)]">
      <div className="flex justify-end p-4">
        <Button
          variant="ghost"
          size="icon"
          aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          title={theme === "dark" ? "Light mode" : "Dark mode"}
          onClick={onToggleTheme}
        >
          {theme === "dark" ? (
            <Sun className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Moon className="h-4 w-4" aria-hidden="true" />
          )}
        </Button>
      </div>

      <main className="flex flex-1 items-center justify-center px-6 pb-12">
        <div
          ref={cardRef}
          className="grid w-full max-w-3xl overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-popover)] view-enter md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
        >
          <div className="flex flex-col items-center justify-center gap-6 border-b border-[var(--border)] bg-[var(--surface-elevated)]/60 px-8 py-10 md:border-r md:border-b-0 md:py-12">
            <LookoutMascot
              ref={lookoutRef}
              cardRef={cardRef}
              formRef={formRef}
              moodOverride={moodOverride}
              size={176}
            />
            <p className="max-w-[22ch] text-center text-sm text-pretty text-[var(--fg-muted)]">
              I read along as you type. I won&apos;t look at your password.
            </p>
          </div>

          <form
            ref={formRef}
            onSubmit={handleSubmit}
            className="flex flex-col justify-center gap-5 px-8 py-10"
            noValidate
          >
            <div className="flex items-center gap-3">
              <SatchelLogo size={36} />
              <div>
                <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--fg)]">
                  satchel
                </h1>
                <p className="text-sm text-[var(--fg-muted)]">
                  Sign in to continue to your Satchel workspace.
                </p>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="login-username">Username or email</Label>
              <Input
                id="login-username"
                name="username"
                type="text"
                autoComplete="username"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="next"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={submitting || succeeded}
                hasError={Boolean(error)}
                placeholder="username or name@company.com"
                className="h-11 text-base sm:h-11 md:text-sm"
              />
            </div>

            <div ref={passwordWrapRef} className="space-y-1.5">
              <Label htmlFor="login-password">Password</Label>
              <PasswordInput
                id="login-password"
                name="password"
                autoComplete="current-password"
                enterKeyHint="done"
                required
                show={showPassword}
                onToggleShow={handleTogglePassword}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting || succeeded}
                hasError={Boolean(error)}
                className="h-11 sm:h-11 md:text-sm"
              />
            </div>

            {error && <InlineAlert>{error}</InlineAlert>}

            <Button
              type="submit"
              variant="primary"
              size="lg"
              disabled={submitting || succeeded}
              className="w-full"
            >
              {succeeded ? "Signed in. Redirecting…" : submitting ? "Signing in…" : "Sign in"}
            </Button>

            <p aria-live="polite" className="sr-only">
              {succeeded ? "Signed in. Redirecting to your Satchel workspace." : ""}
            </p>
          </form>
        </div>
      </main>
    </div>
  );
}

import { Moon, Sun } from "lucide-react";
import { useState, type FormEvent } from "react";
import { ApiError, api } from "../../lib/api";
import type { ThemeMode } from "../../lib/theme";
import { sanitizeNextPath } from "../../lib/utils";
import type { AuthSession } from "../../types";
import { SatchelLogo } from "../ui/SatchelLogo";
import { Button } from "../ui/Button";
import { Input, Label } from "../ui/Input";
import { PasswordInput } from "../ui/PasswordInput";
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
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const safeRedirect = sanitizeNextPath(nextParam);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setError("Enter your username or email and password.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const session = await api.login(trimmedUser, password);
      onSuccess(session, safeRedirect);
    } catch (err) {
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
    } finally {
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

      <main className="flex flex-1 items-center justify-center px-4 pb-12">
        <div className="w-full max-w-sm rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-8 shadow-[var(--shadow-popover)] view-enter">
          <div className="flex items-center gap-3 mb-6">
            <SatchelLogo size={36} />
            <div>
              <h1 className="text-xl font-semibold tracking-[-0.02em] text-[var(--fg)]">
                satchel
              </h1>
              <p className="text-sm text-[var(--fg-muted)]">Sign in to access your workspace.</p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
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
                autoFocus
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={submitting}
                hasError={Boolean(error)}
                placeholder="username or name@company.com"
                className="text-base sm:text-sm"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="login-password">Password</Label>
              <PasswordInput
                id="login-password"
                name="password"
                autoComplete="current-password"
                enterKeyHint="done"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting}
                hasError={Boolean(error)}
              />
            </div>

            {error && <InlineAlert>{error}</InlineAlert>}

            <Button type="submit" variant="primary" size="lg" disabled={submitting} className="w-full">
              {submitting ? "Signing in..." : "Sign In"}
            </Button>
          </form>
        </div>
      </main>
    </div>
  );
}

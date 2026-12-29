import { AlertCircle, Eye, EyeOff, Moon, Sun } from "lucide-react";
import { useState, type FormEvent } from "react";
import { ApiError, api } from "../../lib/api";
import type { ThemeMode } from "../../lib/theme";
import { sanitizeNextPath } from "../../lib/utils";
import type { AuthSession } from "../../types";
import { Button } from "../ui/Button";
import { Input, Label } from "../ui/Input";
import { SatchelLogo } from "../ui/SatchelLogo";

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
  const [error, setError] = useState<string | null>(null);

  const safeRedirect = sanitizeNextPath(nextParam);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setError("Masukkan nama pengguna dan kata sandi.");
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
          setError("Nama pengguna atau kata sandi salah.");
        } else if (err.status === 429) {
          setError("Terlalu banyak percobaan masuk. Coba lagi beberapa saat.");
        } else {
          setError(err.message);
        }
      } else {
        setError("Tidak dapat terhubung ke server.");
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
          aria-label={theme === "dark" ? "Ganti ke mode terang" : "Ganti ke mode gelap"}
          title={theme === "dark" ? "Mode terang" : "Mode gelap"}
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
              <p className="text-sm text-[var(--fg-muted)]">Masuk untuk mengakses file Anda.</p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div className="space-y-1.5">
              <Label htmlFor="login-username">Nama pengguna</Label>
              <Input
                id="login-username"
                name="username"
                type="text"
                autoComplete="username"
                autoFocus
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={submitting}
                hasError={Boolean(error)}
                placeholder="username"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="login-password">Kata sandi</Label>
              <div className="relative">
                <Input
                  id="login-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={submitting}
                  hasError={Boolean(error)}
                  className="pr-11"
                />
                <button
                  type="button"
                  aria-label={showPassword ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-0 top-0 inline-flex h-full w-11 items-center justify-center rounded-r-lg text-[var(--fg-muted)] hover:text-[var(--fg)]"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-2.5 text-sm text-[var(--danger-soft-fg)]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            <Button type="submit" variant="primary" size="lg" disabled={submitting} className="w-full">
              {submitting ? "Memproses..." : "Masuk"}
            </Button>
          </form>
        </div>
      </main>
    </div>
  );
}

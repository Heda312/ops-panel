import { useState, type FormEvent } from "react";
import { Box, Lock, ShieldCheck } from "lucide-react";
import { api } from "../lib/api";
import type { User } from "../lib/types";
import { VoxelButton } from "../components/VoxelButton";
import { VoxelCard } from "../components/VoxelCard";
import { VoxelServerSvg } from "../components/VoxelServerSvg";

interface LoginProps {
  onSuccess: (user: User) => void;
}

export function Login({ onSuccess }: LoginProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const user = await api.login(username.trim(), password);
      onSuccess(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[100dvh] voxel-canvas-bg flex items-center justify-center p-4">
      <div className="w-full max-w-md voxel-enter">
        <VoxelCard padded={false} className="p-6 sm:p-8 space-y-6">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-voxel-green-deep bg-voxel-green-tint px-2.5 py-1 rounded-badge border border-[#B8E8CB]">
                <Box className="w-3.5 h-3.5" />
                Ops Panel
              </div>
              <h1 className="text-2xl font-extrabold text-ink">Command Center</h1>
              <p className="text-sm text-ink-secondary">
                Sign in with your owner credentials to manage services, tasks, and Hermes access.
              </p>
            </div>
            <VoxelServerSvg healthy className="w-20 h-20 shrink-0 hidden sm:block" />
          </div>

          {error && (
            <div
              role="alert"
              className="p-3 rounded-control bg-lava-coral-tint border border-[#F6BEB1] text-sm font-semibold text-[#B83D22]"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="login-username" className="block text-sm font-bold text-ink">
                Username
              </label>
              <input
                id="login-username"
                type="text"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="voxel-input"
                placeholder="Enter username"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="login-password" className="block text-sm font-bold text-ink">
                Password
              </label>
              <input
                id="login-password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="voxel-input"
                placeholder="Enter your password"
              />
            </div>

            <VoxelButton
              type="submit"
              variant="primary"
              size="lg"
              disabled={submitting}
              className="w-full"
            >
              <Lock className="w-4 h-4" />
              {submitting ? "Verifying..." : "Sign In"}
            </VoxelButton>
          </form>

          <div className="pt-3 border-t border-border-voxel flex items-center gap-2 text-xs text-ink-secondary">
            <ShieldCheck className="w-4 h-4 text-voxel-green shrink-0" />
            <span>Protected with Argon2id hashing, HttpOnly cookie, and login rate limiting.</span>
          </div>
        </VoxelCard>
      </div>
    </div>
  );
}

import { api, errorText } from "../lib/api";
import type { Connection } from "../lib/types";
import { sshSecretKey, tunnelOn, unknownHostKey, type SshSecret } from "../lib/workspace";
import type { Services } from "./services";

/**
 * The SSH password or key passphrase to start with: the saved one, or, for a
 * password that isn't saved, asked for. Null when the user cancels.
 */
export async function initialSshSecret(c: Connection, services: Services, typed?: string | null): Promise<string | null> {
  if (!tunnelOn(c)) return "";
  if (typed != null) return typed;
  const ssh = c.ssh!;
  if (ssh.savePassword) {
    const saved = await api.secretGet(sshSecretKey(c.id)).catch(() => null);
    if (saved != null || ssh.auth === "key") return saved ?? "";
  } else if (ssh.auth === "key") {
    // Most keys have no passphrase; ask only if the key turns out to need one.
    return "";
  }
  return services.prompt({
    title: `SSH sign-in to ${ssh.host}`,
    label: `SSH password for ${ssh.user || "this user"}`,
    password: true,
    confirmLabel: "Connect",
  });
}

/**
 * Runs `attempt` and handles what an SSH tunnel can ask on the way: accepting
 * an unknown host key (shown with its fingerprint), and a key's passphrase.
 * Resolves to null when the user cancels one of those.
 */
export async function withSshPrompts<T>(
  c: Connection,
  services: Services,
  secret: string,
  attempt: (ssh: SshSecret) => Promise<T>,
): Promise<T | null> {
  const ssh: SshSecret = { secret, trust: null };
  for (let round = 0; round < 3; round++) {
    try {
      return await attempt(ssh);
    } catch (e) {
      const text = errorText(e);
      const fingerprint = tunnelOn(c) ? unknownHostKey(text) : null;
      if (fingerprint && !ssh.trust) {
        const host = c.ssh!.host.trim();
        const port = c.ssh!.port || 22;
        const ok = await services.confirm({
          title: `Trust the SSH server ${host}?`,
          body: (
            <>
              <p>
                This is the first connection to <b>{port === 22 ? host : `${host}:${port}`}</b> from this computer. Its host key
                fingerprint is:
              </p>
              <p className="ssh-fingerprint">{fingerprint}</p>
              <p>
                Compare it with the one the server's administrator gives you (<code>ssh-keygen -lf</code> on the server). Once
                trusted, it's saved to your <code>known_hosts</code> and checked on every connection.
              </p>
            </>
          ),
          confirmLabel: "Trust and connect",
          appearance: "warning",
        });
        if (!ok) return null;
        ssh.trust = fingerprint;
        continue;
      }
      if (tunnelOn(c) && /protected by a passphrase/i.test(text) && !ssh.secret) {
        const typed = await services.prompt({
          title: "SSH key passphrase",
          label: `Passphrase for ${c.ssh!.keyFile.split(/[\\/]/).pop() || "the key"}`,
          password: true,
          confirmLabel: "Connect",
        });
        if (typed === null) return null;
        ssh.secret = typed;
        continue;
      }
      throw e;
    }
  }
  return attempt(ssh);
}

import { api, errorText } from "../lib/api";
import type { Connection } from "../lib/types";
import { sshSecretKey, tunnelOn, unknownHostKey, type SshSecret } from "../lib/workspace";
import type { Services } from "./services";
import { t, tx } from "../lib/i18n";

/**
 * The SSH password or key passphrase to start with: the saved one, or, for a
 * password that isn't saved, asked for. Null when the user cancels.
 */
export async function initialSshSecret(c: Connection, services: Services, typed?: string | null): Promise<string | null> {
  if (!tunnelOn(c)) return "";
  if (typed != null) return typed;
  const ssh = c.ssh!;
  if (ssh.auth === "agent") return "";
  if (ssh.savePassword) {
    const saved = await api.secretGet(sshSecretKey(c.id)).catch(() => null);
    if (saved != null || ssh.auth === "key") return saved ?? "";
  } else if (ssh.auth === "key") {
    // Most keys have no passphrase; ask only if the key turns out to need one.
    return "";
  }
  return services.prompt({
    title: t("SSH sign-in to {0}", ssh.host),
    label: t("SSH password for {0}", ssh.user || "this user"),
    password: true,
    confirmLabel: t("Connect"),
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
  const ssh: SshSecret = { secret, trust: [] };
  // A jump host and the SSH host can each ask about their key, and a key its passphrase.
  for (let round = 0; round < 4; round++) {
    try {
      return await attempt(ssh);
    } catch (e) {
      const text = errorText(e);
      const unknown = tunnelOn(c) ? unknownHostKey(text) : null;
      if (unknown && !ssh.trust!.includes(unknown.fingerprint)) {
        const { fingerprint } = unknown;
        const shown = unknown.host.replace(/:22$/, "");
        const host = shown.replace(/:\d+$/, "").replace(/^\[(.*)\]$/, "$1");
        const ok = await services.confirm({
          title: t("Trust the SSH server {0}?", host),
          body: (
            <>
              <p>{tx("This is the first connection to {0} from this computer. Its host key fingerprint is:", <b>{shown}</b>)}</p>
              <p className="ssh-fingerprint">{fingerprint}</p>
              <p>
                {tx(
                  "Compare it with the one the server's administrator gives you ({0} on the server). Once trusted, it's saved to your {1} and checked on every connection.",
                  <code>ssh-keygen -lf</code>,
                  <code>known_hosts</code>,
                )}
              </p>
            </>
          ),
          confirmLabel: t("Trust and connect"),
          appearance: "warning",
        });
        if (!ok) return null;
        ssh.trust = [...ssh.trust!, fingerprint];
        continue;
      }
      if (tunnelOn(c) && c.ssh!.auth === "key" && /protected by a passphrase/i.test(text) && !ssh.secret) {
        const typed = await services.prompt({
          title: t("SSH key passphrase"),
          label: t("Passphrase for {0}", c.ssh!.keyFile.split(/[\\/]/).pop() || "the key"),
          password: true,
          confirmLabel: t("Connect"),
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

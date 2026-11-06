import { FolderOpen } from "lucide-react";
import { Button } from "./ui/Button";
import { Segmented, TextField, Toggle } from "./ui/Field";
import type { Connection, SshSettings } from "../lib/types";

type CertField = "sslCa" | "sslCert" | "sslKey";

const isBundle = (path: string) => /\.(p12|pfx)$/i.test(path.trim());

/** The connection dialog's "SSH tunnel" section. */
export function SshSection({
  ssh,
  isNew,
  secret,
  onChange,
  onSecret,
  onBrowse,
}: {
  ssh: SshSettings;
  isNew: boolean;
  /** The typed password or passphrase; null while untouched. */
  secret: string | null;
  onChange: (patch: Partial<SshSettings>) => void;
  onSecret: (value: string) => void;
  onBrowse: () => void;
}) {
  const savedHint = !isNew && ssh.savePassword && secret === null ? "Saved — leave empty to keep" : "";
  return (
    <>
      <Toggle
        checked={ssh.enabled}
        onChange={(enabled) => onChange({ enabled })}
        label="Connect through an SSH tunnel"
        description="The database is reached from the SSH server, so its host can be a private address, or localhost for the SSH server itself. Host keys are checked against your known_hosts."
      />
      {ssh.enabled && (
        <>
          <div className="conn-row">
            <TextField
              label="SSH host"
              value={ssh.host}
              mono
              placeholder="bastion.example.com"
              containerClassName="grow"
              onChange={(e) => onChange({ host: e.target.value })}
            />
            <TextField
              label="Port"
              value={String(ssh.port || "")}
              mono
              inputMode="numeric"
              containerClassName="port"
              onChange={(e) => onChange({ port: Number(e.target.value.replace(/\D/g, "")) || 0 })}
            />
          </div>
          <div className="conn-row">
            <TextField
              label="SSH user"
              value={ssh.user}
              autoComplete="off"
              containerClassName="grow"
              onChange={(e) => onChange({ user: e.target.value })}
            />
            <div className="grow field">
              <span className="field-label">Sign in with</span>
              <Segmented
                label="SSH sign-in"
                value={ssh.auth}
                options={[
                  { value: "password", label: "Password" },
                  { value: "key", label: "Key file" },
                ]}
                onChange={(auth) => onChange({ auth })}
              />
            </div>
          </div>
          {ssh.auth === "key" && (
            <div className="conn-row is-end">
              <TextField
                label="Private key"
                value={ssh.keyFile}
                mono
                placeholder={"C:\\Users\\you\\.ssh\\id_ed25519"}
                containerClassName="grow"
                onChange={(e) => onChange({ keyFile: e.target.value })}
              />
              <Button iconBefore={FolderOpen} onClick={onBrowse}>
                Browse…
              </Button>
            </div>
          )}
          <TextField
            label={ssh.auth === "key" ? "Key passphrase" : "SSH password"}
            type="password"
            autoComplete="new-password"
            value={secret ?? ""}
            placeholder={savedHint || (ssh.auth === "key" ? "Only if the key has one" : "")}
            onChange={(e) => onSecret(e.target.value)}
          />
          <Toggle
            checked={ssh.savePassword}
            onChange={(savePassword) => onChange({ savePassword })}
            label={ssh.auth === "key" ? "Remember passphrase" : "Remember SSH password"}
            description="Kept in Windows Credential Manager."
          />
        </>
      )}
    </>
  );
}

/** The connection dialog's "Certificates" section. */
export function TlsSection({
  c,
  onChange,
  pick,
}: {
  c: Connection;
  onChange: (patch: Partial<Connection>) => void;
  pick: (field: CertField) => void;
}) {
  if (c.ssl === "disable")
    return (
      <p className="field-message conn-note">
        Encryption is off for this connection. Choose an encryption mode under Server to use certificates.
      </p>
    );
  const fileRow = (field: CertField, label: string, placeholder: string, helper: string) => (
    <div key={field}>
      <div className="conn-row is-end">
        <TextField
          label={label}
          value={c[field] ?? ""}
          mono
          placeholder={placeholder}
          containerClassName="grow"
          onChange={(e) => onChange({ [field]: e.target.value })}
        />
        <Button iconBefore={FolderOpen} onClick={() => pick(field)}>
          Browse…
        </Button>
      </div>
      <p className="field-message">{helper}</p>
    </div>
  );
  const caHelp =
    c.ssl === "prefer"
      ? "Used from “Require” upwards; “Prefer” encrypts without checking the server."
      : c.ssl === "require"
        ? "The server's certificate must be signed by this CA (its host name isn't checked)."
        : "The server's certificate must be signed by this CA and match the host name.";
  return (
    <>
      {fileRow("sslCa", "CA certificate", "Windows trust store", caHelp)}
      {fileRow(
        "sslCert",
        "Client certificate",
        "None",
        "For servers that ask for one: a PEM certificate with its key below, or a .p12 / .pfx bundle without a password.",
      )}
      {!isBundle(c.sslCert ?? "") &&
        fileRow("sslKey", "Client key", "None", "The certificate's private key as PKCS#8 PEM (BEGIN PRIVATE KEY).")}
    </>
  );
}

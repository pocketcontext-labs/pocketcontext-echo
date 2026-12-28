import { useMemo, useState } from "react";
import { AlertTriangle, Check, Copy, Download, Sparkles, Terminal } from "lucide-react";
import { api, errorMessage } from "./api";
import Help from "./Help";
import { buildExtensionSetupPlan, normalizeSemver, type ExtensionSetupInfo } from "./kit";

interface ExtensionSetupCardProps {
  info?: ExtensionSetupInfo | null;
  origin: string;
}

export default function ExtensionSetupCard({ info, origin }: ExtensionSetupCardProps) {
  const plan = useMemo(
    () =>
      buildExtensionSetupPlan(info, {
        appId: "pocketcontext-echo",
        displayName: "PocketContext Echo",
        sourceName: "WhatsApp Web",
        tokenPrefix: "echo_ing_",
        serverOrigin: origin,
      }),
    [info, origin],
  );

  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadErr, setDownloadErr] = useState("");

  const copyPrompt = () => {
    void navigator.clipboard.writeText(plan.agentPrompt).then(() => {
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 2000);
    });
  };

  const copyCmd = () => {
    if (!plan.terminalCommand) return;
    void navigator.clipboard.writeText(plan.terminalCommand).then(() => {
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 2000);
    });
  };

  const handleServerDownload = async () => {
    setDownloading(true);
    setDownloadErr("");
    try {
      await api.downloadExtensionZip(plan.zipFilename);
    } catch (err) {
      setDownloadErr(errorMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  const canDownloadGithub = Boolean(plan.githubZipUrl);
  const canDownloadEmbedded = Boolean(plan.embeddedAvailable && plan.embeddedDownloadPath);
  const seenNormalized = plan.lastSeenVersion ? `v${normalizeSemver(plan.lastSeenVersion)}` : "";

  return (
    <section className="pc-card p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold m-0 inline-flex items-center">
            Chrome Extension Setup
            <Help topic="autopilot" />
          </h2>
          <p className="text-xs text-[var(--pc-text-muted)] m-0 mt-1">
            Install the pinned Chrome MV3 extension in <code>{plan.installDir}</code> so passive
            capture and opt-in Autopilot stay in sync with this Echo server.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="pc-chip pc-chip--accent" title="Server version">
            {plan.versionLabel}
          </span>
          {seenNormalized && !plan.hasUpdate && (
            <span className="pc-chip pc-chip--neutral" title="Last connected Chrome extension">
              Connected {seenNormalized}
            </span>
          )}
        </div>
      </div>

      {plan.hasUpdate && (
        <div
          role="status"
          className="rounded-lg border border-[var(--pc-warn)]/35 bg-[var(--pc-warn-soft)] px-4 py-3 flex items-start gap-2.5 text-xs text-[var(--pc-warn)]"
        >
          <AlertTriangle size={16} className="shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <div className="font-semibold">
              Update available: extension {seenNormalized} → {plan.versionLabel}
            </div>
            <p className="m-0 leading-relaxed opacity-95">
              Extract the new ZIP into the same folder (<code>{plan.installDir}</code>) and click{" "}
              <strong>Reload (↻)</strong> in <code>chrome://extensions</code>. Your Extension ID,
              Server URL, and Ingest Token stay preserved.
            </p>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <button type="button" className="pc-btn pc-btn--primary" onClick={copyPrompt}>
          {copiedPrompt ? <Check size={15} /> : <Sparkles size={15} />}
          {copiedPrompt ? "Copied Agent Prompt" : "Copy Agent Prompt"}
        </button>

        {canDownloadGithub ? (
          <a
            href={plan.githubZipUrl}
            download={plan.zipFilename}
            target="_blank"
            rel="noopener noreferrer"
            className="pc-btn pc-btn--secondary no-underline"
          >
            <Download size={15} />
            Download .zip
          </a>
        ) : canDownloadEmbedded ? (
          <button
            type="button"
            className="pc-btn pc-btn--secondary"
            disabled={downloading}
            onClick={() => void handleServerDownload()}
          >
            <Download size={15} />
            {downloading ? "Downloading…" : "Download .zip"}
          </button>
        ) : null}

        {canDownloadGithub && canDownloadEmbedded && (
          <button
            type="button"
            disabled={downloading}
            onClick={() => void handleServerDownload()}
            className="text-xs text-[var(--pc-text-muted)] hover:text-[var(--pc-accent)] underline underline-offset-2 bg-transparent border-0 p-0 cursor-pointer"
          >
            {downloading ? "downloading…" : "or download from this server"}
          </button>
        )}
      </div>

      {downloadErr && (
        <p className="text-xs text-[var(--pc-danger)] m-0" role="alert">
          {downloadErr}
        </p>
      )}

      {plan.terminalCommand && (
        <details className="rounded-lg border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)] px-3.5 py-2.5">
          <summary className="cursor-pointer text-xs font-medium text-[var(--pc-text)] flex items-center gap-1.5 select-none">
            <Terminal size={13} className="text-[var(--pc-text-muted)]" aria-hidden="true" />
            Terminal one-liner
          </summary>
          <div className="mt-2.5 space-y-2">
            <pre className="m-0 p-2.5 rounded-md bg-[var(--pc-surface)] border border-[var(--pc-border)] text-[11px] leading-relaxed overflow-x-auto whitespace-pre-wrap break-all">
              <code>{plan.terminalCommand}</code>
            </pre>
            <div className="flex flex-wrap items-center justify-between gap-2">
              {plan.expectedSha256 ? (
                <span className="text-[11px] font-mono text-[var(--pc-text-muted)] break-all">
                  SHA-256: {plan.expectedSha256}
                </span>
              ) : (
                <span />
              )}
              <button
                type="button"
                className="pc-btn pc-btn--secondary pc-btn--sm"
                onClick={copyCmd}
              >
                {copiedCmd ? <Check size={13} /> : <Copy size={13} />}
                {copiedCmd ? "Copied" : "Copy command"}
              </button>
            </div>
          </div>
        </details>
      )}

      <ol className="text-sm text-[var(--pc-text-muted)] space-y-1.5 pl-5 m-0 leading-relaxed">
        <li>
          Paste the <strong>Agent Prompt</strong> into your AI coding assistant (or unpack the{" "}
          <code>.zip</code> into <code>{plan.installDir}</code>).
        </li>
        <li>
          Open <code>chrome://extensions</code>, enable <strong>Developer mode</strong>, and click{" "}
          {plan.hasUpdate ? (
            <>
              <strong>Reload (↻)</strong> on <strong>PocketContext Echo</strong> (or{" "}
              <strong>Load unpacked</strong> → <code>{plan.installDir}</code>).
            </>
          ) : (
            <>
              <strong>Load unpacked</strong> → select <code>{plan.installDir}</code>.
            </>
          )}
        </li>
        <li>
          Open the <strong>PocketContext Echo</strong> popup, paste Server URL{" "}
          <code>{origin}</code> and an active <code>echo_ing_…</code> token from above, click{" "}
          <strong>Test connection</strong>, and use <code>web.whatsapp.com</code> normally (or run
          opt-in read-only <strong>Autopilot</strong>).
        </li>
      </ol>
    </section>
  );
}

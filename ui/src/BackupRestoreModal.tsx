import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, Upload, X } from "lucide-react";
import { api, errorMessage, type PortableRestoreResult } from "./api";

export interface BackupRestoreModalProps {
  open: boolean;
  onClose: () => void;
  onRestored?: (result: PortableRestoreResult) => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function BackupRestoreModal({
  open,
  onClose,
  onRestored,
}: BackupRestoreModalProps) {
  const fileInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const [restoreResult, setRestoreResult] = useState<PortableRestoreResult | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !restoring) {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, restoring, onClose]);

  if (!open) return null;

  async function handleDownload() {
    setDownloadError("");
    setDownloading(true);
    try {
      await api.downloadPortableBackup();
    } catch (err) {
      setDownloadError(errorMessage(err));
    } finally {
      setDownloading(false);
    }
  }

  async function handleRestore() {
    if (!selectedFile || restoring) return;
    setRestoreError("");
    setRestoreResult(null);
    setRestoring(true);
    try {
      const res = await api.restorePortableBackup(selectedFile);
      setRestoreResult(res);
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      onRestored?.(res);
    } catch (err) {
      setRestoreError(errorMessage(err));
    } finally {
      setRestoring(false);
    }
  }

  const tableEntries = restoreResult
    ? Object.entries(restoreResult.tables || {}).sort(([a], [b]) => a.localeCompare(b))
    : [];

  return (
    <div
      className="pc-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Backup & Restore"
      onClick={(e) => {
        if (e.target === e.currentTarget && !restoring) onClose();
      }}
    >
      <div className="pc-dialog-content space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base font-semibold m-0">Backup &amp; Restore</h2>
            <p className="text-xs text-[var(--pc-text-muted)] m-0">
              Move your PocketContext Echo workspace between Drop and local instances using
              portable <code>drop-backup/v1</code> ZIP archives.
            </p>
          </div>
          <button
            type="button"
            className="pc-btn pc-btn--ghost pc-btn--icon"
            onClick={() => {
              if (!restoring) onClose();
            }}
            disabled={restoring}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </div>

        {/* Download Portable Backup */}
        <section className="pc-card p-4 space-y-3">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold m-0">Download Portable Backup</h3>
            <p className="text-xs text-[var(--pc-text-muted)] m-0 leading-relaxed">
              Export a clean ZIP containing your chats, contacts, messages, group members, and
              ingest history. Sign-in secrets and write-only ingest tokens are scrubbed
              automatically.
            </p>
          </div>
          {downloadError && (
            <div
              role="alert"
              className="rounded-lg px-3 py-2 text-xs bg-[var(--pc-danger-soft)] text-[var(--pc-danger)]"
            >
              {downloadError}
            </div>
          )}
          <div className="flex items-center justify-end">
            <button
              type="button"
              className="pc-btn pc-btn--secondary"
              disabled={downloading || restoring}
              onClick={() => void handleDownload()}
            >
              <Download size={15} />
              {downloading ? "Preparing ZIP…" : "Download Portable Backup"}
            </button>
          </div>
        </section>

        {/* Restore from Backup */}
        <section className="pc-card p-4 space-y-3">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold m-0">Restore from Backup</h3>
            <p className="text-xs text-[var(--pc-text-muted)] m-0 leading-relaxed">
              Upload any Echo <code>drop-backup/v1</code> ZIP archive (exported from Drop or a
              local Echo instance, up to 256 MiB).
            </p>
          </div>

          <div className="rounded-lg px-3 py-2.5 text-xs flex items-start gap-2 bg-[var(--pc-warn-soft)] text-[var(--pc-warn)]">
            <AlertTriangle size={15} className="shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Restoring replaces all chats, contacts, messages, and archive data in this workspace.
              Your active sign-in session, Chrome ingest tokens, and app settings remain active.
            </span>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={fileInputId}
              className="block text-xs font-medium text-[var(--pc-text)]"
            >
              Backup ZIP archive
            </label>
            <input
              ref={fileInputRef}
              id={fileInputId}
              type="file"
              accept=".zip,application/zip"
              disabled={restoring}
              className="pc-input text-xs file:mr-3 file:rounded-md file:border-0 file:bg-[var(--pc-surface-subtle)] file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-[var(--pc-text)]"
              onChange={(e) => {
                setRestoreError("");
                setRestoreResult(null);
                setSelectedFile(e.target.files?.[0] ?? null);
              }}
            />
            {selectedFile && (
              <p className="text-xs text-[var(--pc-text-muted)] m-0">
                Selected: <strong>{selectedFile.name}</strong> ({formatBytes(selectedFile.size)})
              </p>
            )}
          </div>

          {restoreError && (
            <div
              role="alert"
              className="rounded-lg px-3 py-2 text-xs bg-[var(--pc-danger-soft)] text-[var(--pc-danger)]"
            >
              {restoreError}
            </div>
          )}

          {restoreResult && (
            <div
              role="status"
              className="rounded-lg px-3 py-2.5 text-xs space-y-2 bg-[var(--pc-accent-soft)] text-[var(--pc-accent)]"
            >
              <div className="flex items-center gap-1.5 font-semibold">
                <CheckCircle2 size={15} aria-hidden="true" />
                <span>
                  Restored {restoreResult.total_rows.toLocaleString()} rows ({restoreResult.format}
                  {restoreResult.version ? ` · v${restoreResult.version}` : ""})
                </span>
              </div>
              {tableEntries.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {tableEntries.map(([table, count]) => (
                    <span key={table} className="pc-chip pc-chip--neutral">
                      {table}: {count.toLocaleString()}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className="pc-btn pc-btn--ghost"
              disabled={restoring}
              onClick={onClose}
            >
              Close
            </button>
            <button
              type="button"
              className="pc-btn pc-btn--primary"
              disabled={!selectedFile || restoring}
              onClick={() => void handleRestore()}
            >
              <Upload size={15} />
              {restoring ? "Restoring…" : "Restore Backup"}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

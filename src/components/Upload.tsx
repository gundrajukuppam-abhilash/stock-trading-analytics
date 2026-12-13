"use client";

import { useRef, useState } from "react";

export default function Upload({
  demo,
  tradeCount,
  onFiles,
  onClear,
}: {
  demo: boolean;
  tradeCount: number;
  onFiles: (files: File[]) => Promise<string>;
  onClear: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [expanded, setExpanded] = useState(false);

  const handle = async (list: FileList | null) => {
    if (!list?.length) return;
    try {
      setMessage({ ok: true, text: await onFiles([...list]) });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "Could not read that file" });
    }
    if (input.current) input.current.value = "";
  };

  const picker = (
    <input ref={input} type="file" accept=".csv,text/csv" multiple hidden onChange={(e) => handle(e.target.files)} />
  );

  // Compact bar once there is data.
  if (tradeCount > 0 && !expanded) {
    return (
      <div className="card" style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "12px 16px" }}>
        {picker}
        <span>
          <strong>{tradeCount.toLocaleString("en-IN")}</strong> trades loaded
          {demo ? <span className="muted"> (sample data)</span> : null}
        </span>
        {message ? <span className={message.ok ? "muted small" : "neg small"}>{message.text}</span> : null}
        <span className="spacer" />
        <button className="btn btn-sm" onClick={() => setExpanded(true)}>
          Add older tradebooks
        </button>
        {!demo && (
          <button
            className="btn btn-sm"
            onClick={() => {
              if (confirm("Remove all uploaded tradebook data from this browser?")) onClear();
            }}
          >
            Clear uploaded data
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className={`dropzone ${drag ? "drag" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        handle(e.dataTransfer.files);
      }}
    >
      {picker}
      <h2 style={{ marginBottom: 4 }}>Add your trade history</h2>
      <div className="muted">
        Zerodha&apos;s API only returns <em>today&apos;s</em> trades. For your full history, upload your tradebook from Console:
      </div>
      <ol>
        <li>
          Open{" "}
          <a href="https://console.zerodha.com/reports/tradebook" target="_blank" rel="noreferrer">
            console.zerodha.com → Reports → Tradebook
          </a>
        </li>
        <li>Pick a segment (Equity, F&amp;O…) and a date range (up to 1 year each), then download CSV</li>
        <li>Drop the files here — you can add several segments and years</li>
      </ol>
      <div style={{ display: "flex", gap: 8, justifyContent: "center" }}>
        <button className="btn btn-primary" onClick={() => input.current?.click()}>
          Choose CSV files
        </button>
        {tradeCount > 0 && (
          <button className="btn" onClick={() => setExpanded(false)}>
            Done
          </button>
        )}
      </div>
      {message ? (
        <p className={message.ok ? "muted" : "neg"} style={{ marginBottom: 0 }}>
          {message.text}
        </p>
      ) : null}
      <p className="muted small" style={{ marginBottom: 0 }}>
        Files are read in your browser and stored only on this device. Nothing is uploaded to our servers.
      </p>
    </div>
  );
}

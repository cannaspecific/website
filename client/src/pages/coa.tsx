import { Fragment, useEffect, useMemo, useReducer, useRef, useState, type RefObject } from "react";
import {
  CANNABINOID_KEYS,
  CANNABINOID_LABELS,
  SAFETY_LABELS,
  SAFETY_PANELS,
  coaRecordLabel,
  compareCoas,
  PARSER_VERSION,
  comparisonToCsv,
  comparisonToJson,
  formatMeasure,
  formatSafety,
  parseCoaText,
  parsedCoaSchema,
  trackerToCsv,
  type MeasureUnit,
  type CoaLibraryRecord,
  type Comparison,
  type ParsedCoa,
} from "@shared/coa";
import { COA_SAMPLES } from "@shared/coa-samples";
import {
  COA_LIBRARY_LIMIT,
  coaWorkspaceRecords,
  coaWorkspaceReducer,
  initialCoaWorkspace,
  type CoaWorkspaceEvent,
  type CoaWorkspaceState,
} from "@shared/coa-workspace-machine";
import { SiteLayout, usePageTitle } from "@/components/site/chrome";

const TOKEN_KEY = "cs_admin_token";
const AGE_KEY = "cs_coa_age";
const LIBRARY_KEY = "cs_coa_library";

type Upload = { name: string; status: string };

function potencySortValue(parsed: ParsedCoa, key: "thc" | "cbd") {
  const report = key === "thc" ? parsed.cannabinoids.totalThc : parsed.cannabinoids.totalCbd;
  const check = parsed.totals[key];
  const value = report?.value ?? check.computed;
  const unit: MeasureUnit | null = report?.unit ?? check.unit;
  if (value == null || unit == null || unit === "unknown") return null;
  return unit === "%" ? { value: value * 10, unit: "mg/g" } : { value, unit };
}

function missingFields(parsed: ParsedCoa): string[] {
  const missing = [];
  if (!parsed.productName && !parsed.strainName) missing.push("product");
  if (!parsed.labName) missing.push("lab");
  if (!parsed.batchId) missing.push("batch");
  if (!parsed.testDate) missing.push("test date");
  if (!parsed.cannabinoids.totalThc && parsed.totals.thc.computed == null) missing.push("total THC");
  if (!parsed.cannabinoids.totalCbd && parsed.totals.cbd.computed == null) missing.push("total CBD");
  if (!parsed.terpenes.length) missing.push("terpenes");
  if (SAFETY_PANELS.some((panel) => parsed.safety[panel] == null || parsed.safety[panel] === "unknown")) missing.push("safety panels");
  return missing;
}

const fieldClass = "mt-2 w-full rounded-md border border-[#cfc6b6] bg-white px-3 py-3 text-base text-[#14211c]";

function isLibraryRecord(value: unknown): value is CoaLibraryRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<CoaLibraryRecord>;
  return typeof record.id === "string"
    && (record.serverId == null || typeof record.serverId === "string")
    && parsedCoaSchema.safeParse(record.parsed).success;
}

function readLibrary(): CoaLibraryRecord[] {
  try {
    const raw = sessionStorage.getItem(LIBRARY_KEY);
    const parsed = raw ? JSON.parse(raw) as unknown : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isLibraryRecord).slice(0, COA_LIBRARY_LIMIT)
      .map(record => ({ ...record, parsed: parsedCoaSchema.parse(record.parsed) }));
  } catch {
    return [];
  }
}

function mergeRecords(local: CoaLibraryRecord[], remote: CoaLibraryRecord[]): CoaLibraryRecord[] {
  const seen = new Set(local.flatMap((record) => [record.id, record.serverId].filter((id): id is string => Boolean(id))));
  const extra = remote.filter((record) => record.serverId != null && !seen.has(record.serverId) && !seen.has(record.id));
  return [...local, ...extra].slice(0, COA_LIBRARY_LIMIT);
}

function download(filename: string, contents: string, type: string) {
  const blob = new Blob([contents], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export default function CoaPage() {
  usePageTitle("Certificate reader — CannaSpecific");
  const [age, setAge] = useState(false);
  const [token, setToken] = useState("");
  const [workspace, dispatch] = useReducer(coaWorkspaceReducer, initialCoaWorkspace);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const [pending, setPending] = useState<File[]>([]);
  const [scan, setScan] = useState<{ digest: string; text: string } | null>(null);
  const [paste, setPaste] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [uploading, setUploading] = useState(false);
  const uploadingRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const send = (event: CoaWorkspaceEvent) => {
    workspaceRef.current = coaWorkspaceReducer(workspaceRef.current, event);
    dispatch(event);
  };

  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    const savedAge = sessionStorage.getItem(AGE_KEY) === "yes";
    const savedToken = sessionStorage.getItem(TOKEN_KEY) ?? "";
    if (savedAge) setAge(true);
    if (savedToken) setToken(savedToken);
    if (savedAge && savedToken) void unlock(savedToken);
    return () => {
      meta.remove();
    };
  }, []);

  useEffect(() => {
    const records = coaWorkspaceRecords(workspace);
    if (!records || workspace.status === "parsing") return;
    try {
      sessionStorage.setItem(LIBRARY_KEY, JSON.stringify(records));
    } catch {
      setActionError("Tab storage is full. Unsaved reports may disappear on reload.");
    }
  }, [workspace]);

  async function unlock(nextToken = token) {
    if (coaWorkspaceReducer(workspaceRef.current, { type: "open" }) === workspaceRef.current) return;
    setActionError(null);
    send({ type: "open" });
    try {
      const response = await fetch("/api/coa/records", { headers: { "x-admin-token": nextToken } });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        send({ type: "openFailure", message: body?.message || "That token was not accepted." });
        return;
      }
      sessionStorage.setItem(TOKEN_KEY, nextToken);
      const remote = Array.isArray(body?.data) ? body.data.filter(isLibraryRecord) : [];
      send({
        type: "openSuccess",
        records: mergeRecords(readLibrary(), remote),
        db: Boolean(body?.db),
        notice: body?.db ? null : (body?.message || "Database storage is off, so certificates stay in this browser tab."),
      });
    } catch {
      send({ type: "openFailure", message: "Could not reach the server." });
    }
  }

  function addRecord(record: CoaLibraryRecord) {
    setActionError(null);
    setFocusedId(record.id);
    setSelected((current) => current.includes(record.id) || current.length >= 4 || current.includes(record.id) ? current : [...current, record.id]);
    send({ type: "add", record });
  }

  const [exporting, setExporting] = useState(false);
  async function exportLibrary() {
    setExporting(true);
    setActionError(null);
    try {
      const rows: CoaLibraryRecord[] = [];
      let cursor = "";
      do {
        const response = await fetch("/api/coa/records" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
          { headers: { "x-admin-token": token } });
        if (!response.ok) throw new Error();
        const page = await response.json();
        if (!page.db || page.skipped || !Array.isArray(page.data) || !page.data.every(isLibraryRecord)) throw new Error();
        rows.push(...page.data);
        cursor = page.next;
      } while (cursor);
      download("coa-library.json", JSON.stringify(rows), "application/json");
    } catch {
      setActionError("Could not export every saved record. No partial file was downloaded.");
    } finally {
      setExporting(false);
    }
  }

  async function readText(text: string, sourceName: string, reviewedScan?: string) {
    if (!age) return;
    if (coaWorkspaceReducer(workspaceRef.current, { type: "parse" }) === workspaceRef.current) return;
    setActionError(null);
    send({ type: "parse" });
    try {
      const response = await fetch("/api/coa/parse", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-admin-token": token,
        },
        body: JSON.stringify({ text, sourceName, reviewedScan, ageConfirmed: true, remember: true }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.data) {
        send({ type: "parseFailure", message: body?.message || "The certificate could not be read." });
        return;
      }
      const parsed = parsedCoaSchema.safeParse(body.data);
      if (!parsed.success) {
        send({ type: "parseFailure", message: "The reader returned a result this page could not use." });
        return;
      }
      const unreadable = parsed.data.warnings.find(({ code }) => code === "empty_text");
      if (unreadable) {
        send({ type: "parseFailure", message: unreadable.message });
        return "Couldn't read: " + unreadable.message;
      }
      const record: CoaLibraryRecord = {
        id: body.saved?.id ?? crypto.randomUUID(),
        serverId: body.saved?.id ?? null,
        parsed: parsed.data,
      };
      setFocusedId(record.id);
      setSelected((current) => current.length >= 4 || current.includes(record.id) ? current : [...current, record.id]);
      send({ type: "parseSuccess", record });
      if (body.message) setActionError(body.message);
    } catch {
      send({ type: "parseFailure", message: "Could not reach the server." });
    }
  }

  async function readFile(file: File) {
    if (!age) return "Couldn't read: Confirm you are 21 or older.";
    if (file.size > 8 * 1024 * 1024) return "Could not read: File exceeds 8 MB.";
    if (file.type && file.type !== "application/pdf") {
      setActionError("Upload a PDF, or paste the certificate text.");
      return "Couldn't read: Upload a PDF.";
    }
    if (coaWorkspaceReducer(workspaceRef.current, { type: "parse" }) === workspaceRef.current) return "Couldn't read: Reader is busy.";
    setActionError(null);
    send({ type: "parse" });
    try {
      const response = await fetch(`/api/coa/parse?remember=1`, {
        method: "POST",
        headers: {
          "content-type": "application/pdf",
          "x-admin-token": token,
          "x-age-confirmed": "yes",
          "x-coa-filename": file.name.replace(/[^\x20-\x7e]/g, "_").slice(0, 180),
        },
        body: await file.arrayBuffer(),
      });
      if (response.status === 429) {
        const seconds = Number(response.headers.get("Retry-After")) || 600;
        const message = "Paused. Retry in " + Math.ceil(seconds / 60) + " min.";
        send({ type: "parseFailure", message });
        return message;
      }
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.data) {
        send({ type: "parseFailure", message: body?.message || "The PDF could not be read." });
        return "Couldn't read: " + (body?.message || "The PDF could not be read.");
      }
      const parsed = parsedCoaSchema.safeParse(body.data);
      if (!parsed.success) {
        send({ type: "parseFailure", message: "The reader returned a result this page could not use." });
        return "Couldn't read: The reader returned an unusable result.";
      }
      const unreadable = parsed.data.warnings.find(({ code }) => code === "empty_text");
      if (unreadable) {
        send({ type: "parseFailure", message: unreadable.message });
        return "Couldn't read: " + unreadable.message;
      }
      const record: CoaLibraryRecord = {
        id: body.saved?.id ?? crypto.randomUUID(),
        serverId: body.saved?.id ?? null,
        parsed: parsed.data,
      };
      send({ type: "parseSuccess", record });
      if (body.message) setActionError(body.message);
      const missing = missingFields(parsed.data);
      return (missing.length ? `Partially read: ${missing.join(", ")}` : "Read OK") + (record.serverId ? " - Saved" : " - Not saved");
    } catch {
      send({ type: "parseFailure", message: "Could not reach the server." });
      return "Couldn't read: Could not reach the server.";
    }
  }

  async function readBatch(files: File[]) {
    if (!age || !files.length || uploadingRef.current || busy) return;
    if (files.length > 30) {
      setActionError(`Choose up to 30 PDFs per batch.`);
      return;
    }
    setPending([]);
    uploadingRef.current = true;
    setUploading(true);
    setUploads(files.map((file) => ({ name: file.name, status: "Queued" })));
    const update = (index: number, status: string) =>
      setUploads((current) => current.map((entry, i) => i === index ? { ...entry, status } : entry));
    try {
      for (let index = 0; index < files.length; index += 1) {
        update(index, "Reading?");
        const status = await readFile(files[index]);
        update(index, status);
        if (status.startsWith("Paused.")) {
          setPending(files.slice(index));
          break;
        }
      }
    } finally {
      uploadingRef.current = false;
      setUploading(false);
    }
  }

  function loadSample(id: string) {
    const sample = COA_SAMPLES.find((item) => item.id === id);
    if (!sample || !age) return;
    const record: CoaLibraryRecord = {
      id: `sample:${sample.id}`,
      serverId: null,
      parsed: parseCoaText(sample.text, {
        sourceName: `${sample.title} (sample)`,
        sourceKind: "sample",
      }),
    };
    addRecord(record);
  }

  async function removeRecord(record: CoaLibraryRecord) {
    setActionError(null);
    if (record.serverId) {
      const response = await fetch(`/api/coa/records/${record.serverId}`, {
        method: "DELETE",
        headers: { "x-admin-token": token },
      });
      if (!response.ok && response.status !== 404) {
        const body = await response.json().catch(() => null);
        setActionError(body?.message || "The saved copy could not be removed.");
        return;
      }
    }
    setSelected((current) => current.filter((id) => id !== record.id));
    send({ type: "remove", id: record.id });
  }

  function toggleSelected(id: string) {
    setSelected((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      if (current.length >= 4) {
        setActionError("Compare up to 4 certificates.");
        return current;
      }
      setActionError(null);
      return [...current, id];
    });
  }

  const records = coaWorkspaceRecords(workspace) ?? [];
  const open = workspace.status === "idle" || workspace.status === "parsing" || workspace.status === "error";
  const busy = workspace.status === "parsing" || workspace.status === "opening";
  const focused = records.find((record) => record.id === focusedId) ?? null;
  const chosen = selected.flatMap((id) => {
    const record = records.find((item) => item.id === id);
    return record ? [record] : [];
  });
  const comparison = useMemo(() => {
    if (chosen.length < 2) return null;
    return compareCoas(chosen);
  }, [chosen]);

  return (
    <SiteLayout>
      <div className="mx-auto max-w-6xl px-5 py-12 md:px-8" data-coa-page={workspace.status}>
        <p className="kicker text-[#0f4d3a]">Private beta · 21+</p>
        <h1 className="mt-3 font-heading text-4xl leading-tight md:text-5xl">Certificate reader</h1>
        <p className="mt-4 max-w-3xl text-lg leading-relaxed text-[#24312c]">
          Upload a cannabis lab certificate, or paste its text, and compare two to four of them. This reads the text layer of a PDF. It does not grade a product, predict how it will feel, or say whether it may be sold.
        </p>
        <p className="mt-3 max-w-3xl text-sm leading-relaxed text-[#24312c]">
          <strong>21+.</strong> CannaSpecific is for adults 21 and older. This page is not medical or health advice. It does not sell cannabis. Sample certificates are invented and are not documents from a real laboratory.
        </p>

        {!open && (
          <form
            className="mt-8 max-w-xl rounded-2xl border border-[#ddd4c4] bg-[#f7f4ec] p-5 md:p-6"
            onSubmit={(event) => {
              event.preventDefault();
              if (!age) return;
              sessionStorage.setItem(AGE_KEY, "yes");
              void unlock();
            }}
          >
            <h2 className="font-heading text-2xl">Beta access</h2>
            <p className="mt-2 text-sm leading-relaxed text-[#24312c]">
              This page is not public. Use the same admin token as the submissions page. The token stays in this browser tab.
            </p>
            <label className="mt-5 flex items-start gap-3 text-sm leading-relaxed">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4"
                checked={age}
                onChange={(event) => {
                  setAge(event.target.checked);
                  if (event.target.checked) sessionStorage.setItem(AGE_KEY, "yes");
                  else sessionStorage.removeItem(AGE_KEY);
                }}
              />
              <span>I am 21 or older.</span>
            </label>
            <label className="mt-4 block text-sm font-semibold">
              Admin token
              <input
                type="password"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                autoComplete="current-password"
                className={fieldClass}
              />
            </label>
            <button
              type="submit"
              disabled={!age || token.trim().length === 0 || busy}
              className="mt-4 rounded-full bg-[#0f4d3a] px-5 py-3 text-sm font-semibold text-[#f7f4ec] disabled:opacity-60"
            >
              {workspace.status === "opening" ? "Checking…" : "Open the beta"}
            </button>
            {workspace.status === "denied" && (
              <p role="alert" className="mt-4 text-sm text-[#7a2e24]">{workspace.message}</p>
            )}
          </form>
        )}

        {open && age && pending.length > 0 && <button type="button" disabled={uploading}
          className="block underline" onClick={() => void readBatch(pending)}>Resume {pending.length} remaining files</button>}
        {open && age && <details className="my-4">
          <summary>Review a local scan (.ocr.json)</summary>
          <p>Check every row against the original PDF. Correct spacing, units and columns before saving.</p>
          <input type="file" accept=".json" aria-label="Local scan output" onChange={async event => {
            const file = event.target.files?.[0];
            setScan(null);
            if (!file) return;
            try {
              if (file.size > 8000000) throw new Error();
              const report = JSON.parse(await file.text());
              if (!/^[a-f0-9]{64}$/.test(report.sha256) || report.review !== "required") throw new Error();
              const text = report.pages.map((page: { cells: { text: string }[] }, i: number) =>
                "Page " + (i + 1) + "\n" + page.cells.map(cell => cell.text).join("\n")).join("\n");
              setScan({ digest: report.sha256, text });
            } catch { setActionError("Choose a valid local OCR report under 8 MB."); }
          }} />
          {scan && <>
            <textarea className="block w-full" rows={12} aria-label="Correct scanned text" value={scan.text}
              onChange={e => setScan({ ...scan, text: e.target.value })} />
            <button type="button" disabled={busy || uploading || !scan.text.trim()}
              onClick={() => void readText(scan.text, "Reviewed scan", scan.digest)}>I checked the PDF. Read and save corrected text</button>
          </>}
        </details>}
        {open && <button type="button" className="underline" disabled={!age || exporting}
          onClick={exportLibrary}>{exporting ? "Preparing export..." : "Export all saved reports (JSON)"}</button>}
        {open && (
          <Workspace
            workspace={workspace}
            age={age}
            setAge={setAge}
            paste={paste}
            setPaste={setPaste}
            records={records}
            focused={focused}
            selected={selected}
            comparison={comparison}
            busy={busy || uploading}
            uploading={uploading}
            uploads={uploads}
            actionError={actionError}
            fileRef={fileRef}
            onDismiss={() => send({ type: "dismiss" })}
            onPaste={() => void readText(paste, "Pasted text")}
            onFiles={(files) => void readBatch(files)}
            onSample={loadSample}
            onToggle={toggleSelected}
            onFocus={(id) => setFocusedId((current) => current === id ? null : id)}
            onFlag={async (record, note) => {
              if (!age || !record.serverId) return "Save the certificate before reporting it.";
              try {
                const response = await fetch(`/api/coa/records/${record.serverId}/flag`, {
                  method: "PUT",
                  headers: { "x-admin-token": token, "x-age-confirmed": "yes", "content-type": "application/json" },
                  body: JSON.stringify({ note }),
                });
                if (response.ok) return "Flag saved for review.";
                return (await response.json().catch(() => null))?.message || "Could not save the flag.";
              } catch {
                return "Could not reach the server.";
              }
            }}
            onRemove={(record) => void removeRecord(record)}
            onExport={(kind) => {
              if (kind === "VA" || kind === "FL") {
                download(`coa-tracker-${kind.toLowerCase()}.csv`, trackerToCsv(chosen.length ? chosen : records, kind), "text/csv;charset=utf-8");
                return;
              }
              if (!comparison) return;
              if (kind === "csv") download("coa-comparison.csv", comparisonToCsv(comparison), "text/csv;charset=utf-8");
              else download("coa-comparison.json", comparisonToJson(comparison, chosen), "application/json");
            }}
          />
        )}
      </div>
    </SiteLayout>
  );
}

function Workspace(props: {
  workspace: Extract<CoaWorkspaceState, { status: "idle" | "parsing" | "error" }>;
  age: boolean;
  setAge: (value: boolean) => void;
  paste: string;
  setPaste: (value: string) => void;
  records: CoaLibraryRecord[];
  focused: CoaLibraryRecord | null;
  selected: string[];
  comparison: Comparison | null;
  busy: boolean;
  actionError: string | null;
  fileRef: RefObject<HTMLInputElement>;
  onDismiss: () => void;
  onPaste: () => void;
  onFiles: (files: File[]) => void;
  uploads: Upload[];
  uploading: boolean;
  onSample: (id: string) => void;
  onToggle: (id: string) => void;
  onFocus: (id: string) => void;
  onFlag: (record: CoaLibraryRecord, note: string) => Promise<string>;
  onRemove: (record: CoaLibraryRecord) => void;
  onExport: (kind: "csv" | "json" | "VA" | "FL") => void;
}) {
  const { workspace } = props;
  const [sort, setSort] = useState({ column: 0, descending: false });
  const [showCompare, setShowCompare] = useState(false);
  const rows = props.records.map((record) => {
    const parsed = record.parsed;
    const statuses = Object.values(parsed.safety);
    const outdated = parsed.parserVersion !== PARSER_VERSION;
    const total = (key: "thc" | "cbd") => {
      const check = parsed.totals[key];
      const report = key === "thc" ? parsed.cannabinoids.totalThc : parsed.cannabinoids.totalCbd;
      return report ? formatMeasure(report) : check.computed == null ? "?" : `${check.computed} ${check.unit ?? ""} (calculated)`;
    };
    const topTerpenes = parsed.terpenes.filter(({ measure }) => measure.value !== null && (measure.unit === "%" || measure.unit === "mg/g")).sort((a, b) =>
      terpeneAmount(b.measure) - terpeneAmount(a.measure)).slice(0, 3).map(({ name }) => name).join(", ");
    const missing = missingFields(parsed);
    return {
      record,
      potency: [potencySortValue(parsed, "thc"), potencySortValue(parsed, "cbd")],
      values: [
        coaRecordLabel(parsed), parsed.labName, parsed.batchId, parsed.testDate,
        total("thc"), total("cbd"),
        topTerpenes, outdated ? "Recheck required" : statuses.includes("fail") ? "Fail" : statuses.every((status) => status === "pass") ? "Pass" : "Incomplete",
        String(parsed.flags.length), outdated ? "Older parse. Re-upload to verify." : missing.length ? `Missing: ${missing.join(", ")}` : "All key fields found",
      ],
    };
  }).sort((a, b) => {
    const direction = sort.descending ? -1 : 1;
    if (sort.column === 4 || sort.column === 5) {
      const left = a.potency[sort.column - 4];
      const right = b.potency[sort.column - 4];
      if (!left || !right) return Number(!left) - Number(!right);
      return left.unit.localeCompare(right.unit) || direction * (left.value - right.value);
    }
    return direction *
      (a.values[sort.column] ?? "").localeCompare(b.values[sort.column] ?? "", undefined, { numeric: true });
  });
  const finished = props.uploads.filter(({ status }) => status !== "Queued" && status !== "Reading?").length;
  const readCount = props.uploads.filter(({ status }) => status.startsWith("Read OK") || status.startsWith("Partially read")).length;
  return (
    <div className="mt-8 space-y-8">
      {workspace.notice && (
        <p className="rounded-xl border border-[#ddd4c4] bg-[#efeae0] px-4 py-3 text-sm leading-relaxed text-[#24312c]">
          {workspace.notice}
        </p>
      )}
      <label className="flex items-start gap-3 text-sm leading-relaxed">
        <input
          type="checkbox"
          className="mt-1 h-4 w-4"
          checked={props.age}
          onChange={(event) => {
            props.setAge(event.target.checked);
            if (event.target.checked) sessionStorage.setItem(AGE_KEY, "yes");
            else sessionStorage.removeItem(AGE_KEY);
          }}
        />
        <span>I am 21 or older. Required before a certificate is read.</span>
      </label>

      <section>
        <h2 className="font-heading text-2xl">Results</h2>
        <p className="mt-2 text-sm">Upload PDFs, review the results, then select two to four certificates to compare or export.</p>
        {props.selected.length >= 2 && (
          <button type="button" className="mt-3 rounded-full bg-[#0f4d3a] px-4 py-2 text-sm font-semibold text-white"
            onClick={() => setShowCompare((current) => !current)}>
            {showCompare ? "Hide comparison" : "Compare selected"} ({props.selected.length})
          </button>
        )}
        {rows.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => props.onExport("VA")} className="rounded-full border px-4 py-2 text-sm">Export VA tracker CSV</button>
            <button type="button" onClick={() => props.onExport("FL")} className="rounded-full border px-4 py-2 text-sm">Export FL tracker CSV</button>
            <span className="self-center text-sm">{props.selected.length ? "Selected results" : "All results"}</span>
          </div>
        )}
        {props.actionError && <p role="status" className="mt-2 text-sm">{props.actionError}</p>}
        {rows.length === 0 ? <p className="mt-3 text-sm">No results yet.</p> : (
          <div className="mt-4 overflow-x-auto rounded-xl border border-[#ddd4c4]">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#efeae0]">
                <tr>
                  <th scope="col" className="p-3">Compare</th>
                  {["Product / strain", "Lab", "Batch", "Test date", "Total THC", "Total CBD", "Top terpenes", "Safety", "Flags", "Reader status"].map((label, column) => (
                    <th key={label} scope="col" className="p-3 whitespace-nowrap"
                      aria-sort={column === sort.column ? sort.descending ? "descending" : "ascending" : "none"}>
                      <button type="button" onClick={() => setSort({ column, descending: sort.column === column && !sort.descending })}>
                        {label}{column === sort.column ? sort.descending ? " ?" : " ?" : ""}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(({ record, values }) => (
                  <Fragment key={record.id}>
                    <tr className="border-t border-[#eee6d8]">
                      <td className="p-3">
                        <input type="checkbox" checked={props.selected.includes(record.id)}
                          aria-label={`Compare ${values[0]}`} onChange={() => props.onToggle(record.id)} />
                      </td>
                      <th scope="row" className="p-3">
                        <button type="button" className="text-left underline" aria-expanded={props.focused?.id === record.id}
                          onClick={() => props.onFocus(record.id)}>{values[0]}</button>
                      </th>
                      {values.slice(1).map((value, index) => <td key={index} className="p-3">{value || "?"}</td>)}
                    </tr>
                    {props.focused?.id === record.id && (
                      <tr><td colSpan={11} className="p-3">
                        <p>{record.serverId ? "Saved" : "Not saved"}</p>
                        <Detail parsed={record.parsed} />
                        <details className="mt-3">
                          <summary className="cursor-pointer text-sm underline">This looks wrong</summary>
                          <FlagForm disabled={!props.age || !record.serverId} onFlag={(note) => props.onFlag(record, note)} />
                        </details>
                        <button type="button" className="mt-2 text-sm underline" disabled={props.busy}
                          onClick={() => props.onRemove(record)}>Remove certificate</button>
                      </td></tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-[#ddd4c4] bg-[#f7f4ec] p-5 md:p-6">
          <h2 className="font-heading text-2xl">Add a certificate</h2>
          <p className="mt-2 text-sm leading-relaxed text-[#24312c]">
            The PDF is sent to the server, which reads its text layer and does not keep the file. For scans, use local OCR and review the text above.
          </p>
          <label className="mt-5 block rounded-xl border border-dashed border-[#0f4d3a] p-4 text-sm font-semibold"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              if (props.age && !props.busy) props.onFiles(Array.from(event.dataTransfer.files));
            }}>
            Drop PDFs here or choose files
            <input
              ref={props.fileRef}
              type="file"
              multiple
              disabled={!props.age || props.busy}
              accept="application/pdf,.pdf"
              className="mt-2 block w-full text-sm"
              data-coa-upload="pdf"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                props.onFiles(files);
              }}
            />
          </label>
          {props.uploads.length > 0 && (
            <div className="mt-4 text-sm">
              <p role="status">{props.uploading ? `${finished} of ${props.uploads.length} processed` : `${readCount} of ${props.uploads.length} read`}</p>
              <progress aria-label="PDFs processed" max={props.uploads.length} value={finished} className="w-full" />
              <ul className="mt-2 max-h-52 space-y-2 overflow-auto">
                {props.uploads.map(({ name, status }, index) => (
                  <li key={index} className="break-words"><strong>{name}</strong> ? {status}</li>
                ))}
              </ul>
            </div>
          )}
          <label className="mt-5 block text-sm font-semibold" htmlFor="coa-paste">
            Or paste certificate text
          </label>
          <textarea
            id="coa-paste"
            value={props.paste}
            onChange={(event) => props.setPaste(event.target.value)}
            rows={8}
            className={fieldClass}
            placeholder="Paste the text from a certificate…"
          />
          <button
            type="button"
            disabled={!props.age || props.busy || props.paste.trim().length === 0}
            onClick={props.onPaste}
            className="mt-4 rounded-full bg-[#0f4d3a] px-5 py-3 text-sm font-semibold text-[#f7f4ec] disabled:opacity-60"
          >
            {workspace.status === "parsing" ? "Reading…" : "Read pasted text"}
          </button>
          {workspace.status === "parsing" && <p role="status" className="mt-3 text-sm text-[#24312c]">Reading the certificate…</p>}
          {workspace.status === "error" && (
            <p role="alert" className="mt-3 text-sm text-[#7a2e24]">
              {workspace.message}{" "}
              <button type="button" className="underline" onClick={props.onDismiss}>Dismiss</button>
            </p>
          )}
        </section>

        <section className="rounded-2xl border border-[#ddd4c4] bg-white p-5 md:p-6">
          <h2 className="font-heading text-2xl">Sample data</h2>
          <p className="mt-2 text-sm leading-relaxed text-[#24312c]">
            Three invented certificates from a fictional lab, Northglass Sample Lab. They are not real results.
          </p>
          <ul className="mt-4 space-y-3">
            {COA_SAMPLES.map((sample) => (
              <li key={sample.id} className="rounded-xl border border-[#eee6d8] p-3">
                <p className="font-semibold">{sample.title}</p>
                <p className="mt-1 text-sm leading-relaxed text-[#24312c]">{sample.blurb}</p>
                <button
                  type="button"
                  disabled={!props.age || props.busy}
                  onClick={() => props.onSample(sample.id)}
                  className="mt-3 rounded-full border border-[#0f4d3a] px-4 py-2 text-sm font-semibold disabled:opacity-60"
                >
                  Load {sample.title}
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section data-coa-compare="true" hidden={!showCompare || !props.comparison}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="font-heading text-2xl">Comparison</h2>
            <p className="mt-2 max-w-3xl text-sm leading-relaxed text-[#24312c]">
              Total THC is checked as THC + 0.877 × THCA. Terpene rows convert 1% to 10 mg/g before deciding whether they differ. A shaded row is a difference in the text, not a claim about effects.
            </p>
          </div>
          <div className="flex gap-2">
            <button type="button" disabled={!props.comparison} onClick={() => props.onExport("csv")} className="rounded-full border border-[#0f4d3a] px-4 py-2 text-sm font-semibold disabled:opacity-60">Export CSV</button>
            <button type="button" disabled={!props.comparison} onClick={() => props.onExport("json")} className="rounded-full border border-[#0f4d3a] px-4 py-2 text-sm font-semibold disabled:opacity-60">Export JSON</button>
          </div>
        </div>
        {props.selected.length < 2 && (
          <p className="mt-4 text-sm text-[#24312c]">
            {props.selected.length === 0 ? "Select at least two certificates." : "Select one more certificate."}
          </p>
        )}
        {props.comparison && <CompareTable comparison={props.comparison} />}
      </section>
    </div>
  );
}

function FlagForm({ disabled, onFlag }: { disabled: boolean; onFlag: (note: string) => Promise<string> }) {
  const [note, setNote] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  if (disabled) return <p className="mt-2 text-sm">Flagging requires a saved certificate and 21+ confirmation.</p>;
  return (
    <form className="mt-2 max-w-xl" onSubmit={async (event) => {
      event.preventDefault();
      if (saving) return;
      setSaving(true);
      setStatus(await onFlag(note));
      setSaving(false);
    }}>
      <label className="block text-sm">Optional note
        <textarea className={fieldClass} maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
      <button type="submit" disabled={saving} className="mt-2 rounded-full border px-4 py-2 text-sm">Save flag</button>
      <p role="status" className="mt-2 text-sm">{status}</p>
    </form>
  );
}

function terpeneAmount(measure: ParsedCoa["terpenes"][number]["measure"]) {
  if (measure.unit === "%") return (measure.value ?? 0) * 10;
  if (measure.unit === "mg/g") return measure.value ?? 0;
  return 0;
}

function Detail({ parsed }: { parsed: ParsedCoa }) {
  return (
    <section className="rounded-2xl border border-[#ddd4c4] bg-white p-5 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="kicker text-[#6f2e24]">{parsed.sampleData ? "Sample data" : "Parsed certificate"}</p>
          <h2 className="mt-2 font-heading text-3xl">{coaRecordLabel(parsed)}</h2>
        </div>
      </div>
      <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
        {([
          ["Lab", parsed.labName],
          ["Strain", parsed.strainName],
          ["Batch", parsed.batchId],
          ["Lot", parsed.lotId],
          ["Test date", parsed.testDate],
          ["Source", parsed.sourceName],
        ] as const).map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs uppercase tracking-wide text-[#3d4a44]">{label}</dt>
            <dd className="mt-1 font-medium">{value || "—"}</dd>
          </div>
        ))}
      </dl>
      <h3 className="mt-6 font-heading text-xl">Cannabinoids</h3>
      <ul className="mt-3 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-5">
        {CANNABINOID_KEYS.map((key) => (
          <li key={key} className="rounded-lg border border-[#eee6d8] px-3 py-2">
            <span className="block text-xs uppercase tracking-wide text-[#3d4a44]">{CANNABINOID_LABELS[key]}</span>
            <span className="font-mono">{formatMeasure(parsed.cannabinoids[key])}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm text-[#24312c]">
        Computed total THC: {parsed.totals.thc.computed == null ? "—" : `${parsed.totals.thc.computed}${parsed.totals.thc.unit && parsed.totals.thc.unit !== "unknown" ? ` ${parsed.totals.thc.unit}` : ""}`}
        {" · "}
        Computed total CBD: {parsed.totals.cbd.computed == null ? "—" : `${parsed.totals.cbd.computed}${parsed.totals.cbd.unit && parsed.totals.cbd.unit !== "unknown" ? ` ${parsed.totals.cbd.unit}` : ""}`}
      </p>
      <h3 className="mt-6 font-heading text-xl">Terpenes</h3>
      {parsed.terpenes.length === 0 ? <p className="mt-2 text-sm">None recognized.</p> : (
        <ul className="mt-3 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {parsed.terpenes.map((terpene) => (
            <li key={terpene.name} className="flex items-center justify-between rounded-lg border border-[#eee6d8] px-3 py-2">
              <span>{terpene.name}</span>
              <span className="font-mono">{formatMeasure(terpene.measure)}</span>
            </li>
          ))}
        </ul>
      )}
      <h3 className="mt-6 font-heading text-xl">Safety panels</h3>
      <ul className="mt-3 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-5">
        {SAFETY_PANELS.map((panel) => {
          const status = parsed.safety[panel];
          return (
            <li key={panel} className="rounded-lg border border-[#eee6d8] px-3 py-2">
              <span className="block text-xs uppercase tracking-wide text-[#3d4a44]">{SAFETY_LABELS[panel]}</span>
              <span className={status === "fail" ? "font-semibold text-[#7a2e24]" : ""}>{formatSafety(status)}</span>
            </li>
          );
        })}
      </ul>
      <h3 className="mt-6 font-heading text-xl">Checks and warnings</h3>
      {parsed.flags.length === 0 && parsed.warnings.length === 0 && (
        <p className="mt-2 text-sm">No checks were flagged, and no fields were missing from the read.</p>
      )}
      <ul className="mt-3 space-y-2 text-sm">
        {parsed.flags.map((flag) => (
          <li key={`${flag.code}-${flag.message}`} className="rounded-lg bg-[#f6e7b2] px-3 py-2">{flag.message}</li>
        ))}
        {parsed.warnings.map((warning) => (
          <li key={`${warning.code}-${warning.message}`} className="rounded-lg bg-[#efeae0] px-3 py-2">{warning.message}</li>
        ))}
      </ul>
    </section>
  );
}

const GROUP_LABELS: Record<Comparison["rows"][number]["group"], string> = {
  identity: "Identity",
  cannabinoid: "Cannabinoids",
  terpene: "Terpenes",
  safety: "Safety panels",
};

function CompareTable({ comparison }: { comparison: Comparison }) {
  let previous = "";
  return (
    <div className="mt-4 overflow-x-auto rounded-xl border border-[#ddd4c4]">
      {comparison.flags.length > 0 && (
        <ul className="space-y-2 border-b border-[#ddd4c4] bg-[#f7f4ec] px-4 py-4 text-sm">
          {comparison.flags.map((flag) => (
            <li key={`${flag.id}-${flag.code}-${flag.message}`}>
              <span className="font-semibold">{flag.label}.</span> {flag.message}
            </li>
          ))}
        </ul>
      )}
      <table className="min-w-full border-collapse text-left text-sm">
        <caption className="sr-only">Side-by-side certificate comparison. Shaded cells are rows that differ.</caption>
        <thead className="bg-[#efeae0] text-xs uppercase tracking-wide text-[#3d4a44]">
          <tr>
            <th scope="col" className="px-3 py-3 font-medium">Field</th>
            {comparison.columns.map((column) => (
              <th key={column.id} scope="col" className="px-3 py-3 font-medium">
                {column.label}
                {column.sampleData ? " (sample)" : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {comparison.rows.map((row) => {
            const header = row.group !== previous;
            previous = row.group;
            return (
              <Fragment key={`${row.group}-${row.label}`}>
                {header && (
                  <tr className="bg-[#f7f4ec]">
                    <th colSpan={comparison.columns.length + 1} scope="colgroup" className="px-3 py-2 text-xs uppercase tracking-wide text-[#3d4a44]">
                      {GROUP_LABELS[row.group]}
                    </th>
                  </tr>
                )}
                <tr className="border-t border-[#eee6d8]">
                  <th scope="row" className="whitespace-nowrap px-3 py-2 font-medium">{row.label}</th>
                  {row.cells.map((cell, index) => (
                    <td
                      key={`${row.label}-${comparison.columns[index]?.id ?? index}`}
                      className={`px-3 py-2 font-mono ${cell.different ? "bg-[#f6e7b2]" : ""} ${cell.text === "Fail" ? "font-semibold text-[#7a2e24]" : ""}`}
                    >
                      {cell.text}
                    </td>
                  ))}
                </tr>
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

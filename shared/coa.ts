import { z } from "zod";

/**
 * Decarboxylation factor used on most US cannabis certificates:
 * total = neutral + 0.877 × acid form.
 */
export const DECARB_FACTOR = 0.877;

/** A test date older than this many days is flagged. It is not a legal hold time. */
export const STALE_AFTER_DAYS = 365;

export const PARSER_VERSION = 3;

const unitSchema = z.enum(["%", "mg/g", "mg/ml", "mg/unit", "unknown"]);

export const measureSchema = z.object({
  value: z.number().finite().nullable(),
  limit: z.number().finite().optional(),
  unit: unitSchema,
  raw: z.string().max(40),
});

export type Measure = z.infer<typeof measureSchema>;
export type MeasureUnit = z.infer<typeof unitSchema>;

export const CANNABINOID_KEYS = [
  "thc",
  "thca",
  "totalThc",
  "cbd",
  "cbda",
  "totalCbd",
  "cbg",
  "cbn",
  "cbc",
  "thcv",
] as const;

export type CannabinoidKey = (typeof CANNABINOID_KEYS)[number];

export const CANNABINOID_LABELS: Record<CannabinoidKey, string> = {
  thc: "THC",
  thca: "THCA",
  totalThc: "Total THC",
  cbd: "CBD",
  cbda: "CBDA",
  totalCbd: "Total CBD",
  cbg: "CBG",
  cbn: "CBN",
  cbc: "CBC",
  thcv: "THCV",
};

export const SAFETY_PANELS = [
  "pesticides",
  "heavy_metals",
  "microbials",
  "mycotoxins",
  "residual_solvents",
] as const;

export type SafetyPanel = (typeof SAFETY_PANELS)[number];
export type SafetyStatus = "pass" | "fail" | "not_tested" | "unknown";

export const SAFETY_LABELS: Record<SafetyPanel, string> = {
  pesticides: "Pesticides",
  heavy_metals: "Heavy metals",
  microbials: "Microbials",
  mycotoxins: "Mycotoxins",
  residual_solvents: "Residual solvents",
};

const totalCheckSchema = z.object({
  reported: z.number().finite().nullable(),
  computed: z.number().finite().nullable(),
  delta: z.number().finite().nullable(),
  unit: unitSchema.nullable(),
  status: z.enum(["ok", "mismatch", "skipped"]),
});

export type TotalCheck = z.infer<typeof totalCheckSchema>;

const noteSchema = z.object({
  code: z.string().max(40),
  message: z.string().max(400),
});

export type CoaNote = z.infer<typeof noteSchema>;

export const parsedCoaSchema = z.object({
  parserVersion: z.union([z.literal(1), z.literal(2), z.literal(PARSER_VERSION)]),
  sourceName: z.string().max(180),
  sourceKind: z.enum(["pdf", "text", "sample"]),
  reviewedScan: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  sampleData: z.boolean(),
  productName: z.string().max(180).nullable(),
  strainName: z.string().max(180).nullable(),
  labName: z.string().max(180).nullable(),
  batchId: z.string().max(180).nullable(),
  lotId: z.string().max(180).nullable(),
  testDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  cannabinoids: z.object({
    thc: measureSchema.nullable(),
    thca: measureSchema.nullable(),
    totalThc: measureSchema.nullable(),
    cbd: measureSchema.nullable(),
    cbda: measureSchema.nullable(),
    totalCbd: measureSchema.nullable(),
    cbg: measureSchema.nullable(),
    cbn: measureSchema.nullable(),
    cbc: measureSchema.nullable(),
    thcv: measureSchema.nullable(),
  }),
  terpenes: z.array(z.object({
    name: z.string().max(60),
    measure: measureSchema,
  })).max(20),
  safety: z.object({
    pesticides: z.enum(["pass", "fail", "not_tested", "unknown"]).nullable(),
    heavy_metals: z.enum(["pass", "fail", "not_tested", "unknown"]).nullable(),
    microbials: z.enum(["pass", "fail", "not_tested", "unknown"]).nullable(),
    mycotoxins: z.enum(["pass", "fail", "not_tested", "unknown"]).nullable(),
    residual_solvents: z.enum(["pass", "fail", "not_tested", "unknown"]).nullable(),
  }),
  totals: z.object({
    thc: totalCheckSchema,
    cbd: totalCheckSchema,
  }),
  confidence: z.number().int().min(0).max(100),
  warnings: z.array(noteSchema).max(40),
  flags: z.array(noteSchema).max(20),
}).transform(parsed => {
  // Normalize only the decoded copy. Old PDFs are not available to reparse.
  if (parsed.parserVersion >= 3) return parsed;
  const c = parsed.cannabinoids;
  for (const m of [...Object.values(c), ...parsed.terpenes.map(t => t.measure)]) {
    if (m?.value !== 0 || !/^(?:<|N\/?D\b|N\/?T\b|B?LOQ\b|not detected)/i.test(m.raw.trim())) continue;
    m.value = null;
    const bound = m.raw.match(/^<\s*(\d*\.?\d+)/);
    if (bound) m.limit = Number(bound[1]);
  }
  for (const key of ["thc", "cbd"] as const) {
    const total = key === "thc" ? c.totalThc : c.totalCbd;
    const acid = key === "thc" ? c.thca : c.cbda;
    if (![c[key], acid, total].some(m => m?.value === null)) continue;
    parsed.totals[key] = { reported: total?.value ?? null, computed: null, delta: null,
      unit: total?.unit ?? null, status: "skipped" };
    parsed.flags = parsed.flags.filter(f => f.code !== "total_" + key + "_mismatch");
    parsed.warnings = parsed.warnings.filter(f => !f.code.startsWith("total_" + key + "_"));
  }
  return parsed;
});

export type ParsedCoa = z.infer<typeof parsedCoaSchema>;

export type CoaLibraryRecord = {
  id: string;
  serverId: string | null;
  parsed: ParsedCoa;
};

export type ParseCoaOptions = {
  sourceName?: string;
  sourceKind?: ParsedCoa["sourceKind"];
  /** Used for the stale-date check. Defaults to the current time. */
  today?: Date;
  /** Distinguishes an empty PDF text layer from a short paste. */
  emptyReason?: "pdf" | "text";
};

type Span = { start: number; end: number };

const ANALYTE_STOP =
  /\b(?:total(?:\s+potential)?(?:\s+delta-?9)?\s+thc|total(?:\s+potential)?\s+cbd|delta-?9(?:[-\s]*thc-?a|thc)|d9[-\s]*thc|thc-?a|thc-?v|thc|cbd-?a|cbd|cbg-?a|cbg|cbn-?a|cbn|cbc-?a|cbc|myrcene|limonene|caryophyllene|linalool|pinene|humulene|terpinolene|ocimene|bisabolol|camphene|geraniol|nerolidol|eucalyptol|cineole|valencene|guaiol|terpineol|fenchol|borneol|carene|pesticides?|heavy\s+metals?|microbials?|mycotoxins?|residual\s+solvents?)\b/i;

const PANEL_STOP =
  /\b(?:pesticides?|heavy\s+metals?|microbials?|microbiology|mycotoxins?|aflatoxin|ochratoxin|residual\s+solvents?)\b/i;

export function roundTo(value: number, places = 3): number {
  return Number(value.toFixed(places));
}

export function computedCannabinoidTotal(neutral: number, acid: number): number {
  return roundTo(neutral + DECARB_FACTOR * acid, 3);
}

export function totalsDisagree(reported: number, computed: number): boolean {
  const delta = Math.abs(roundTo(reported - computed, 3));
  const tolerance = Math.max(0.15, Math.abs(reported) * 0.01);
  return delta > roundTo(tolerance, 3);
}

export function daysBefore(isoDate: string, today: Date): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const then = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const now = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  if (Number.isNaN(then)) return null;
  return Math.round((now - then) / 86400000);
}

export function isStaleTestDate(isoDate: string, today = new Date()): boolean {
  const age = daysBefore(isoDate, today);
  return age != null && age > STALE_AFTER_DAYS;
}

export function normalizeCoaText(input: string): string {
  return input
    .replace(/\u0000/g, "")
    .replace(/\u00a0/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/\f/g, "\n")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/[Δδ]/g, "delta")
    .replace(/[αΑ]/g, "alpha")
    .replace(/[βΒ]/g, "beta")
    .split("\n")
    .map((line) => line.replace(/[ \t]{2,}/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function formatMeasure(measure: Measure | null): string {
  if (!measure) return "—";
  if (/^(?:N\/?D|< *(?:LOQ|LOD|MRL))$/i.test(measure.raw)) return measure.raw.toUpperCase();
  if (measure.value === null) return measure.raw;
  const text = roundTo(measure.value, 3).toString();
  if (measure.unit === "unknown") return text;
  return `${text} ${measure.unit}`;
}

export function formatSafety(status: SafetyStatus | null): string {
  if (status === "pass") return "Pass";
  if (status === "fail") return "Fail";
  if (status === "not_tested") return "Not tested";
  if (status === "unknown") return "Status unread";
  return "Not on certificate";
}

export function coaRecordLabel(parsed: ParsedCoa): string {
  return parsed.productName || parsed.strainName || parsed.sourceName || "Untitled certificate";
}

function methodTestingProfile(text: string) {
  if (!/^Method Testing Laboratories\s*$/im.test(text) || !/\b(?:TESTED SUMMARY|SUMMARY TESTED)\b/i.test(text)) return null;

  const heading = text.match(/^.*Completion Date:.*Product Name:.*$/im)?.[0] ?? "";
  const product = heading.match(/Product Name:\s*(.+?)\s+(?=\d{1,2}\/\d{1,2}\/\d{4}\b)/i)?.[1] ?? heading.match(/Product Name:[ \t]*(.+)$/i)?.[1];
  const date = heading.match(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/)?.[0];
  const batch = text.match(/\bBatch #:[ \t]*(?!Sampled Gross Weight:)([\w-]+)/im)?.[1]
    ?? text.match(/^Batch #:[^\n]*?\s([\w-]+)\s*$/im)?.[1];
  const lot = text.match(/\bLot ID:[ \t]*([\w-]+)/im)?.[1];
  return {
    productName: product ? cleanToken(product) : null,
    labName: "Method Testing Laboratories",
    batchId: batch ?? null,
    lotId: lot ?? null,
    testDate: date ? parseDateToken(date) : null,
  };
}

type LabLayout = {
  labName: string;
  productName?: string | null;
  strainName?: string | null;
  batchId?: string | null;
  lotId?: string | null;
  testDate?: string | null;
};

function otherLabProfile(text: string): LabLayout | null {
  const field = (pattern: RegExp) => cleanToken(text.match(pattern)?.[1] ?? "");
  const date = (pattern: RegExp) => parseDateToken(field(pattern) ?? "");

  if (/^(?:Certificate of Analysis[ \t]+)?Green Analytics West Virginia\b/im.test(text) && /\bMETRC ID:/i.test(text)) {
    return {
      labName: "Green Analytics West Virginia",
      productName: field(/\bItem Name:?[ \t]+(.+?)(?=[ \t]+(?:Sample Received:|Quantity\b)|$)/im),
      batchId: field(/\bMETRC ID:[ \t]*([\w-]+)/i),
      testDate: date(/\bDate Tested[ \t]+([^\n]+)/i),
    };
  }
  if (/\bacslab(?:cannabis)?\.com\b/i.test(text) && /\bCompletion Date:/i.test(text)) {
    return {
      labName: "ACS Laboratory",
      productName: field(/^([^\n]+)\n[ \t]*Sample Matrix:/im),
      strainName: field(/\bCultivars:[ \t]*(.+?)(?=[ \t]+Production Date:|$)/im),
      batchId: field(/^Batch #[ \t]*:?[ \t]*([\w-]+)/im),
      lotId: field(/\bLot ID:[ \t]*(.+?)(?=[ \t]+Cultivation Date:|$)/im),
      testDate: date(/\bCompletion Date:[ \t]*([^\n]+)/i),
    };
  }
  if (/\bSample MTL #:/i.test(text) && /\bMethod Testing Labs\b/i.test(text)) {
    return {
      labName: "Method Testing Laboratories",
      productName: field(/\bProduct Name:[ \t]*(.+?)(?=[ \t]+Batch Client #|$)/im),
      strainName: field(/\bCultivars:[ \t]*([^\n]+)/i),
      batchId: field(/\bBatch Client #[ \t]*:?[ \t]*([\w-]+)/i),
      lotId: field(/\bLot ID:[ \t]*([\w-]+)/i),
      testDate: date(/\b(?:Completion Date|Report Date|Date Tested):?[ \t]+([^\n]+)/i)
        ?? date(/\bLab Director[ \t]+(\d{1,2}\/\d{1,2}\/20\d{2})\b/i),
    };
  }
  if (/\b(?:Modern[ \t]*Canna|moderncanna\.com)\b/i.test(text) && /\bANALYSIS SUMMARY\b/i.test(text)) {
    const completion = field(/\bCompleted:[ \t]*(\d{1,2}\/\d{1,2}\/\d{2,4})\b/i);
    return {
      labName: "Modern Canna",
      productName: field(/^[ \t]*Product Name:[ \t]*(.+?)(?=[ \t]+(?:Units Sampled|Completed):|$)/im)
        ?? field(/^(.+?)[ \t]+Product Name:[ \t]*$/im),
      strainName: field(/\bSample Alias:[ \t]*(.+?)(?=[ \t]+Lab ID:|$)/im)
        ?? field(/\bCultivar:[ \t]*(.+?)(?=[ \t]+Batch Unit Size:|$)/im)
        ?? field(/^(.+?)[ \t]+Cultivar:[ \t]*$/im),
      batchId: field(/^([\w-]+)[ \t]+Batch Name:[ \t]*$/im)
        ?? field(/^(\d+_\d+)(?=[ \t]|$)/m)
        ?? field(/^Batch:[ \t]*([\w-]+)/im),
      testDate: parseDateToken(completion?.replace(/\/(\d{2})$/, "/20$1") ?? ""),
    };
  }
  if (/\bsclabs\.com\b/i.test(text) && /\bCANNABINOID TEST RESULTS\b/i.test(text)) {
    return {
      labName: "SC Labs",
      batchId: field(/\bBatch Number:[ \t]*([\w-]+)(?!\w)/i),
      testDate: date(/\bCANNABINOID TEST RESULTS[ \t]*[-–:][ \t]*([^\n]+)/i),
    };
  }
  if (/\buscannalytics\.com\b/i.test(text) && /\bRegulatory Compliance Testing\b/i.test(text)) {
    return {
      labName: "US Cannalytics",
      productName: field(/^([^\n]+)\n[ \t]*Sample ID:/im),
      batchId: field(/\bBatch[ \t]*#:[ \t]*([\w-]+)/i),
      lotId: field(/\bLot ID:[ \t]*([\w-]+)/i),
      testDate: date(/\bCompleted:[ \t]*([^\n]+)/i),
    };
  }
  if (/^Kaycha Labs$/im.test(text)) {
    return { labName: "Kaycha Labs", batchId: field(/^Batch #:? (\S+)/im) ?? field(/^Metrc # (\S+)/im),
      testDate: parseDateToken((field(/\bCompleted: (\d{2}\/\d{2}\/\d{2})\b/i) ?? "").replace(/\/(\d{2})$/, "/20$1")) };
  }
  if (/\bresults\.botanacor\.com\b/i.test(text)) return { labName: "Botanacor Laboratories" };
  if (/\bin(?:fi)?nitecal\.com\b/i.test(text)) return { labName: "Infinite Chemical Analysis Labs" };
  if (/\banresco\.com\b/i.test(text)) {
    return { labName: "Anresco Laboratories", batchId: field(/^Lot #: (\S+)/im), testDate: date(/\bDate Reported: ([^\n]+)/i) };
  }
  if (/\bmcrlabs\.com\b/i.test(text)) {
    return {
      labName: "MCR Labs",
      productName: field(/^\s*Sample ID\s*#\s+Sample Name\s+Matrix\s+Sample Type\s+Date Received[^\S\n]*\n[ \t]*S\d+-\d+[ \t]+([^\n]+?)[ \t]+(?:Flower|Concentrate|Edible|Pre-Roll|Topical|Tincture)[ \t]+(?:Adult Use|Medical)[ \t]+\d{1,2}\/\d{1,2}\/\d{2,4}[ \t]*$/im),
      batchId: field(/\b(MCR-[\w-]+) Rev\./i),
      testDate: date(/\bCannabinoid Profile \[[^\]]+\][^\n]*?Test Date: ([^\n]+)/i),
    };
  }
  return null;
}


const LAB_NUMBER = String.raw`(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?`;
const LAB_RESULT = String.raw`(?:< *(?:LOQ|MRL|LOD)|N/?D|${LAB_NUMBER})`;
const LAB_STATUS = String.raw`(?:not tested|not analyzed|pass(?:ed)?|fail(?:ed)?)`;
const LAB_PANEL = String.raw`(?:pesticides|heavy metals|microbials|mycotoxins|residual solvents)`;

const LAB_CANNABINOIDS: Record<CannabinoidKey, string> = {
  thc: String.raw`(?:THC|d9-THC|delta[- ]*9[- ]+THC)`,
  thca: 'THC-?A(?:-A)?',
  totalThc: 'Total (?:Active )?THC',
  cbd: 'CBD',
  cbda: 'CBD-?A',
  totalCbd: 'Total (?:Active )?CBD',
  cbg: 'CBG',
  cbn: 'CBN',
  cbc: 'CBC',
  thcv: 'THCV',
};

function percentResult(raw: string): Measure {
  const value = Number(raw.replace(/,/g, ""));
  return { value: Number.isFinite(value) ? value : null, unit: "%", raw: Number.isFinite(value) ? raw + "%" : raw };
}

function readLabResults(text: string, lab: string) {
  const cannabinoids: Partial<Record<CannabinoidKey, Measure>> = {};
  const terpenes: { name: string; measure: Measure }[] = [];
  const lines = text.replace(/∆/g, "delta").split("\n");
  if (lab === "SC Labs") {
    for (let index = 1; index < lines.length; index += 1) {
      if (lines[index - 1] !== "9") continue;
      lines[index] = lines[index].replace(/^(?:Total CBD \(CBD\+0\.877\*CBDa\) )?delta +-THC (?=\d)/i, "delta 9-THC ");
    }
  }
  const variants: Record<string, { potency: string; terpenes: string; embedded?: boolean }> = {
    "Kaycha Labs": {
      potency: "",
      terpenes: "",
      embedded: true,
    },
    "Botanacor Laboratories": {
      potency: "",
      terpenes: "",
    },
    "Anresco Laboratories": {
      potency: `(?:${LAB_NUMBER}|-) +(?:${LAB_NUMBER}|-) +${LAB_RESULT} +${LAB_RESULT} +(${LAB_RESULT}) +(?:-|${LAB_NUMBER})`,
      terpenes: "",
    },
    "Infinite Chemical Analysis Labs": {
      potency: `${LAB_NUMBER} +${LAB_NUMBER} +(${LAB_RESULT}) +(?:< *1|${LAB_RESULT})`,
      terpenes: `${LAB_NUMBER} +${LAB_NUMBER} +(${LAB_RESULT}) +${LAB_RESULT}`,
      embedded: true,
    },
    "MCR Labs": {
      potency: `(?:delta *9[- ]+)?[a-z][a-z -]*? +(${LAB_RESULT})%? +(?:${LAB_RESULT})%?`,
      terpenes: `(${LAB_RESULT}) +${LAB_RESULT} +${LAB_NUMBER} +${LAB_NUMBER} +${LAB_NUMBER} +${LAB_NUMBER}`,
    },
    "Method Testing Laboratories": {
      potency: `${LAB_NUMBER} +${LAB_RESULT} +(${LAB_RESULT})`,
      terpenes: `${LAB_RESULT} +(${LAB_RESULT})`,
      embedded: true,
    },
    "Green Analytics West Virginia": {
      potency: `${LAB_NUMBER} +(${LAB_RESULT}) +${LAB_RESULT}`,
      terpenes: `${LAB_NUMBER} +(${LAB_RESULT}) +${LAB_RESULT}`,
    },
    "ACS Laboratory": {
      potency: `(?:${LAB_NUMBER} +){3}${LAB_RESULT} +(${LAB_RESULT})`,
      terpenes: `${LAB_NUMBER} +(${LAB_NUMBER}) *%`,
      embedded: true,
    },
    "Modern Canna": {
      potency: `(${LAB_RESULT})(?= +(?:${LAB_RESULT})(?: |$))`,
      terpenes: `(${LAB_RESULT})`,
      embedded: true,
    },
    "SC Labs": {
      potency: `${LAB_NUMBER} */ *${LAB_NUMBER} +(?:±${LAB_NUMBER}|N/A) +${LAB_RESULT} +(${LAB_RESULT})`,
      terpenes: `${LAB_NUMBER} */ *${LAB_NUMBER} +(?:±${LAB_NUMBER}|N/A) +${LAB_RESULT} +(${LAB_RESULT})`,
    },
    "US Cannalytics": {
      potency: `${LAB_NUMBER} +(${LAB_RESULT}) +${LAB_RESULT}`,
      terpenes: `${LAB_NUMBER} +(${LAB_RESULT}) +${LAB_RESULT}`,
      embedded: true,
    },
  };
  const format = variants[lab];
  if (!format) return null;

  function readRow(label: string, cells: string, candidates: string[], embedded = false): Measure | undefined {
    const pattern = new RegExp(`${embedded ? "(?:^| )" : "^"}(?:${label}) +${cells}(?= |$)`, "i");
    for (const line of candidates) {
      const result = pattern.exec(line)?.[1];
      if (result) return percentResult(result);
    }
  }

  const modernSummary = lab === "Modern Canna" ? lines.findIndex((line) => /^analysis summary/i.test(line)) : -1;
  const modernPotency = lab === "Modern Canna" ? lines.findIndex((line) => /^potency by /i.test(line)) : -1;
  const nextSection = lines.findIndex((line, index) => index > modernPotency && /^\w.+ by /i.test(line));
  const modernDetailed = modernPotency >= 0
    ? lines.slice(modernPotency + 1, nextSection < 0 ? undefined : nextSection)
    : [];
  const potencyRows = modernSummary < 0 ? lines : lines.slice(0, modernSummary);

  const kaychaResults = lab === "Kaycha Labs" ? readKaychaPotency(lines) : null;
  for (const key of CANNABINOID_KEYS) {
    const label = LAB_CANNABINOIDS[key];
    const total = key === "totalThc" || key === "totalCbd";
    if (kaychaResults) {
      cannabinoids[key] = kaychaResults[key];
    } else if (lab === "Botanacor Laboratories") {
      const parenthetical = key === "thca" ? "THCA-A" : key === "thc" ? "Delta 9-THC" : label;
      const row = total ? `Total Potential ${key === "totalThc" ? "THC" : "CBD"}\\*{0,2}` : `[^()]+ \\((?:${parenthetical})\\)`;
      const cells = total ? `${LAB_RESULT} +(${LAB_RESULT})` : `${LAB_NUMBER} +${LAB_NUMBER} +${LAB_RESULT} +(${LAB_RESULT})`;
      const result = readRow(row, cells, lines);
      if (result) cannabinoids[key] = { ...result, unit: "mg/g", raw: result.raw.replace(/%$/, " mg/g") };
    } else if (lab === "MCR Labs" && total) {
      cannabinoids[key] = readRow(label + String.raw` += +[^()]+\([^)]*\)`, `(${LAB_RESULT})%? +(?:N/A|${LAB_RESULT})`, lines);
    } else if (lab === "Anresco Laboratories") {
      const analyte = key === "thc" ? "delta *9[- ]+THC" : label;
      cannabinoids[key] = readRow(analyte + String.raw`\*?`, format.potency, lines);
    } else if (total && lab === "Method Testing Laboratories") {
      const heading = lines.findIndex((line) => /^Total THC:? +Total CBD:? +Total Cannabinoids:?$/i.test(line));
      const figures = lines[heading + 1]?.match(new RegExp(`^(${LAB_RESULT}) *% +(${LAB_RESULT}) *% +${LAB_RESULT} *%`, "i"));
      if (heading >= 0 && figures) cannabinoids[key] = percentResult(figures[key === "totalThc" ? 1 : 2]);
      if (key === "totalThc" && !cannabinoids[key]) {
        const alignedRow = new RegExp(`^(${LAB_NUMBER})% +- +${LAB_NUMBER}%$`, "i");
        const alignedThc = heading >= 0 ? alignedRow.exec(lines[heading + 1] ?? "")?.[1] : undefined;
        if (alignedThc) cannabinoids[key] = percentResult(alignedThc);
        const summary = lines.findIndex((line) => /^Potency Tested Potency Summary$/i.test(line));
        const compactHeading = lines.findIndex((line) => /^Total THC Total THC Label Claim Total Cannabinoids$/i.test(line));
        const compactRow = new RegExp(`^(${LAB_NUMBER})% +N/A +${LAB_NUMBER}%$`, "i");
        if (!cannabinoids[key] && summary >= 0 && compactHeading > summary && compactHeading < summary + 8) {
          const value = lines.slice(compactHeading + 1, compactHeading + 5)
            .map((line) => compactRow.exec(line)?.[1]).find(Boolean);
          if (value) cannabinoids[key] = percentResult(value);
        }
        const labels = lines.findIndex((line, index) => index > summary && index < summary + 8 && /\bTotal THC(?:\/Unit)? THC Label Claim\b/i.test(line));
        const percent = new RegExp(`(?:^|mg/unit +)(${LAB_NUMBER})% +(?![0-9.]+% +At Dry Weight)(?:[0-9,.]+ mg |N/A )`, "i");
        if (!cannabinoids[key] && summary >= 0 && labels > summary) {
          const result = lines.slice(labels + 1, labels + 5).map((line) => percent.exec(line)?.[1]).find(Boolean);
          if (result) cannabinoids[key] = percentResult(result);
        }
      }
    } else if (total && lab === "SC Labs") {
      cannabinoids[key] = readRow(label + ":", `(${LAB_NUMBER}) *%`, lines);
    } else if (total && lab === "ACS Laboratory") {
      cannabinoids[key] = readRow(label, `(?:${LAB_NUMBER} +)?${LAB_RESULT} +(${LAB_RESULT})`, lines);
    } else if (total && lab === "US Cannalytics") {
      cannabinoids[key] = readRow(label, `(${LAB_RESULT}) +${LAB_RESULT}`, lines);
    } else if (lab === "Modern Canna") {
      cannabinoids[key] = readRow(label, `(${LAB_RESULT}) +${LAB_NUMBER} +${LAB_NUMBER} +${LAB_NUMBER}`, modernDetailed, true);
      if (key === "totalThc" || key === "totalCbd") {
        const header = potencyRows.findIndex((line) => /^Total CBD Total THC Total Cannabinoids Total Terpenes$/i.test(line));
        const summaries = potencyRows[header + 1]?.match(new RegExp(`^(${LAB_RESULT})%?(?: *\\([^)]+\\))? +(${LAB_RESULT})%?(?: *\\([^)]+\\))? +${LAB_NUMBER}%`, "i"));
        const summary = header >= 0 ? summaries?.[key === "totalCbd" ? 1 : 2] : undefined;
        if (summary) cannabinoids[key] ??= percentResult(summary);
        const beforeLabel = potencyRows.map((line) => new RegExp(`^(${LAB_RESULT})% +${label}$`, "i").exec(line)?.[1]).find(Boolean);
        if (beforeLabel) cannabinoids[key] ??= percentResult(beforeLabel);
      } else {
        cannabinoids[key] ??= readRow(label, format.potency, potencyRows);
        cannabinoids[key] ??= readRow(label, `(${LAB_RESULT}) *%`, potencyRows);
        const row = potencyRows.findIndex((line) => new RegExp(`^${label}$`, "i").test(line));
        const splitResult = (key === "thc" ? potencyRows[row + 1] : key === "thca" ? potencyRows[row - 1] : undefined)
          ?.match(new RegExp(`^(${LAB_RESULT})%(?: |$)`, "i"))?.[1];
        if (row >= 0 && splitResult) cannabinoids[key] ??= percentResult(splitResult);
      }
    } else {
      cannabinoids[key] = readRow(label, format.potency, potencyRows, lab === "Infinite Chemical Analysis Labs" && key !== "thc" && key !== "thca");
    }
  }
  const terpeneRows = lab === "Modern Canna" ? potencyRows : lines;
  for (const {name, pattern} of TERPENE_SPECS) {
    if (name === "Pinene") continue;
    const label = name === "beta-Caryophyllene" ? `(?:[et]-|trans[- ]+)?(?:${pattern.source})` : pattern.source;
    let measure: Measure | undefined;
    if (lab === "Kaycha Labs") {
      const tested = "(?:tested|pass(?:ed)?|fail(?:ed)?)";
      measure = readRow(label, `${LAB_NUMBER} +${LAB_NUMBER} +${tested} +(${LAB_RESULT}) +${LAB_RESULT}`, lines, true)
        ?? readRow(label, `${LAB_NUMBER} +(?:${tested} +)?${LAB_RESULT} +(${LAB_RESULT})`, lines, true);
    } else if (format.terpenes) {
      measure = readRow(label, format.terpenes, terpeneRows, format.embedded);
    }
    if (measure) terpenes.push({ name, measure });
  }
  return {
    cannabinoids,
    terpenes: terpenes.sort((a, b) => (b.measure.value ?? -1) - (a.measure.value ?? -1)).slice(0, 20),
    safety: readLabSafety(lines, lab),
  };
}

function readKaychaPotency(lines: string[]): Partial<Record<CannabinoidKey, Measure>> {
  const results: Partial<Record<CannabinoidKey, Measure>> = {};
  const index = lines.findIndex((line, position) => /^% [^%]+$/.test(line) && /^mg\/g /i.test(lines[position + 1] ?? ""));
  if (index < 1) return results;
  const labels = lines[index - 1].split(" ");
  const cells = lines[index].slice(2).match(new RegExp(LAB_RESULT, "gi"));
  if (labels.length !== cells?.length) return results;
  for (const key of CANNABINOID_KEYS) {
    const label = new RegExp(`^(?:${LAB_CANNABINOIDS[key]})$`, "i");
    const cell = cells[labels.findIndex((name) => label.test(name))];
    if (cell) results[key] = percentResult(cell);
  }
  const heading = lines.findIndex((line) => /^Total THC Total CBD(?: Total Cannabinoids| Q\d+)?$/i.test(line));
  if (heading >= 0 && heading < index) {
    const row = lines.slice(heading + 1, index).find((line) => /^\d.*%/.test(line));
    const totals = row?.match(new RegExp(`^(${LAB_RESULT}) *% +(${LAB_RESULT})%?(?= |$)`, "i"));
    if (totals) {
      results.totalThc = percentResult(totals[1]);
      results.totalCbd = percentResult(totals[2]);
    }
  }
  return results;
}

function readLabSafety(lines: string[], lab: string): ParsedCoa["safety"] {
  const safety: ParsedCoa["safety"] = {
    pesticides: null, heavy_metals: null, microbials: null, mycotoxins: null, residual_solvents: null,
  };
  function set(panel: string, label: string) {
    const key = panel.toLowerCase().replace(/ /g, "_") as SafetyPanel;
    const status = readSafety(label);
    if (status === "fail" || !safety[key] || (status === "not_tested" && safety[key] === "pass")) {
      safety[key] = status;
    }
  }

  if (lab === "ACS Laboratory") {
    const heading = lines.findIndex((line) => /^Potency Terpenes Heavy Metals Mycotoxins Pesticides$/i.test(line));
    const statusRow = new RegExp(`^(?:Tested|Not Tested) +(?:Tested|Not Tested) +(${LAB_STATUS}) +(${LAB_STATUS}) +(${LAB_STATUS})$`, "i");
    const statuses = heading >= 0 ? statusRow.exec(lines[heading + 1] ?? "") : null;
    if (statuses) {
      set("heavy metals", statuses[1]);
      set("mycotoxins", statuses[2]);
      set("pesticides", statuses[3]);
    }
  } else if (lab === "Modern Canna") {
    const heading = lines.findIndex((line) => /^analysis summary/i.test(line));
    const end = lines.findIndex((line, index) => index > heading && /^potency by /i.test(line));
    const pairs = new RegExp(`\\b(${LAB_PANEL}) +(${LAB_STATUS})(?= |$)`, "gi");
    for (const line of heading >= 0 ? lines.slice(heading + 1, end < 0 ? undefined : end) : []) {
      for (const [, panel, status] of Array.from(line.matchAll(pairs))) set(panel, status);
    }
  } else if (lab === "Kaycha Labs") {
    const index = lines.findIndex((line) => /^Pesticides? Heavy Metals Microbials? Mycotoxins\b/i.test(line));
    const summaryStatuses = new RegExp(`^(${LAB_STATUS}) +(${LAB_STATUS}) +(${LAB_STATUS}) +(${LAB_STATUS})(?: +(${LAB_STATUS}))?`, "i");
    const statuses = index >= 0 ? summaryStatuses.exec(lines[index + 1] ?? "") : null;
    if (statuses) {
      ["pesticides", "heavy metals", "microbials", "mycotoxins"].forEach((panel, position) => set(panel, statuses[position + 1]));
      if (statuses[5] && /Mycotoxins Solvents\b/i.test(lines[index])) set("residual solvents", statuses[5]);
    }
  } else if (lab === "Infinite Chemical Analysis Labs" || lab === "MCR Labs") {
    const panels = lab === "MCR Labs" ? [
      [/^Pesticides Screen PS /i, "pesticides"],
      [/^Heavy Metals Screen HM /i, "heavy metals"],
      [/^Microbiological Screen MB /i, "microbials"],
      [/^Mycotoxins Screen MY /i, "mycotoxins"],
      [/^RS TM-\S+ Residual solvents /i, "residual solvents"],
    ] as const : SAFETY_PANELS.map((key) => [new RegExp(`^${SAFETY_LABELS[key]} `, "i"), SAFETY_LABELS[key]] as const);
    const ending = new RegExp(` (${LAB_STATUS})$`, "i");
    for (const [prefix, panel] of panels) {
      for (const line of lines) {
        if (prefix.test(line)) {
          const status = ending.exec(line)?.[1];
          if (status) set(panel, status);
        }
      }
    }
  } else if (lab === "US Cannalytics") {
    const test = new RegExp(`^(${LAB_PANEL}) +(?:\\d+ +)?/ +\\d+ .+ +(${LAB_STATUS})$`, "i");
    for (const line of lines) {
      const row = test.exec(line);
      if (row) set(row[1], row[2]);
    }
  } else if (lab === "Green Analytics West Virginia") {
    for (const [names, panels] of [
      [/\bPesticides Mycotoxins$/i, ["pesticides", "mycotoxins"]],
      [/\bHeavy Metals Microbials$/i, ["heavy metals", "microbials"]],
      [/\bWater Activity (?:Residual )?Solvents$/i, [null, "residual solvents"]],
    ] as const) {
      const start = lines.findIndex((line) => names.test(line));
      if (start < 0) continue;
      const statusPair = new RegExp(`(?:^| )(${LAB_STATUS}) +(${LAB_STATUS})$`, "i");
      for (const line of lines.slice(start + 1, start + 5)) {
        if (/\b(?:Pesticides Mycotoxins|Heavy Metals Microbials|Water Activity (?:Residual )?Solvents|Moisture Content Foreign Matter)$/i.test(line)) break;
        const row = statusPair.exec(line);
        if (!row) continue;
        panels.forEach((panel, index) => { if (panel) set(panel, row[index + 1]); });
        break;
      }
    }
  } else if (lab === "Method Testing Laboratories") {
    const panelRows = [
      [/^Potency Terpenes Pesticides Heavy Metals Total Contaminant Residual Solvents$/i,
        [null, null, "pesticides", "heavy metals", null, "residual solvents"]],
      [/^Potency Terpenes Pesticides Heavy Metals Residual Total Aerobic$/i,
        [null, null, "pesticides", "heavy metals", null, "residual solvents", null]],
      [/^Mycotoxins Microbials Total Yeast Filth and Foreign Water Activity Moisture Homogeneity$/i,
        ["mycotoxins", "microbials", null, null, null, null, null]],
      [/^Mycotoxins Microbials Total Yeast and Filth and Foreign Water Activity Moisture$/i,
        ["mycotoxins", "microbials", null, null, null, null]],
    ] as const;
    for (const [labels, panels] of panelRows) {
      const index = lines.findIndex((line) => labels.test(line));
      if (index < 1) continue;
      const statusLine = (lines[index - 1] === "Total" ? lines[index - 2] : lines[index - 1])?.replace(/(?:\b[A-Z] ){2,}[A-Z]\b/g, (raw) => raw.replace(/ /g, ""))
        .replace(/NOTTESTED/gi, "Not Tested");
      const statuses = statusLine?.match(/not tested|tested|passed|failed/gi);
      if (statuses?.length !== panels.length) continue;
      panels.forEach((panel, position) => { if (panel) set(panel, statuses[position]); });
    }
  }
  for (const panel of SAFETY_PANELS) {
    const label = SAFETY_LABELS[panel];
    if (safety[panel] == null && lines.some((line) => new RegExp(`\\b${label}\\b`, "i").test(line))) {
      safety[panel] = "unknown";
    }
  }
  return safety;
}

export function parseCoaText(input: string, options: ParseCoaOptions = {}): ParsedCoa {
  const today = options.today ?? new Date();
  const text = normalizeCoaText(input);
  const letters = text.replace(/[^a-z0-9]/gi, "");
  const sourceName = (options.sourceName ?? "").trim().slice(0, 180) || "Pasted text";
  const sourceKind = options.sourceKind ?? "text";
  const sampleData = /synthetic sample|not a real laboratory|fictional/i.test(text);

  if (letters.length < 20) {
    return emptyParsed({
      sourceName,
      sourceKind,
      sampleData,
      message: options.emptyReason === "pdf"
        ? "No selectable text was found. Scans need local OCR and review. Paste the certificate text, or upload a PDF with a text layer."
        : "There isn't enough text to read a certificate.",
    });
  }

  const profile = methodTestingProfile(text);
  const layout = profile ? null : otherLabProfile(text);
  const productName = profile ? profile.productName : layout?.productName ?? labeledValue(text, ["product name", "product/strain", "sample name", "item name", "product"]);
  const strainName = layout?.strainName ?? labeledValue(text, ["strain name", "strain", "cultivar", "variety"]);
  const labName = profile?.labName ?? layout?.labName ?? labeledValue(text, ["testing laboratory", "laboratory", "tested by", "issued by", "lab name", "lab"]);
  let batchId = profile ? profile.batchId : layout?.batchId ?? labeledValue(text, ["batch/lot", "batch number", "batch id", "batch no", "batch #", "batch"]);
  let lotId = profile ? profile.lotId : layout?.lotId ?? labeledValue(text, ["lot number", "lot id", "lot no", "lot #", "lot"]);
  if (batchId && lotId && batchId === lotId) lotId = null;
  if (batchId && !lotId) {
    const parts = batchId.split(/\s*\/\s*/);
    if (parts.length === 2 && parts[0] && parts[1] && !/lot/i.test(parts[0])) {
      batchId = cleanToken(parts[0]);
      lotId = cleanToken(parts[1]);
    }
  }
  const testDate = profile ? profile.testDate : layout?.testDate ?? parseDateToken(labeledValue(text, [
    "date tested",
    "test date",
    "tested date",
    "analysis date",
    "date of analysis",
    "report date",
    "date reported",
  ]) ?? "") ?? findLooseDate(text);

  const taken: Span[] = [];
  const cannabinoids = {
    totalThc: takeMeasure(text, /\btotal(?:\s+potential)?(?:\s+delta-?9)?\s+thc\b/gi, taken),
    totalCbd: takeMeasure(text, /\btotal(?:\s+potential)?\s+cbd\b/gi, taken),
    thca: takeMeasure(text, /\b(?:delta-?9[-\s]*)?thc-?a\b/gi, taken),
    thcv: takeMeasure(text, /\bthc-?v\b/gi, taken),
    thc: takeMeasure(text, /\b(?:delta-?9[-\s]*|d9[-\s]*)?thc\b/gi, taken),
    cbda: takeMeasure(text, /\bcbd-?a\b/gi, taken),
    cbd: takeMeasure(text, /\bcbd\b/gi, taken),
    cbg: takeMeasure(text, /\bcbg\b/gi, taken),
    cbn: takeMeasure(text, /\bcbn\b/gi, taken),
    cbc: takeMeasure(text, /\bcbc\b/gi, taken),
  };

  const labResults = labName && (profile || layout) ? readLabResults(text, labName) : null;
  if (labResults) {
    for (const key of CANNABINOID_KEYS) cannabinoids[key] = labResults.cannabinoids[key] ?? null;
  }
  const warnings: CoaNote[] = [];
  if (!labResults && !cannabinoids.cbg) {
    const acid = takeMeasure(text, /\bcbg-?a\b/gi, taken);
    if (acid) {
      cannabinoids.cbg = acid;
      warnings.push({ code: "acid_alias", message: "CBG was read from the acid form (CBGA)." });
    }
  }

  const terpenes = labResults?.terpenes ?? readTerpenes(text, taken);
  const safety = labResults?.safety ?? {
    pesticides: readPanel(text, /\bpesticides?\b/gi),
    heavy_metals: readPanel(text, /\bheavy\s+metals?\b/gi),
    microbials: readPanel(text, /\b(?:microbials?|microbiology|microbiological)\b/gi),
    mycotoxins: readPanel(text, /\b(?:mycotoxins?|aflatoxins?|ochratoxins?)\b/gi),
    residual_solvents: readPanel(text, /\bresidual\s+solvents?\b/gi),
  };

  const totals = {
    thc: checkTotal(cannabinoids.thc, cannabinoids.thca, cannabinoids.totalThc, "THC", "THCA", warnings),
    cbd: checkTotal(cannabinoids.cbd, cannabinoids.cbda, cannabinoids.totalCbd, "CBD", "CBDA", warnings),
  };

  const flags: CoaNote[] = [];
  if (totals.thc.status === "mismatch" && totals.thc.reported != null && totals.thc.computed != null) {
    flags.push({
      code: "total_thc_mismatch",
      message: totalMismatchMessage("THC", "THCA", totals.thc),
    });
  }
  if (totals.cbd.status === "mismatch" && totals.cbd.reported != null && totals.cbd.computed != null) {
    flags.push({
      code: "total_cbd_mismatch",
      message: totalMismatchMessage("CBD", "CBDA", totals.cbd),
    });
  }
  if (testDate && isStaleTestDate(testDate, today)) {
    flags.push({
      code: "stale_test_date",
      message: `Test date ${testDate} is more than ${STALE_AFTER_DAYS} days before today.`,
    });
  }
  if (testDate && (daysBefore(testDate, today) ?? 0) < -1) {
    warnings.push({ code: "future_test_date", message: `Test date ${testDate} is after today.` });
  }

  for (const panel of SAFETY_PANELS) {
    const status = safety[panel];
    if (status == null) {
      flags.push({
        code: "missing_safety_panel",
        message: `${SAFETY_LABELS[panel]} panel was not found on this certificate.`,
      });
    } else if (status === "fail") {
      flags.push({
        code: "safety_fail",
        message: `${SAFETY_LABELS[panel]} panel is marked fail on this certificate.`,
      });
    } else if (status === "unknown") {
      warnings.push({
        code: "safety_status_unread",
        message: `${SAFETY_LABELS[panel]} is named, but the pass/fail status was not readable.`,
      });
    } else if (status === "not_tested") {
      warnings.push({
        code: "safety_not_tested",
        message: `${SAFETY_LABELS[panel]} panel is marked not tested.`,
      });
    }
  }

  if (!productName && !strainName) {
    warnings.push({ code: "missing_product", message: "Product name and strain were not found." });
  }
  if (!labName) warnings.push({ code: "missing_lab", message: "Lab name was not found." });
  if (!batchId && !lotId) warnings.push({ code: "missing_batch", message: "Batch and lot were not found." });
  if (!testDate) warnings.push({ code: "missing_test_date", message: "Test date was not found." });
  if (CANNABINOID_KEYS.every((key) => cannabinoids[key] == null)) {
    warnings.push({ code: "no_cannabinoids", message: "No cannabinoid results were found." });
  }
  if (terpenes.length === 0) warnings.push({ code: "no_terpenes", message: "No terpene results were found." });

  const confidence = scoreConfidence({
    productName,
    strainName,
    labName,
    batchId,
    lotId,
    testDate,
    cannabinoids,
    terpeneCount: terpenes.length,
    safety,
  });
  if (confidence < 50) {
    warnings.push({ code: "low_confidence", message: "Only part of this certificate was recognized." });
  }

  return {
    parserVersion: PARSER_VERSION,
    sourceName,
    sourceKind,
    sampleData,
    productName,
    strainName,
    labName,
    batchId,
    lotId,
    testDate,
    cannabinoids,
    terpenes,
    safety,
    totals,
    confidence,
    warnings: warnings.slice(0, 40),
    flags: flags.slice(0, 20),
  };
}

function emptyParsed(input: {
  sourceName: string;
  sourceKind: ParsedCoa["sourceKind"];
  sampleData: boolean;
  message: string;
}): ParsedCoa {
  const none = {
    thc: null,
    thca: null,
    totalThc: null,
    cbd: null,
    cbda: null,
    totalCbd: null,
    cbg: null,
    cbn: null,
    cbc: null,
    thcv: null,
  };
  const skipped: TotalCheck = { reported: null, computed: null, delta: null, unit: null, status: "skipped" };
  return {
    parserVersion: PARSER_VERSION,
    sourceName: input.sourceName,
    sourceKind: input.sourceKind,
    sampleData: input.sampleData,
    productName: null,
    strainName: null,
    labName: null,
    batchId: null,
    lotId: null,
    testDate: null,
    cannabinoids: none,
    terpenes: [],
    safety: {
      pesticides: null,
      heavy_metals: null,
      microbials: null,
      mycotoxins: null,
      residual_solvents: null,
    },
    totals: { thc: skipped, cbd: skipped },
    confidence: 0,
    warnings: [{ code: "empty_text", message: input.message }],
    flags: [],
  };
}

function scoreConfidence(input: {
  productName: string | null;
  strainName: string | null;
  labName: string | null;
  batchId: string | null;
  lotId: string | null;
  testDate: string | null;
  cannabinoids: ParsedCoa["cannabinoids"];
  terpeneCount: number;
  safety: ParsedCoa["safety"];
}): number {
  let score = 0;
  if (input.productName || input.strainName) score += 15;
  if (input.labName) score += 10;
  if (input.batchId || input.lotId) score += 10;
  if (input.testDate) score += 10;
  const found = CANNABINOID_KEYS.filter((key) => input.cannabinoids[key] != null).length;
  if (found > 0) score += 20;
  if (input.cannabinoids.totalThc || (input.cannabinoids.thc && input.cannabinoids.thca)) score += 10;
  if (input.terpeneCount > 0) score += 10;
  const panels = SAFETY_PANELS.map((panel) => input.safety[panel]).filter((status) => status != null);
  if (panels.length > 0) score += 10;
  if (panels.length >= 4) score += 5;
  return Math.min(100, score);
}

function checkTotal(
  neutral: Measure | null,
  acid: Measure | null,
  reported: Measure | null,
  neutralName: string,
  acidName: string,
  warnings: CoaNote[],
): TotalCheck {
  if (reported?.value === null || neutral?.value === null || acid?.value === null) {
    return { reported: reported?.value ?? null, computed: null, delta: null,
      unit: reported?.unit ?? null, status: "skipped" };
  }
  if (!reported && !neutral && !acid) {
    return { reported: null, computed: null, delta: null, unit: null, status: "skipped" };
  }
  if (!reported || !neutral || !acid) {
    const calculated = !reported && neutral && acid ? computedFrom(neutral, acid, neutral.unit) : null;
    if (reported && (!neutral || !acid)) {
      const missing = [!neutral ? neutralName : null, !acid ? acidName : null].filter(Boolean).join(" and ");
      warnings.push({
        code: neutralName === "THC" ? "total_thc_unchecked" : "total_cbd_unchecked",
        message: `Total ${neutralName} is printed, but ${missing} is missing, so ${neutralName} + ${DECARB_FACTOR} × ${acidName} was not checked.`,
      });
    } else if (!reported && neutral && acid) {
      const computed = computedFrom(neutral, acid, neutral.unit);
      if (computed) {
        warnings.push({
          code: neutralName === "THC" ? "total_thc_unchecked" : "total_cbd_unchecked",
          message: `Total ${neutralName} is not printed. ${neutralName} + ${DECARB_FACTOR} × ${acidName} is ${computed.value} ${computed.unit === "unknown" ? "" : computed.unit}.`.replace(/\s+\./, ".").trim(),
        });
      }
    }
    return {
      reported: reported ? roundTo(reported.value!, 3) : null,
      computed: calculated?.value ?? null,
      delta: null,
      unit: reported?.unit ?? calculated?.unit ?? null,
      status: "skipped",
    };
  }

  const computed = computedFrom(neutral, acid, reported.unit);
  if (!computed) {
    warnings.push({
      code: "unit_mismatch",
      message: `Total ${neutralName} uses ${reported.unit}, which could not be compared with ${neutralName} and ${acidName}.`,
    });
    return {
      reported: roundTo(reported.value!, 3),
      computed: null,
      delta: null,
      unit: reported.unit,
      status: "skipped",
    };
  }
  const reportedValue = roundTo(reported.value!, 3);
  const delta = roundTo(reportedValue - computed.value, 3);
  return {
    reported: reportedValue,
    computed: computed.value,
    delta,
    unit: reported.unit,
    status: totalsDisagree(reportedValue, computed.value) ? "mismatch" : "ok",
  };
}

function computedFrom(neutral: Measure, acid: Measure, unit: MeasureUnit): { value: number; unit: MeasureUnit } | null {
  const neutralValue = asUnit(neutral, unit);
  const acidValue = asUnit(acid, unit);
  if (neutralValue == null || acidValue == null) return null;
  return { value: computedCannabinoidTotal(neutralValue, acidValue), unit };
}

function asUnit(measure: Measure, unit: MeasureUnit): number | null {
  if (measure.value === null || measure.unit === "unknown") return null;
  if (measure.unit === unit) return measure.value;
  if (unit === "unknown") return null;
  if (measure.unit === "%" && unit === "mg/g") return measure.value * 10;
  if (measure.unit === "mg/g" && unit === "%") return measure.value / 10;
  return null;
}

function totalMismatchMessage(neutralName: string, acidName: string, total: TotalCheck): string {
  const unit = total.unit && total.unit !== "unknown" ? ` ${total.unit}` : "";
  return `Reported total ${neutralName} is ${total.reported}${unit}. ${neutralName} + ${DECARB_FACTOR} × ${acidName} is ${total.computed}${unit}. The gap is larger than rounding.`;
}

function labeledValue(text: string, labels: string[]): string | null {
  const group = labels.map(escapeRegExp).join("|");
  // A colon, or a hyphen that starts a new phrase. "LOT-7781" is an id, not a label.
  const re = new RegExp(`(?:^|\\n|\\s)(?:${group})\\s*(?::|-\\s)\\s*([^\\n]+)`, "i");
  const match = text.match(re);
  if (!match?.[1]) return null;
  return cleanToken(match[1].split(/\s+(?=(?:strain|cultivar|variety|product|sample\s+name|laboratory|testing\s+laboratory|tested\s+by|lab|batch|lot|date\s+tested|test\s+date|analysis\s+date)\s*(?::|-\\s))/i)[0] ?? match[1]);
}

function cleanToken(value: string): string | null {
  const next = value.replace(/[|]+$/g, "").trim().slice(0, 180);
  if (!next) return null;
  if (/^(n\/a|na|none|unknown|tbd|—|-)$/i.test(next)) return null;
  return next;
}

function parseDateToken(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  let match = text.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (match) return isoDate(match[1], match[2], match[3]);
  match = text.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})\b/);
  if (match) return isoDate(match[3], match[1], match[2]);
  match = text.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2}),?\s+(20\d{2})\b/i);
  if (match) return isoDate(match[3], monthNumber(match[1]), match[2]);
  match = text.match(/\b(\d{1,2})\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(20\d{2})\b/i);
  if (match) return isoDate(match[3], monthNumber(match[2]), match[1]);
  return null;
}

function findLooseDate(text: string): string | null {
  const match = text.match(/\b(?:date\s+tested|test\s+date|analysis\s+date)\b[^\n]{0,40}/i);
  if (!match) return null;
  return parseDateToken(match[0]);
}

function isoDate(year: string, month: string, day: string): string | null {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function monthNumber(name: string): string {
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const index = months.findIndex((month) => name.toLowerCase().startsWith(month));
  return String(index + 1);
}

function takeMeasure(text: string, pattern: RegExp, taken: Span[]): Measure | null {
  const re = new RegExp(pattern.source, "gi");
  let found: Measure | null = null;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const start = match.index;
    const end = start + match[0].length;
    if (overlaps(taken, start, end)) {
      if (re.lastIndex === start) re.lastIndex += 1;
      continue;
    }
    taken.push({ start, end });
    if (!found) {
      const measure = pickMeasure(readWindow(text, end));
      if (measure) found = measure;
    }
  }
  return found;
}

function readWindow(text: string, index: number): string {
  const rest = text.slice(index);
  const lines = rest.split("\n");
  let chunk = lines[0] ?? "";
  if (!/\d|ND|LOQ|not detected/i.test(chunk) && lines[1]) chunk = `${chunk} ${lines[1]}`;
  const capped = chunk.slice(0, 90);
  const stop = capped.search(ANALYTE_STOP);
  if (stop >= 0) return capped.slice(0, stop);
  return capped.slice(0, 48);
}

function pickMeasure(window: string): Measure | null {
  const trimmed = window.trim();
  if (!trimmed) return null;
  const qualifier = trimmed.match(/^[\s:=-]*(N\/?D|N\/?T|not detected|not tested|below LOQ|<?\s*(?:LOQ|LOD|MRL)|BLOQ)\b\s*(%|mg\/g|mg\/ml|mg\/unit)?/i);
  if (qualifier) return { value: null, unit: normalizeUnit(qualifier[2]), raw: qualifier[1].trim() };
  const found: { value: number; unit: MeasureUnit; raw: string; index: number }[] = [];
  const re = /(\d{1,5}(?:,\d{3})*(?:\.\d+)?|\.\d+)\s*(%|mg\/g|mg\/ml|mg\/unit)?/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(trimmed))) {
    const value = Number(match[1].replace(/,/g, ""));
    if (!Number.isFinite(value)) continue;
    if (value >= 1900 && value <= 2100 && !match[2]) continue;
    found.push({
      value,
      unit: normalizeUnit(match[2]),
      raw: match[0].trim().slice(0, 40),
      index: match.index,
    });
  }
  if (found.length === 0) {
    return null;
  }
  const percent = found.find((item) => item.unit === "%");
  const chosen = percent
    ?? found.find((item) => item.unit === "mg/g" || item.unit === "mg/ml" || item.unit === "mg/unit")
    ?? (found.length >= 2 && found.every((item) => item.unit === "unknown") ? found[found.length - 1] : found[0]);
  const prefix = trimmed.slice(0, chosen.index);
  if (/<\s*$/.test(prefix)) {
    return { value: null, limit: chosen.value, unit: chosen.unit, raw: `<${chosen.raw}`.slice(0, 40) };
  }
  return { value: chosen.value, unit: chosen.unit, raw: chosen.raw };
}

function normalizeUnit(raw: string | undefined): MeasureUnit {
  const unit = raw?.toLowerCase();
  if (unit === "%" || unit === "mg/g" || unit === "mg/ml" || unit === "mg/unit") return unit;
  return "unknown";
}

const TERPENE_SPECS: { name: string; pattern: RegExp }[] = [
  { name: "Caryophyllene oxide", pattern: /\bcaryophyllene\s+oxide\b/gi },
  { name: "beta-Caryophyllene", pattern: /\b(?:beta[-\s]*)?caryophyllene\b/gi },
  { name: "alpha-Pinene", pattern: /\balpha[-\s]*pinene\b/gi },
  { name: "beta-Pinene", pattern: /\bbeta[-\s]*pinene\b/gi },
  { name: "Pinene", pattern: /\bpinene\b/gi },
  { name: "beta-Myrcene", pattern: /\b(?:beta[-\s]*)?myrcene\b/gi },
  { name: "Limonene", pattern: /\b(?:d[-\s]*)?limonene\b/gi },
  { name: "Linalool", pattern: /\blinalool\b/gi },
  { name: "alpha-Humulene", pattern: /\b(?:alpha[-\s]*)?humulene\b/gi },
  { name: "Terpinolene", pattern: /\bterpinolene\b/gi },
  { name: "Ocimene", pattern: /\b(?:beta[-\s]*)?ocimene\b/gi },
  { name: "alpha-Bisabolol", pattern: /\b(?:alpha[-\s]*)?bisabolol\b/gi },
  { name: "Camphene", pattern: /\bcamphene\b/gi },
  { name: "Geraniol", pattern: /\bgeraniol\b/gi },
  { name: "Nerolidol", pattern: /\b(?:trans[-\s]*)?nerolidol\b/gi },
  { name: "Eucalyptol", pattern: /\b(?:eucalyptol|cineole)\b/gi },
  { name: "Valencene", pattern: /\bvalencene\b/gi },
  { name: "Guaiol", pattern: /\bguaiol\b/gi },
  { name: "Terpineol", pattern: /\b(?:alpha[-\s]*)?terpineol\b/gi },
  { name: "Fenchol", pattern: /\b(?:fenchol|fenchyl\s+alcohol)\b/gi },
  { name: "Borneol", pattern: /\bborneol\b/gi },
  { name: "delta-3-Carene", pattern: /\b(?:delta-?3[-\s]*)?carene\b/gi },
];

function readTerpenes(text: string, taken: Span[]): { name: string; measure: Measure }[] {
  const found: { name: string; measure: Measure }[] = [];
  for (const spec of TERPENE_SPECS) {
    const measure = takeMeasure(text, spec.pattern, taken);
    if (!measure) continue;
    if (found.some((item) => item.name === spec.name)) continue;
    found.push({ name: spec.name, measure });
  }
  return found
    .sort((a, b) => (toMgPerG(b.measure) ?? -1) - (toMgPerG(a.measure) ?? -1))
    .slice(0, 20);
}

function readPanel(text: string, pattern: RegExp): SafetyStatus | null {
  const re = new RegExp(pattern.source, "gi");
  const found: SafetyStatus[] = [];
  let saw = false;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    saw = true;
    const status = readSafety(panelWindow(text, match.index + match[0].length));
    if (status) found.push(status);
    if (re.lastIndex === match.index) re.lastIndex += 1;
  }
  if (!saw) return null;
  if (found.includes("fail")) return "fail";
  if (found.includes("pass")) return "pass";
  if (found.includes("not_tested")) return "not_tested";
  return "unknown";
}

function panelWindow(text: string, index: number): string {
  const rest = text.slice(index);
  const lines = rest.split("\n");
  let chunk = lines[0] ?? "";
  if (!/\b(pass|fail|nd|not)\b/i.test(chunk) && lines[1]) chunk = `${chunk} ${lines[1]}`;
  const capped = chunk.slice(0, 120);
  const stop = capped.search(PANEL_STOP);
  if (stop >= 0) return capped.slice(0, stop);
  return capped;
}

function readSafety(window: string): SafetyStatus | null {
  const text = window.toLowerCase();
  if (/\bnot\s+tested\b|\bnot\s+analyzed\b|\bn\/t\b|\bnt\b/.test(text)) return "not_tested";
  if (/\bfail(?:ed)?\b|\babove\s+action\b|\bexceeds?\b|\bout\s+of\s+spec\b/.test(text)) return "fail";
  if (/\b(?:not|did not|does not)\s+pass(?:ed)?\b/.test(text)) return null;
  if (/\bpass(?:ed)?\b|\bwithin\s+limits\b|\bacceptable\b/.test(text)) {
    return "pass";
  }
  return null;
}

function overlaps(taken: Span[], start: number, end: number): boolean {
  return taken.some((span) => start < span.end && end > span.start);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function toMgPerG(measure: Measure): number | null {
  if (measure.value === null || measure.unit === "unknown") return null;
  if (measure.unit === "mg/g") return measure.value;
  if (measure.unit === "%") return measure.value * 10;
  return null;
}

export function toPercent(measure: Measure): number | null {
  if (measure.value === null || measure.unit === "unknown") return null;
  if (measure.unit === "%") return measure.value;
  if (measure.unit === "mg/g") return measure.value / 10;
  return null;
}

export type ComparisonCell = { text: string; different: boolean };
export type ComparisonRow = {
  group: "identity" | "cannabinoid" | "terpene" | "safety";
  label: string;
  cells: ComparisonCell[];
};

export type Comparison = {
  columns: { id: string; label: string; confidence: number; sampleData: boolean }[];
  rows: ComparisonRow[];
  flags: { id: string; label: string; code: string; message: string }[];
};

export function compareCoas(records: CoaLibraryRecord[]): Comparison {
  if (records.length < 2 || records.length > 4) {
    throw new Error("Compare 2 to 4 certificates.");
  }
  const columns = records.map((record) => ({
    id: record.id,
    label: coaRecordLabel(record.parsed),
    confidence: record.parsed.confidence,
    sampleData: record.parsed.sampleData,
  }));
  const rows: ComparisonRow[] = [
    identityRow("Product", records, (parsed) => parsed.productName ?? "—"),
    identityRow("Strain", records, (parsed) => parsed.strainName ?? "—"),
    identityRow("Lab", records, (parsed) => parsed.labName ?? "—"),
    identityRow("Batch", records, (parsed) => parsed.batchId ?? "—"),
    identityRow("Lot", records, (parsed) => parsed.lotId ?? "—"),
    identityRow("Test date", records, (parsed) => parsed.testDate ?? "—"),
  ];

  for (const key of CANNABINOID_KEYS) {
    rows.push(numericRow("cannabinoid", CANNABINOID_LABELS[key], records, (parsed) => parsed.cannabinoids[key], toPercent));
  }
  rows.push({
    group: "cannabinoid",
    label: "Total THC computed",
    cells: shadeNumeric(records.map((record) => {
      const total = record.parsed.totals.thc;
      return {
        text: total.computed == null ? "—" : `${total.computed}${total.unit && total.unit !== "unknown" ? ` ${total.unit}` : ""}`,
        value: total.computed,
      };
    })),
  });

  const terpeneNames: string[] = [];
  for (const record of records) {
    for (const terpene of record.parsed.terpenes.slice(0, 5)) {
      if (!terpeneNames.includes(terpene.name)) terpeneNames.push(terpene.name);
    }
  }
  for (const name of terpeneNames.slice(0, 8)) {
    rows.push(numericRow("terpene", name, records, (parsed) => parsed.terpenes.find((item) => item.name === name)?.measure ?? null, toMgPerG));
  }

  for (const panel of SAFETY_PANELS) {
    rows.push(identityRow(SAFETY_LABELS[panel], records, (parsed) => formatSafety(parsed.safety[panel]), "safety"));
  }

  return {
    columns,
    rows,
    flags: records.flatMap((record) => record.parsed.flags.map((flag) => ({
      id: record.id,
      label: coaRecordLabel(record.parsed),
      code: flag.code,
      message: flag.message,
    }))),
  };
}

function identityRow(
  label: string,
  records: CoaLibraryRecord[],
  read: (parsed: ParsedCoa) => string,
  group: ComparisonRow["group"] = "identity",
): ComparisonRow {
  const texts = records.map((record) => read(record.parsed));
  const norm = texts.map((text) => text.trim().toLowerCase());
  const present = norm.filter((text) => text !== "—" && text !== "");
  const different = new Set(present).size > 1 || (present.length > 0 && present.length !== norm.length);
  return {
    group,
    label,
    cells: texts.map((text) => ({ text, different })),
  };
}

function numericRow(
  group: "cannabinoid" | "terpene",
  label: string,
  records: CoaLibraryRecord[],
  read: (parsed: ParsedCoa) => Measure | null,
  normalize: (measure: Measure) => number | null,
): ComparisonRow {
  const cells = records.map((record) => {
    const measure = read(record.parsed);
    const value = measure ? normalize(measure) : null;
    return { text: formatMeasure(measure), value };
  });
  return { group, label, cells: shadeNumeric(cells) };
}

function shadeNumeric(cells: { text: string; value: number | null }[]): ComparisonCell[] {
  const values = cells.map((cell) => cell.value);
  if (values.every((value) => value != null)) {
    const numbers = values as number[];
    const max = Math.max(...numbers);
    const min = Math.min(...numbers);
    const tolerance = Math.max(0.15, Math.abs(max) * 0.02);
    const different = roundTo(max - min, 3) > roundTo(tolerance, 3);
    return cells.map((cell) => ({ text: cell.text, different }));
  }
  const texts = cells.map((cell) => cell.text);
  const present = texts.filter((text) => text !== "—");
  const different = new Set(present.map((text) => text.toLowerCase())).size > 1
    || (present.length > 0 && present.length !== texts.length);
  return cells.map((cell) => ({ text: cell.text, different }));
}

function csvCell(value: string): string {
  const guarded = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${guarded.replace(/"/g, '""')}"`;
}

export function comparisonToCsv(comparison: Comparison): string {
  const header = ["group", "field", ...comparison.columns.map((column) => column.label)].map(csvCell).join(",");
  const lines = comparison.rows.map((row) =>
    [row.group, row.label, ...row.cells.map((cell) => cell.text)].map(csvCell).join(","),
  );
  const flagHeader = ["flags", "certificate", "code", "message"].map(csvCell).join(",");
  const flagLines = comparison.flags.map((flag) =>
    ["flag", flag.label, flag.code, flag.message].map(csvCell).join(","),
  );
  return `\uFEFF${[header, ...lines, flagHeader, ...flagLines].join("\n")}\n`;
}

export function comparisonToJson(comparison: Comparison, records: CoaLibraryRecord[], exportedAt = new Date().toISOString()): string {
  return JSON.stringify({
    note: "Certificate comparison export. Not a compliance determination and not medical or health advice.",
    exportedAt,
    comparison,
    certificates: records.map((record) => ({
      id: record.id,
      serverId: record.serverId,
      parsed: record.parsed,
    })),
  }, null, 2);
}


/** Spreadsheet-compatible concentrations use fractions (0.26 represents 26%). */
export function trackerToCsv(records: CoaLibraryRecord[], layout: "VA" | "FL"): string {
  const terpenes: [string, string][] = [
    ["a-Pinene", "alpha-Pinene"], ["Camphene", "Camphene"], ["b-Pinene", "beta-Pinene"], ["Myrcene", "beta-Myrcene"],
    ["a-Terpinene", "alpha-Terpinene"], ["Limonene", "Limonene"], ["Ocimene", "Ocimene"], ["y-Terpinene", "gamma-Terpinene"],
    ["Terpinolene", "Terpinolene"], ["Linalool", "Linalool"], ["a-Humulene", "alpha-Humulene"], ["b-Caryophyllene", "beta-Caryophyllene"],
    ["Delta3-Carene", "delta-3-Carene"], ["Eucalyptol", "Eucalyptol"], ["Isopulegol", "Isopulegol"], ["a-Bisabolol", "alpha-Bisabolol"],
  ];
  const cannabinoids: [string, CannabinoidKey | null][] = [
    ["CBD", "cbd"], ["CBDA", "cbda"], ["Delta9-THC", "thc"], ["Delta9-THCA", "thca"], ["CBG", "cbg"], ["CBGA", null],
    ["CBC", "cbc"], ["CBCA", null], ["CBDV", null], ["CBDVA", null], ["THCV", "thcv"], ["THCVA", null], ["CBN", "cbn"], ["Delta8-THC", null],
  ];
  const florida: [string, string][] = [
    ["Terpineol", "Terpineol"], ["Endo-Fenchyl Alcohol", ""], ["E-Caryophyllene", ""], ["trans-Nerolidol", ""],
    ["Borneol", "Borneol"], ["trans-Caryophyllene", ""], ["Guaiol", "Guaiol"], ["Farsnesene", "Farnesene"],
    ["Valencene", "Valencene"], ["gamma-Terpinene", "gamma-Terpinene"], ["Geraniol", "Geraniol"], ["Cedrol", "Cedrol"],
    ["Sabinene", "Sabinene"], ["a-Cedrene", "alpha-Cedrene"], ["Fenchone", "Fenchone"], ["Pulegone", "Pulegone"],
    ["Nerol", "Nerol"], ["Geranyl Acetate", "Geranyl Acetate"], ["a-Phellandrene", "alpha-Phellandrene"],
    ["Menthol", "Menthol"], ["E-Nerolidol", ""],
  ];
  const extra = layout === "FL" ? florida : [];
  const header = ["Strains", "By:", "Ind/Sat", "Batch #", "Form", "THC %",
    ...terpenes.map(([label]) => label), ...cannabinoids.map(([label]) => label), ...extra.map(([label]) => label)];
  const fraction = (measure: Measure | null | undefined) => {
    if (!measure) return "";
    const percent = toPercent(measure);
    return percent == null ? "" : String(roundTo(percent / 100, 8));
  };
  const lines = records.map(({ parsed }) => {
    const terpene = (name: string) => fraction(parsed.terpenes.find((item) => item.name === name)?.measure);
    const total = parsed.totals.thc;
    const computed = total.computed == null || !total.unit ? null : { value: total.computed, unit: total.unit, raw: "" };
    return [
      parsed.strainName ?? parsed.productName ?? "", "", "", parsed.batchId ?? "", "",
      fraction(parsed.cannabinoids.totalThc ?? computed),
      ...terpenes.map(([, name]) => terpene(name)),
      ...cannabinoids.map(([, key]) => key && !(key === "cbg" && parsed.warnings.some(({ code }) => code === "acid_alias"))
        ? fraction(parsed.cannabinoids[key]) : ""),
      ...extra.map(([, name]) => terpene(name)),
    ];
  });
  return [header, ...lines].map((line) => line.map(csvCell).join(",")).join("\r\n");
}

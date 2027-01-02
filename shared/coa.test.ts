import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COA_SAMPLES } from "./coa-samples";
import {
  DECARB_FACTOR,
  STALE_AFTER_DAYS,
  coaRecordLabel,
  compareCoas,
  comparisonToCsv,
  comparisonToJson,
  computedCannabinoidTotal,
  daysBefore,
  isStaleTestDate,
  parseCoaText,
  parsedCoaSchema,
  totalsDisagree,
  trackerToCsv,
  type CoaLibraryRecord,
} from "./coa";

const TODAY = new Date("2026-11-18T12:00:00.000Z");

function libraryRecord(text: string, id: string): CoaLibraryRecord {
  return {
    id,
    serverId: null,
    parsed: parseCoaText(text, { sourceName: id, sourceKind: "sample", today: TODAY }),
  };
}

describe("THC math", () => {
  it("uses total = THC + 0.877 × THCA", () => {
    assert.equal(DECARB_FACTOR, 0.877);
    assert.equal(computedCannabinoidTotal(0.82, 24.1), 21.956);
    assert.equal(computedCannabinoidTotal(4.5, 68.2), 64.311);
    assert.equal(computedCannabinoidTotal(0, 0), 0);
    assert.equal(computedCannabinoidTotal(1, 0), 1);
  });

  it("ignores rounding and flags a sum that skipped the factor", () => {
    assert.equal(totalsDisagree(21.96, 21.956), false);
    assert.equal(totalsDisagree(21.96, 22.05), false);
    assert.equal(totalsDisagree(72.7, 64.311), true);
    assert.equal(totalsDisagree(10, 10.2), true);
  });

  it("treats a date older than 365 days as stale and keeps the boundary", () => {
    assert.equal(STALE_AFTER_DAYS, 365);
    assert.equal(daysBefore("2025-11-18", TODAY), 365);
    assert.equal(isStaleTestDate("2025-11-18", TODAY), false);
    assert.equal(isStaleTestDate("2025-11-17", TODAY), true);
  });
});

describe("certificate parser", () => {
  it("reads identifiers from both Green Analytics header layouts", () => {
    for (const [header, item] of [
      ["Green Analytics West Virginia", "Item Name: Example Flower Sample Received: 11/01/2026"],
      ["Certificate of Analysis Green Analytics West Virginia", "Item Name Example Flower Quantity - 2 METRC Lab Test Batch Raw Plant Material"],
    ]) {
      const parsed = parseCoaText([
        header,
        "Example Operator METRC ID: SYNTHETIC123",
        item, "HPLC-PDA Date Tested 11/03/2026 Cannabinoids",
      ].join("\n"));
      assert.equal(parsed.productName, "Example Flower");
      assert.equal(parsed.labName, "Green Analytics West Virginia");
      assert.equal(parsed.batchId, "SYNTHETIC123");
      assert.equal(parsed.testDate, "2026-11-03");
    }
  });

  it("reads ACS sample headers and keeps spaces in lot identifiers", () => {
    for (const domain of ["acslab.com", "acslabcannabis.com"]) {
      const parsed = parseCoaText([
        "Example Flower", "Sample Matrix:", domain, "Certificate of Analysis",
        "Batch # EXAMPLE_111 Seed to Sale # EXAMPLE_999",
        "Batch Date: 2026-10-01 Lot ID: 0000 1111 2222 3333 Cultivation Date: 2026-09-01",
        "Sample # EXAMPLE Completion Date: 2026-11-03 Sampling Method: Example",
      ].join("\n"));
      assert.deepEqual([parsed.productName, parsed.labName, parsed.batchId, parsed.lotId, parsed.testDate],
        ["Example Flower", "ACS Laboratory", "EXAMPLE_111", "0000 1111 2222 3333", "2026-11-03"]);
    }
  });

  it("uses the lab director's signed date on portal reports when a test date is absent", () => {
    const parsed = parseCoaText([
      "Certificate of Analysis",
      "Product Name: Example Flower Batch Client # B-101 Seed to Sale # S-211",
      "Batch Date: 10/01/2026 Lot ID: L-301",
      "Sample MTL #: M-401 Cultivars: Example",
      "Example Analyst - Lab Director 11/03/2026, 5:00:00 PM",
      "Method Testing Labs",
    ].join("\n"));
    assert.deepEqual([parsed.productName, parsed.labName, parsed.batchId, parsed.lotId, parsed.testDate],
      ["Example Flower", "Method Testing Laboratories", "B-101", "L-301", "2026-11-03"]);
  });

  it("reads Modern Canna batch and completion date ahead of operator columns", () => {
    const parsed = parseCoaText([
      "Certificate of Analysis", "11111_22222 Example Operator",
      "Product Name: Example Flower Units Sampled: 2",
      "Completed: 11/03/26 15:00", "ANALYSIS SUMMARY", "www.moderncanna.com",
    ].join("\n"));
    assert.deepEqual([parsed.productName, parsed.labName, parsed.batchId, parsed.testDate],
      ["Example Flower", "Modern Canna", "11111_22222", "2026-11-03"]);
  });

  it("uses the cannabinoid test date on SC Labs reports and completion date on US Cannalytics reports", () => {
    const sc = parseCoaText([
      "CERTIFICATE OF ANALYSIS", "DATE ISSUED 11/04/2026",
      "SAMPLE NAME: Example Flower", "Batch Number: B-101 Date Collected: 11/01/2026",
      "sclabs.com", "CANNABINOID TEST RESULTS - 11/03/2026",
    ].join("\n"));
    const us = parseCoaText([
      "Regulatory Compliance Testing", "uscannalytics.com", "Example Flower",
      "Sample ID: EXAMPLE Received: 11/02/2026", "Strain: Example Completed: 11/03/2026",
      "Matrix: Plant Batch#: B-101 Lic. #: EXAMPLE",
    ].join("\n"));
    assert.deepEqual([sc.productName, sc.labName, sc.batchId, sc.testDate],
      ["Example Flower", "SC Labs", "B-101", "2026-11-03"]);
    assert.deepEqual([us.productName, us.labName, us.batchId, us.testDate],
      ["Example Flower", "US Cannalytics", "B-101", "2026-11-03"]);
  });

  it("reads the Harbor sample, including a correct total and every safety panel", () => {
    const parsed = parseCoaText(COA_SAMPLES[0].text, { sourceName: "harbor", sourceKind: "sample", today: TODAY });
    assert.equal(parsedCoaSchema.safeParse(parsed).success, true);
    assert.equal(parsed.sampleData, true);
    assert.equal(parsed.productName, "Harbor Kush Flower");
    assert.equal(parsed.strainName, "Harbor Kush");
    assert.equal(parsed.labName, "Northglass Sample Lab");
    assert.equal(parsed.batchId, "HK-2026-0914");
    assert.equal(parsed.lotId, "LOT-4419");
    assert.equal(parsed.testDate, "2026-09-14");
    assert.equal(parsed.cannabinoids.thca?.value, 24.1);
    assert.equal(parsed.cannabinoids.thc?.value, 0.82);
    assert.equal(parsed.cannabinoids.totalThc?.value, 21.96);
    assert.equal(parsed.cannabinoids.cbd?.value, 0.04);
    assert.equal(parsed.cannabinoids.cbg?.value, 0.64);
    assert.equal(parsed.cannabinoids.cbn?.raw, "ND");
    assert.equal(parsed.cannabinoids.cbc?.value, 0.09);
    assert.equal(parsed.cannabinoids.thcv?.value, 0.21);
    assert.equal(parsed.totals.thc.status, "ok");
    assert.equal(parsed.totals.thc.computed, 21.956);
    assert.equal(parsed.terpenes[0]?.name, "beta-Myrcene");
    assert.equal(parsed.terpenes[0]?.measure.value, 6.4);
    assert.deepEqual(parsed.safety, {
      pesticides: "pass",
      heavy_metals: "pass",
      microbials: "pass",
      mycotoxins: "pass",
      residual_solvents: "pass",
    });
    assert.equal(parsed.flags.length, 0);
    assert.equal(parsed.confidence, 100);
  });

  it("flags a total THC that was added without 0.877, and names missing panels", () => {
    const parsed = parseCoaText(COA_SAMPLES[1].text, { sourceName: "citrus", sourceKind: "sample", today: TODAY });
    assert.equal(parsed.productName, "Citrus Drift Live Resin");
    assert.equal(parsed.batchId, "CD-2026-1002");
    assert.equal(parsed.lotId, "LOT-7781");
    assert.equal(parsed.testDate, "2026-10-02");
    assert.equal(parsed.totals.thc.status, "mismatch");
    assert.equal(parsed.totals.thc.computed, 64.311);
    assert.equal(parsed.totals.cbd.status, "ok");
    assert.equal(parsed.cannabinoids.thc?.value, 4.5);
    assert.notEqual(parsed.cannabinoids.thc?.value, parsed.cannabinoids.totalThc?.value);
    assert.ok(parsed.flags.some((flag) => flag.code === "total_thc_mismatch"));
    assert.equal(parsed.flags.filter((flag) => flag.code === "missing_safety_panel").length, 2);
    assert.equal(parsed.safety.mycotoxins, null);
    assert.equal(parsed.safety.residual_solvents, null);
    assert.equal(parsed.safety.pesticides, "pass");
  });

  it("flags an old test date, a failed panel, and missing terpenes", () => {
    const parsed = parseCoaText(COA_SAMPLES[2].text, { sourceName: "lowland", sourceKind: "sample", today: TODAY });
    assert.equal(parsed.testDate, "2024-02-11");
    assert.equal(parsed.totals.thc.status, "ok");
    assert.equal(parsed.safety.pesticides, "fail");
    assert.equal(parsed.safety.microbials, null);
    assert.ok(parsed.flags.some((flag) => flag.code === "stale_test_date"));
    assert.ok(parsed.flags.some((flag) => flag.code === "safety_fail"));
    assert.ok(parsed.warnings.some((warning) => warning.code === "no_terpenes"));
    assert.equal(parsed.confidence < 100, true);
  });

  it("reads inline results, ND, and a US month name without mixing analytes", () => {
    const parsed = parseCoaText(`
      Product: Cedar Mints
      Laboratory: Inline Sample Lab
      Batch/Lot: CM-1 / LOT-9
      Date tested: March 2, 2026
      delta-9 THC 1.20% THCA 18.00% Total THC 16.99%
      CBD ND CBDA 0.40% Total CBD 0.35%
      CBG 0.22% CBN <LOQ CBC 0.08% THCV 0.15%
      Terpenes: Myrcene 4.2 mg/g, Limonene 1.1 mg/g
      Pesticides PASS. Heavy metals PASS. Microbials PASS. Mycotoxins PASS. Residual solvents PASS.
    `, { today: TODAY });
    assert.equal(parsed.productName, "Cedar Mints");
    assert.equal(parsed.batchId, "CM-1");
    assert.equal(parsed.lotId, "LOT-9");
    assert.equal(parsed.testDate, "2026-03-02");
    assert.equal(parsed.cannabinoids.thc?.value, 1.2);
    assert.equal(parsed.cannabinoids.thca?.value, 18);
    assert.equal(parsed.cannabinoids.totalThc?.value, 16.99);
    assert.equal(parsed.cannabinoids.cbd?.raw, "ND");
    assert.equal(parsed.cannabinoids.cbda?.value, 0.4);
    assert.equal(parsed.cannabinoids.cbn?.value, null);
    assert.equal(parsed.cannabinoids.cbc?.value, 0.08);
    assert.equal(parsed.totals.thc.status, "ok");
    assert.equal(parsed.terpenes.find((item) => item.name === "beta-Myrcene")?.measure.value, 4.2);
    assert.equal(parsed.terpenes.find((item) => item.name === "Limonene")?.measure.value, 1.1);
    assert.equal(parsed.safety.residual_solvents, "pass");
  });

  it("checks mg/g totals on the same scale and does not treat THCA as THC", () => {
    const ok = parseCoaText(`
      Product: Milligram Sample
      Laboratory: Northglass Sample Lab
      Batch: MG-1
      Date tested: 2026-08-01
      THCA 241.0 mg/g
      delta-9 THC 8.2 mg/g
      Total THC 219.6 mg/g
    `, { today: TODAY });
    assert.equal(ok.cannabinoids.thc?.unit, "mg/g");
    assert.equal(ok.cannabinoids.thca?.value, 241);
    assert.notEqual(ok.cannabinoids.thc?.value, 241);
    assert.equal(ok.totals.thc.status, "ok");
    assert.equal(ok.totals.thc.computed, 219.557);

    const wrong = parseCoaText(`
      Product: Milligram Sample
      Laboratory: Northglass Sample Lab
      Batch: MG-2
      Date tested: 08/01/2026
      THCA 241.0 mg/g
      delta-9 THC 8.2 mg/g
      Total THC 249.2 mg/g
    `, { today: TODAY });
    assert.equal(wrong.testDate, "2026-08-01");
    assert.equal(wrong.totals.thc.status, "mismatch");
  });

  it("says a short or empty text layer cannot be read, and does not invent fields", () => {
    const scanned = parseCoaText("   ", { emptyReason: "pdf", sourceName: "scan.pdf", sourceKind: "pdf" });
    assert.equal(scanned.confidence, 0);
    assert.equal(scanned.productName, null);
    assert.match(scanned.warnings[0]?.message ?? "", /Scans need local OCR/);
    const pasted = parseCoaText("hello", { emptyReason: "text" });
    assert.match(pasted.warnings[0]?.message ?? "", /enough text/);
    assert.equal(pasted.flags.length, 0);
  });

  it("keeps a heavy-metals pass from being read as a pesticide fail", () => {
    const parsed = parseCoaText(`
      Product: Split Panels
      Laboratory: Northglass Sample Lab
      Batch: SP-1
      Date tested: 2026-05-01
      THC 1.00%
      THCA 10.00%
      Total THC 9.77%
      Pesticides: FAIL
      Heavy metals
      Pass
    `, { today: TODAY });
    assert.equal(parsed.safety.pesticides, "fail");
    assert.equal(parsed.safety.heavy_metals, "pass");
    assert.equal(parsed.totals.thc.status, "ok");
  });
});

describe("certificate comparison export", () => {
  it("highlights different totals and leaves equivalent percent and mg/g terpenes unshaded", () => {
    const harbor = libraryRecord(COA_SAMPLES[0].text, "harbor");
    const citrus = libraryRecord(COA_SAMPLES[1].text, "citrus");
    const sameTerpene = parseCoaText(`
      Product: Twin
      Laboratory: Northglass Sample Lab
      Batch: TW-1
      Date tested: 2026-09-14
      THC 0.82%
      THCA 24.10%
      Total THC 21.96%
      Limonene 0.31%
      Pesticides: PASS
      Heavy metals: PASS
      Microbials: PASS
      Mycotoxins: PASS
      Residual solvents: PASS
    `, { today: TODAY, sourceKind: "sample", sourceName: "twin" });
    const comparison = compareCoas([
      harbor,
      { id: "twin", serverId: null, parsed: sameTerpene },
    ]);
    const limonene = comparison.rows.find((row) => row.label === "Limonene");
    assert.ok(limonene);
    assert.equal(limonene.cells.every((cell) => cell.different === false), true);

    const mismatch = compareCoas([harbor, citrus]);
    const total = mismatch.rows.find((row) => row.label === "Total THC");
    assert.equal(total?.cells.every((cell) => cell.different), true);
    assert.ok(mismatch.flags.some((flag) => flag.code === "total_thc_mismatch"));
    const csv = comparisonToCsv(mismatch);
    assert.match(csv, /Harbor Kush Flower/);
    assert.match(csv, /Citrus Drift Live Resin/);
    assert.match(csv, /total_thc_mismatch/);
    const hostile = compareCoas([
      harbor,
      {
        ...citrus,
        parsed: { ...citrus.parsed, productName: "=1+1" },
      },
    ]);
    assert.match(comparisonToCsv(hostile), /'=1\+1/);
    const json = comparisonToJson(mismatch, [harbor, citrus], "2026-11-18T00:00:00.000Z");
    assert.match(json, /Not a compliance determination/);
    assert.match(json, /2026-11-18T00:00:00.000Z/);
    assert.equal(coaRecordLabel(harbor.parsed), "Harbor Kush Flower");
  });

  it("refuses a comparison that is not 2 to 4 certificates", () => {
    const one = libraryRecord(COA_SAMPLES[0].text, "only");
    assert.throws(() => compareCoas([one]), /2 to 4/);
  });
});


describe("Method Testing table profile", () => {
  it("reads the reported THC percent from the compact potency summary", () => {
    const record = libraryRecord([
      "Method Testing Laboratories",
      "TESTED SUMMARY",
      "Potency Tested Potency Summary",
      "Total THC Total THC Label Claim Total Cannabinoids",
      "(mg/g) (mg/g) % mg/unit",
      "81.23% N/A 90.12%",
      "THCA 0.000001 200 20.0 200 N/A",
    ].join("\n"), "method-compact");
    assert.equal(record.parsed.cannabinoids.totalThc?.value, 81.23);
    assert.equal(record.parsed.cannabinoids.totalThc?.unit, "%");
    assert.match(trackerToCsv([record], "VA"), /"0\.8123"/);
  });

  it("extracts the percent column and identifies reported non-detects", () => {
    const record = libraryRecord([
      "Method Testing Laboratories",
      "Completion Date: Product Name: Synthetic Flower 12/01/2026 13:12 ORDER-1 Order #",
      "Batch #: Sampled Gross Weight: 12.00 g TEST-BATCH",
      "Lot ID: TEST-LOT Total Batch Wgt or Vol: 100.0g",
      "TESTED SUMMARY",
      "THCA 0.000001 180 18.0 200 N/A",
      "d9-THC 0.00001 10.1 1.01 11",
      "CBD 0.00001 ND ND N/A",
      "CBDA 0.00001 ND ND N/A",
      "TERPENES SUMMARY",
      "D-Limonene 1700.00 0.170",
      "beta-Myrcene 830.00 0.083",
    ].join("\n"), "method-synthetic");

    assert.equal(record.parsed.productName, "Synthetic Flower");
    assert.equal(record.parsed.labName, "Method Testing Laboratories");
    assert.equal(record.parsed.batchId, "TEST-BATCH");
    assert.equal(record.parsed.testDate, "2026-12-01");
    assert.equal(record.parsed.cannabinoids.thca?.value, 18);
    assert.equal(record.parsed.cannabinoids.thc?.value, 1.01);
    assert.equal(record.parsed.cannabinoids.cbd?.raw, "ND");
    assert.equal(record.parsed.totals.thc.computed, 16.796);
    assert.equal(record.parsed.totals.cbd.computed, null);
    assert.equal(record.parsed.terpenes[0]?.measure.value, 0.17);
    const csv = trackerToCsv([record], "VA");
    assert.match(csv, /^"Strains","By:","Ind\/Sat","Batch #","Form","THC %"/);
    assert.ok(csv.includes('"Synthetic Flower","","","TEST-BATCH","","0.16796"'));
  });
});

describe("lab-specific result columns", () => {
  it("keeps the Modern Canna safety summary separate from detailed tests", () => {
    const parsed = parseCoaText([
      "Modern Canna",
      "Potency Summary (As Received) Terpenes Summary (Top Ten)",
      "Analyte % mg Analyte %",
      "delta 9-THC 73.8 369 d-Limonene 0.81",
      "THCa <LOQ <LOQ",
      "Analysis Summary",
      "Residual Solvents Not Tested Water Activity PASS",
      "Heavy Metals PASS Microbials PASS",
      "Potency by HPLC",
      "Total THC 73.8 100 0.1 0.9",
      "Residual Solvents by GC/MS-HS",
      "Example analyte ND PASS",
    ].join("\n"));
    assert.equal(parsed.cannabinoids.thc?.value, 73.8);
    assert.equal(parsed.cannabinoids.thca?.raw, "<LOQ");
    assert.equal(parsed.terpenes.find(({ name }) => name === "Limonene")?.measure.value, 0.81);
    assert.equal(parsed.safety.residual_solvents, "not_tested");
    assert.equal(parsed.safety.heavy_metals, "pass");
  });

  it("takes Green Analytics results from the percent column and retains reporting-limit markers", () => {
    const parsed = parseCoaText([
      "Green Analytics West Virginia",
      "METRC ID: SAMPLE-123",
      "THC 0.1 68.23 682.3",
      "THCa 0.1 < MRL < MRL",
      "Alpha-Humulene 0.05 0.25 2.5 Heavy Metals Microbials",
      "Alpha-Pinene 0.01 < MRL < MRL",
      "PASS NOT TESTED",
      "Water Activity Solvents",
      "Not Tested PASS",
    ].join("\n"));
    assert.equal(parsed.cannabinoids.thc?.value, 68.23);
    assert.equal(parsed.cannabinoids.thca?.raw, "< MRL");
    assert.equal(parsed.terpenes.find(({ name }) => name === "alpha-Humulene")?.measure.value, 0.25);
    assert.equal(parsed.safety.heavy_metals, "pass");
    assert.equal(parsed.safety.microbials, "not_tested");
  });

  it("takes US Cannalytics percent results instead of container milligrams", () => {
    const parsed = parseCoaText([
      "uscannalytics.com Regulatory Compliance Testing",
      "THCa 0.05 19.5 681",
      "Δ 9-THC 0.05 1.12 39.2",
      "Total THC 18.2 637",
      "β -Myrcene 0.007 0.623 6.23",
    ].join("\n"));
    assert.equal(parsed.cannabinoids.thc?.value, 1.12);
    assert.equal(parsed.cannabinoids.thca?.value, 19.5);
    assert.equal(parsed.cannabinoids.totalThc?.value, 18.2);
    assert.equal(parsed.terpenes.find(({ name }) => name === "beta-Myrcene")?.measure.value, 0.623);
  });

  it("separates ACS potency and adjacent summary cells", () => {
    const parsed = parseCoaText([
      "acslab.com Completion Date: 2026-11-03",
      "THCA-A 120 3.21E-5 0.012 250.0 25.0",
      "Delta-9 THC 12.0 1.31E-5 0.012 13.1 1.31 0.842%",
    ].join("\n"));
    assert.equal(parsed.cannabinoids.thc?.value, 1.31);
    assert.equal(parsed.cannabinoids.thca?.unit, "%");
  });
});

describe("ACS Laboratory safety summary", () => {
  const header = [
    "acslab.com Completion Date: 2026-11-03",
    "Potency Terpenes Heavy Metals Mycotoxins Pesticides",
  ];

  it("maps only the three named safety columns", () => {
    const parsed = parseCoaText([...header, "Tested Tested Passed Failed Not Tested"].join("\n"));
    assert.equal(parsed.safety.heavy_metals, "pass");
    assert.equal(parsed.safety.mycotoxins, "fail");
    assert.equal(parsed.safety.pesticides, "not_tested");
    assert.equal(parsed.safety.microbials, null);
    assert.equal(parsed.safety.residual_solvents, null);
  });

  it("leaves an incomplete row unknown", () => {
    const parsed = parseCoaText([...header, "Tested Tested Passed Failed", "Passed"].join("\n"));
    assert.equal(parsed.safety.heavy_metals, "unknown");
    assert.equal(parsed.safety.mycotoxins, "unknown");
    assert.equal(parsed.safety.pesticides, "unknown");
  });
});

describe("public COA layout regressions", () => {
  it("requires the Botanacor result cells and preserves ND", () => {
    const parsed = parseCoaText([
      "Certificate of Analysis https://results.botanacor.com/example",
      "Delta 8-Tetrahydrocannabinol (Delta 8-THC) 1.11 2.22 ND ND",
      "Delta 9-Tetrahydrocannabinol (Delta 9-THC) 2.33 4.55 ND ND",
      "Cannabidiol (CBD) 2.11 4.22 25 2.5",
    ].join("\n"));
    assert.equal(parsed.cannabinoids.thc?.raw, "ND");
    assert.deepEqual(parsed.cannabinoids.cbd, { value: 2.5, unit: "mg/g", raw: "2.5 mg/g" });
  });

  it("reads the MCR sample name and the reported total after the equation", () => {
    const parsed = parseCoaText([
      "Example Certificate of Analysis mcrlabs.com",
      "Sample ID # Sample Name Matrix Sample Type Date Received",
      "S25-00100 Example Citrus - 2.0g (T) Concentrate Adult Use 1/2/2025",
      "\u03949-THC \u03949-Tetrahydrocannabinol 1.42% 14.2 0.01% 0.02%",
      "Total THC = THC + (THCA * 0.877) 20.1% 201 N/A N/A",
    ].join("\n"));
    assert.equal(parsed.productName, "Example Citrus - 2.0g (T)");
    assert.equal(parsed.cannabinoids.thc?.value, 1.42);
    assert.equal(parsed.cannabinoids.totalThc?.value, 20.1);
  });

  it("does not read the Anresco action limit as an analyte result", () => {
    const parsed = parseCoaText([
      "Example Certificate of Analysis anresco.com",
      "\u0394 9 THC 1 4 ND ND ND - -",
      "Total THC - - ND ND ND 12 Pass",
    ].join("\n"));
    assert.equal(parsed.cannabinoids.totalThc?.raw, "ND");
    assert.equal(parsed.safety.pesticides, null);
  });

  it("maps Kaycha's result values to the matching cannabinoid headers", () => {
    const parsed = parseCoaText([
      "Kaycha Labs",
      "Total THC Total CBD Total Cannabinoids",
      "21.4% <LOQ 24.8%",
      "CBD CBDA D8-THC D9-THC THCA",
      "% ND ND ND 1.5 22.7",
      "mg/g ND ND ND 15 227",
      "BETA-MYRCENE 0.01 TESTED 1.23 0.123",
    ].join("\n"));
    assert.equal(parsed.cannabinoids.thc?.value, 1.5);
    assert.equal(parsed.cannabinoids.thca?.value, 22.7);
    assert.equal(parsed.terpenes[0]?.measure.value, 0.123);
  });

  it("reads Infinite Chemical's percent column instead of mg per unit", () => {
    const parsed = parseCoaText([
      "Certificate of Analysis infinitecal.com",
      "\u0394 9-THC 0.11 0.07 0.25 2.5 12.5",
      "\u03b2 -Myrcene 0.01 0.005 0.014 0.14",
      "Pesticides Example Method 01/01/2025 Pass",
    ].join("\n"));
    assert.equal(parsed.cannabinoids.thc?.value, 0.25);
    assert.equal(parsed.terpenes[0]?.measure.value, 0.014);
    assert.equal(parsed.safety.pesticides, "pass");
  });
});

it("requires a panel verdict and isolates neighboring results", () => {
  for (const token of ["ND", "not detected", "below LOQ", "did not pass", "<LOQ"]) {
    const result = parseCoaText("Lab Report\nTotal THC 12%\nPesticides: " + token + "\nHeavy Metals: Passed");
    assert.equal(result.safety.pesticides, "unknown", token);
    assert.equal(result.safety.heavy_metals, "pass");
  }
});

it("keeps limits out of arithmetic and preserves a measured zero", () => {
  const record = libraryRecord("Sample: Example\nTotal THC: <0.02%\nTHCA: ND\nCBD: 0%\nCBN: <LOQ", "limit");
  const parsed = parsedCoaSchema.parse(record.parsed);
  assert.equal(parsed.cannabinoids.totalThc?.limit, 0.02);
  assert.equal(parsed.cannabinoids.totalThc?.value, null);
  assert.equal(parsed.cannabinoids.cbd?.value, 0);
  assert.equal(parsed.cannabinoids.cbn?.raw, "<LOQ");
  assert.equal(parsed.totals.thc.computed, null);
  assert.equal(trackerToCsv([record], "VA").split("\r\n")[1].split(",")[5], '""');
  assert.match(comparisonToCsv(compareCoas([record, libraryRecord("Total THC: 2%", "two")])), /<0\.02%/);
});

it("normalizes old saved nondetects without mutating the original", () => {
  const record = libraryRecord("Product: Example\nTotal THC: 0%\nCBD: 0%", "legacy");
  record.parsed.parserVersion = 2;
  record.parsed.cannabinoids.totalThc = { value: 0, raw: "<0.05%", unit: "%" };
  const decoded = parsedCoaSchema.parse(record.parsed);
  assert.equal(decoded.cannabinoids.totalThc?.value, null);
  assert.equal(decoded.cannabinoids.totalThc?.limit, 0.05);
  assert.equal(decoded.totals.thc.reported, null);
  assert.equal(decoded.cannabinoids.cbd?.value, 0);
  assert.equal(record.parsed.cannabinoids.totalThc?.value, 0);
});

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

process.env.DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://canna:canna@127.0.0.1:5432/cannaspecific";
process.env.DATABASE_SSL = "disable";
process.env.NODE_ENV = "test";
process.env.ADMIN_TOKEN = "test-admin-token";
delete process.env.RESEND_API_KEY;
delete process.env.EMAIL_FROM;
delete process.env.SENDGRID_API_KEY;
delete process.env.SENDGRID_FROM_EMAIL;

const { initDb, closeDb, getSql } = await import("./db");
const { createExpressApp, attachErrorHandler } = await import("./app");
const { registerRoutes } = await import("./routes");
const { coaRateLimit, submissionRateLimit } = await import("./rate-limit");
const { COA_SAMPLES } = await import("@shared/coa-samples");
const { buildEmptyPdf, buildTextPdf } = await import("./text-pdf");

let server: Server;
let base = "";

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const waitlistBody = {
  fullName: "Test Avery",
  email: "test-avery@example.com",
  role: "researcher",
  company: "Lab Notes",
  state: "FL",
  message: "Comparing certificates.",
  subscribeToUpdates: true,
  ageConfirmed: true,
  companyWebsite: "",
};

before(async () => {
  const ready = await initDb();
  assert.equal(ready, true, "local Postgres should accept the test database");
  const sql = getSql();
  await sql`DELETE FROM submissions WHERE email LIKE 'test-%@example.com'`;
  await sql`DELETE FROM coa_records WHERE source_name LIKE 'test-%'`;
  const app = createExpressApp();
  registerRoutes(app);
  attachErrorHandler(app);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const address = server.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  const sql = getSql();
  await sql`DELETE FROM submissions WHERE email LIKE 'test-%@example.com'`;
  await sql`DELETE FROM coa_records WHERE source_name LIKE 'test-%'`;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  await closeDb();
});

describe("submission flow", { concurrency: 1 }, () => {
  it("saves a waitlist row when email is not configured and does not pretend mail sent", async () => {
    submissionRateLimit.reset();
    const response = await post("/api/waitlist", waitlistBody);
    assert.equal(response.status, 201);
    assert.equal(response.body.success, true);
    assert.equal(response.body.duplicate, false);
    assert.equal(response.body.emailSent, false);
    assert.equal(response.body.message, "You're on the list! We saved your spot.");
    assert.doesNotMatch(response.body.message, /could not be sent/);

    const sql = getSql();
    const rows = await sql<
      { email: string; role: string; email_status: string; notify_status: string; company: string }[]
    >`SELECT email, role, email_status, notify_status, company FROM submissions WHERE email = 'test-avery@example.com'`;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].role, "researcher");
    assert.equal(rows[0].company, "Lab Notes");
    assert.equal(rows[0].email_status, "skipped");
    assert.equal(rows[0].notify_status, "skipped");
    assert.match(String(rows[0].email_status), /skipped/);
  });

  it("dedupes a second waitlist signup for the same email", async () => {
    submissionRateLimit.reset();
    const response = await post("/api/waitlist", { ...waitlistBody, fullName: "Someone Else" });
    assert.equal(response.status, 200);
    assert.equal(response.body.duplicate, true);
    const sql = getSql();
    const rows = await sql`SELECT id FROM submissions WHERE email = 'test-avery@example.com' AND kind = 'waitlist'`;
    assert.equal(rows.length, 1);
  });

  it("rejects an invalid email and does not write a row", async () => {
    submissionRateLimit.reset();
    const response = await post("/api/waitlist", { ...waitlistBody, email: "nope" });
    assert.equal(response.status, 400);
    assert.equal(response.body.success, false);
    const sql = getSql();
    const rows = await sql`SELECT id FROM submissions WHERE email = 'nope'`;
    assert.equal(rows.length, 0);
  });

  it("drops honeypot submissions without writing", async () => {
    submissionRateLimit.reset();
    const response = await post("/api/partner", {
      fullName: "Bot Buyer",
      email: "test-bot@example.com",
      role: "dispensary",
      company: "Spam Co",
      state: "FL",
      message: "Buy cheap links for your site today please.",
      ageConfirmed: true,
      companyWebsite: "https://spam.example",
    });
    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
    const sql = getSql();
    const rows = await sql`SELECT id FROM submissions WHERE email = 'test-bot@example.com'`;
    assert.equal(rows.length, 0);
  });

  it("saves a distinct partner inquiry for an email that is already on the waitlist", async () => {
    submissionRateLimit.reset();
    const response = await post("/api/partner", {
      fullName: "Test Avery",
      email: "test-avery@example.com",
      role: "cultivator",
      company: "North Field",
      state: "Florida",
      message: "We want a pilot across two flower rooms.",
      ageConfirmed: true,
      companyWebsite: "",
    });
    assert.equal(response.status, 201);
    assert.equal(response.body.success, true);
    assert.equal(response.body.emailSent, false);
    assert.equal(response.body.message, "We saved your inquiry. We'll read it and reply when we can.");
    assert.doesNotMatch(response.body.message, /could not be sent/);
    const sql = getSql();
    const rows = await sql`SELECT kind FROM submissions WHERE email = 'test-avery@example.com' ORDER BY kind`;
    assert.deepEqual(rows.map((row) => row.kind), ["partner", "waitlist"]);
  });

  it("hides submissions until the admin token is presented, then exports CSV", async () => {
    const open = await fetch(`${base}/api/admin/submissions`);
    assert.equal(open.status, 401);
    const legacy = await fetch(`${base}/api/interests`);
    assert.equal(legacy.status, 404);

    const allowed = await fetch(`${base}/api/admin/submissions`, {
      headers: { "x-admin-token": "test-admin-token" },
    });
    assert.equal(allowed.status, 200);
    const payload = await allowed.json();
    assert.equal(payload.success, true);
    assert.ok(payload.data.some((row: { email: string }) => row.email === "test-avery@example.com"));

    const csv = await fetch(`${base}/api/admin/submissions.csv`, {
      headers: { authorization: "Bearer test-admin-token" },
    });
    assert.equal(csv.status, 200);
    const text = await csv.text();
    assert.match(text, /test-avery@example.com/);
    assert.match(csv.headers.get("content-type") ?? "", /text\/csv/);
  });

  it("rate limits a burst of posts", async () => {
    submissionRateLimit.reset();
    let blocked = 0;
    for (let i = 0; i < 9; i += 1) {
      const response = await post("/api/waitlist", {
        ...waitlistBody,
        email: `test-rate-${i}@example.com`,
      });
      if (response.status === 429) blocked += 1;
    }
    assert.equal(blocked, 1);
    const sql = getSql();
    const rows = await sql`SELECT count(*)::int AS count FROM submissions WHERE email LIKE 'test-rate-%@example.com'`;
    assert.equal(rows[0].count, 8);
  });

  it("reads a certificate only with the admin token and an age confirmation", async () => {
    coaRateLimit.reset();
    const hidden = await fetch(`${base}/api/coa/records`);
    assert.equal(hidden.status, 401);

    const missingAge = await post("/api/coa/parse", {
      text: COA_SAMPLES[0].text,
      sourceName: "test-harbor.txt",
      remember: false,
    });
    assert.equal(missingAge.status, 401);

    const authedNoAge = await post("/api/coa/parse", {
      text: COA_SAMPLES[0].text,
      sourceName: "test-harbor.txt",
      remember: false,
    }, { "x-admin-token": "test-admin-token" });
    assert.equal(authedNoAge.status, 400);
    assert.match(authedNoAge.body.message, /21 or older/);

    const parsed = await post("/api/coa/parse", {
      text: COA_SAMPLES[0].text,
      sourceName: "test-harbor.txt",
      ageConfirmed: true,
      remember: true,
    }, { "x-admin-token": "test-admin-token" });
    assert.equal(parsed.status, 200);
    assert.equal(parsed.body.success, true);
    assert.equal(parsed.body.data.productName, "Harbor Kush Flower");
    assert.equal(parsed.body.data.totals.thc.status, "ok");
    assert.equal(parsed.body.db, true);
    assert.ok(parsed.body.saved?.id);

    const retry = await post("/api/coa/parse", {
      text: COA_SAMPLES[0].text, sourceName: "test-renamed.txt", ageConfirmed: true, remember: true,
    }, { "x-admin-token": "test-admin-token" });
    assert.equal(retry.body.saved.id, parsed.body.saved.id);
    const headers = { "x-admin-token": "test-admin-token" };
    const sql = getSql();
    await sql`INSERT INTO coa_records (label, source_name, parsed)
      SELECT 'Test page', 'test-page.txt', parsed FROM coa_records CROSS JOIN generate_series(1, 50)
      WHERE id = ${parsed.body.saved.id}`;
    const first = await (await fetch(`${base}/api/coa/records`, { headers })).json();
    assert.equal(first.data.length, 50);
    assert.ok(first.next);
    const second = await (await fetch(`${base}/api/coa/records?cursor=${encodeURIComponent(first.next)}`, { headers })).json();
    assert.equal(second.next, null);
    assert.equal(second.data.length, 1);
    assert.equal(new Set([...first.data, ...second.data].map(row => row.id)).size, 51);
    await sql`DELETE FROM coa_records WHERE source_name = 'test-page.txt'`;
    const listed = await fetch(`${base}/api/coa/records`, {
      headers: { "x-admin-token": "test-admin-token" },
    });
    assert.equal(listed.status, 200);
    const listBody = await listed.json();
    assert.equal(listBody.db, true);
    assert.ok(listBody.data.some((row: { serverId: string }) => row.serverId === parsed.body.saved.id));

    const removed = await fetch(`${base}/api/coa/records/${parsed.body.saved.id}`, {
      method: "DELETE",
      headers: { "x-admin-token": "test-admin-token" },
    });
    assert.equal(removed.status, 200);
  });

  it("reads a text-layer PDF and reports an empty scan without storing the file", async () => {
    coaRateLimit.reset();
    const pdf = buildTextPdf(COA_SAMPLES[1].text.split(/\n/));
    const response = await fetch(`${base}/api/coa/parse?remember=1`, {
      method: "POST",
      headers: {
        "content-type": "application/pdf",
        "x-admin-token": "test-admin-token",
        "x-age-confirmed": "yes",
        "x-coa-filename": "test-citrus.pdf",
      },
      body: pdf,
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.data.productName, "Citrus Drift Live Resin");
    assert.equal(body.data.totals.thc.status, "mismatch");
    assert.equal(body.data.sourceKind, "pdf");
    const sql = getSql();
    const rows = await sql<{ source_name: string }[]>`
      SELECT source_name FROM coa_records WHERE id = ${body.saved.id}
    `;
    assert.equal(rows[0]?.source_name, "test-citrus.pdf");
    await sql`DELETE FROM coa_records WHERE id = ${body.saved.id}`;

    const empty = await fetch(`${base}/api/coa/parse`, {
      method: "POST",
      headers: {
        "content-type": "application/pdf",
        "x-admin-token": "test-admin-token",
        "x-age-confirmed": "yes",
        "x-coa-filename": "test-scan.pdf",
      },
      body: buildEmptyPdf(),
    });
    assert.equal(empty.status, 422);
    const emptyBody = await empty.json();
    assert.match(emptyBody.message, /Scans need local OCR/);
  });

  it("reads 30 synthetic PDFs before pausing and supplies a retry interval", async () => {
    coaRateLimit.reset();
    const headers = { "x-admin-token": "test-admin-token", "x-age-confirmed": "yes",
      "content-type": "application/pdf" };
    for (let n = 0; n <= 30; n++) {
      const response = await fetch(`${base}/api/coa/parse`, {
        method: "POST", headers, body: buildTextPdf(["Product: Example", "Batch: EX-" + n, "Total THC: 12%"]),
      });
      assert.equal(response.status, n === 30 ? 429 : 200);
      if (n === 30) assert.ok(Number(response.headers.get("Retry-After")) > 0);
      else assert.equal((await response.json()).data.cannabinoids.totalThc.value, 12);
    }
    coaRateLimit.reset();
  });
});

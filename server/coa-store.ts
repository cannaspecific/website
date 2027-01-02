import { createHash } from "node:crypto";
import { desc, eq, isNotNull, sql } from "drizzle-orm";
import {
  coaRecordLabel,
  parsedCoaSchema,
  type CoaLibraryRecord,
  type ParsedCoa,
} from "@shared/coa";
import { coaRecords } from "@shared/schema";
import { getDb } from "./db";

function toRecord(row: { id: string; parsed: unknown }): CoaLibraryRecord | null {
  const parsed = parsedCoaSchema.safeParse(row.parsed);
  if (!parsed.success) return null;
  return { id: row.id, serverId: row.id, parsed: parsed.data };
}

export async function listCoaRecords(cursor?: string, limit = 50) {
  const [stamp, id] = cursor?.split("|") ?? [];
  const rows = await getDb().select({
    id: coaRecords.id, parsed: coaRecords.parsed,
    stamp: sql<string>`to_char(${coaRecords.createdAt}, 'YYYY-MM-DD HH24:MI:SS.US')`,
  }).from(coaRecords)
    .where(cursor ? sql`(${coaRecords.createdAt}, ${coaRecords.id}) < (${stamp}::timestamp, ${id})` : undefined)
    .orderBy(desc(coaRecords.createdAt), desc(coaRecords.id)).limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const data = page.flatMap(row => toRecord(row) ?? []);
  return { data, skipped: page.length - data.length,
    next: rows.length > limit ? last.stamp + "|" + last.id : null };
}

export async function insertCoaRecord(parsed: ParsedCoa, source?: string | Buffer): Promise<CoaLibraryRecord> {
  const db = getDb();
  // Single private library. Scope by tenant before enabling multiple accounts.
  const id = createHash("sha256").update(JSON.stringify([parsed.parserVersion, parsed.sourceKind, source === undefined]))
    .update(source ?? JSON.stringify(parsed)).digest("hex");
  const inserted = await db
    .insert(coaRecords)
    .values({
      id,
      label: coaRecordLabel(parsed).slice(0, 180),
      sourceName: parsed.sourceName,
      sampleData: parsed.sampleData,
      parsed,
    })
    .onConflictDoNothing({ target: coaRecords.id })
    .returning();
  const row = inserted[0] ?? (await db.select().from(coaRecords).where(eq(coaRecords.id, id)).limit(1))[0];
  if (!row) throw new Error("Certificate was not stored.");
  const record = toRecord(row);
  if (!record) throw new Error("Stored certificate could not be read back.");
  return record;
}

export async function deleteCoaRecord(id: string): Promise<boolean> {
  const db = getDb();
  const removed = await db.delete(coaRecords).where(eq(coaRecords.id, id)).returning({ id: coaRecords.id });
  return removed.length > 0;
}

export async function flagCoaRecord(id: string, note: string): Promise<boolean> {
  const rows = await getDb().update(coaRecords).set({ reviewNote: note }).where(eq(coaRecords.id, id))
    .returning({ id: coaRecords.id });
  return rows.length > 0;
}

export async function listFlaggedCoas() {
  return getDb().select({ id: coaRecords.id, label: coaRecords.label, note: coaRecords.reviewNote })
    .from(coaRecords).where(isNotNull(coaRecords.reviewNote)).orderBy(desc(coaRecords.createdAt)).limit(50);
}

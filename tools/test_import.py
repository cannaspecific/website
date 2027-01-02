import io
import sqlite3
import unittest
from import_observations import FIELDS, ingest


class ImportChecks(unittest.TestCase):
    def test_rollback_and_repeat(self):
        db = sqlite3.connect(":memory:")
        db.executescript("""
        CREATE TABLE sessions(id PRIMARY KEY,participant,report,form,route,amount,unit,
                              exposure,uncertainty,prior_use,co_use,observed_at,consent_ref);
        CREATE TABLE outcomes(session,endpoint,minutes,baseline,rating,scale,
                              PRIMARY KEY(session,endpoint,minutes));
        """)
        header = ",".join(FIELDS) + "\n"
        row = ",".join(["a"*32, "b"*32, "c"*64, "flower", "smoked", "1", "unit",
                        "1", "high", "unknown", "no", "2026-01-01T00:00:00Z", "21+",
                        "d"*32, "sleepiness", "60", "1", "2", "0-10"]) + "\n"
        for bad in (row, row.replace("21+", "no"), row.replace("sleepiness,60,1", "sleepiness,45,nan")):
            with self.assertRaises(ValueError):
                ingest(db, io.StringIO(header + row + bad))
            self.assertEqual(db.execute("SELECT count(*) FROM sessions").fetchone()[0], 0)
        self.assertEqual(ingest(db, io.StringIO(header + row + row.replace("60,", "90,"))), 2)
        self.assertEqual(db.execute("SELECT count(*) FROM sessions").fetchone()[0], 1)


if __name__ == "__main__":
    unittest.main()

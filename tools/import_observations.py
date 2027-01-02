"""Import authorized observations only. Input is a restricted, pseudonymous CSV."""
import csv
import math
import re
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

FIELDS = ("session_id participant_id report_sha256 product_form route amount amount_unit "
          "estimated_thc_mg uncertainty prior_use co_use observed_at adult_attested "
          "consent_ref endpoint minutes baseline rating scale").split()


def number(value, upper=None):
    n = float(value)
    if not math.isfinite(n) or n < 0 or (upper is not None and n > upper):
        raise ValueError
    return n


def ingest(db, stream):
    reader = csv.DictReader(stream)
    if reader.fieldnames != FIELDS:
        raise ValueError("Use the exact observation template headers")
    db.execute("PRAGMA foreign_keys=ON")
    with db:
        count = 0
        for i, row in enumerate(reader, 2):
            try:
                if None in row or any(not x or x != x.strip() for x in row.values()):
                    raise ValueError
                for key in ("session_id","participant_id","consent_ref"):
                    if not re.fullmatch("[a-f0-9]{32}", row[key]):
                        raise ValueError
                if row["adult_attested"] != "21+" or row["route"] not in ("oral","smoked","vaporized"):
                    raise ValueError
                if row["product_form"] not in ("flower","concentrate","edible","beverage","oil","capsule"):
                    raise ValueError
                if row["amount_unit"] not in ("mg","g","mL","unit") or number(row["amount"]) == 0:
                    raise ValueError
                if row["uncertainty"] not in ("low","medium","high") or row["prior_use"] not in (
                        "none","occasional","regular","unknown") or row["co_use"] not in ("yes","no","unknown"):
                    raise ValueError
                when = datetime.fromisoformat(row["observed_at"].replace("Z","+00:00"))
                if when.utcoffset() is None or not re.fullmatch("[a-f0-9]{64}",row["report_sha256"]):
                    raise ValueError
                if row["scale"] != "0-10" or row["endpoint"] not in (
                        "sleepiness","relaxation","anxiety","dizziness","unpleasantness"):
                    raise ValueError
                if not row["minutes"].isdigit():
                    raise ValueError
                sid = row["session_id"]
                values = (sid,row["participant_id"],row["report_sha256"],row["product_form"],row["route"],
                          number(row["amount"]),row["amount_unit"],number(row["estimated_thc_mg"]),
                          row["uncertainty"],row["prior_use"],row["co_use"],when.isoformat(),row["consent_ref"])
                existing = db.execute("SELECT * FROM sessions WHERE id=?", (sid,)).fetchone()
                if not existing:
                    db.execute("INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", values)
                elif tuple(existing) != values:
                    raise ValueError
                db.execute("INSERT INTO outcomes VALUES (?,?,?,?,?,?)",
                           (sid,row["endpoint"],int(row["minutes"]),number(row["baseline"],10),
                            number(row["rating"],10),row["scale"]))
                count += 1
            except (ValueError, sqlite3.IntegrityError, OverflowError):
                raise ValueError(f"Rejected row {i}. Check scope, fields, consent, report and duplicates.") from None
    return count


if __name__ == "__main__":
    path = Path(sys.argv[1]).resolve()
    if path.is_relative_to(Path(__file__).resolve().parents[1]):
        raise ValueError("Database must be outside the repository")
    db = sqlite3.connect(path.as_uri()+"?mode=rw",uri=True)
    with open(sys.argv[2], encoding="utf-8-sig", newline="") as stream:
        print("Outcomes imported:", ingest(db,stream))
    db.close()

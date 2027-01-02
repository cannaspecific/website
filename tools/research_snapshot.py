"""Build a new private SQLite research snapshot. Never overwrite a review database."""
import csv, hashlib, json, sqlite3, sys
from pathlib import Path
import openpyxl

root, source, out = map(Path, sys.argv[1:])
if out.resolve().is_relative_to(Path(__file__).resolve().parents[1]) or out.exists():
    raise ValueError("Choose a new private database outside the checkout")
db = sqlite3.connect(out)
db.executescript("""
PRAGMA foreign_keys=ON;
CREATE TABLE sources(digest TEXT PRIMARY KEY, name TEXT, rights TEXT);
CREATE TABLE reports(id TEXT PRIMARY KEY, source TEXT REFERENCES sources, lab TEXT, batch TEXT,
 product TEXT, tested TEXT, pages INTEGER, truncated INTEGER, parser INTEGER, state TEXT, parsed TEXT);
CREATE INDEX report_batch ON reports(batch);
CREATE TABLE measurements(report TEXT REFERENCES reports, kind TEXT, analyte TEXT, value REAL,
 unit TEXT, raw TEXT, upper_limit REAL, mg_g REAL, PRIMARY KEY(report,kind,analyte));
CREATE INDEX by_analyte ON measurements(kind,analyte,mg_g);
CREATE TABLE panels(report TEXT REFERENCES reports,panel TEXT,status TEXT,PRIMARY KEY(report,panel));
CREATE TABLE tracker(source TEXT REFERENCES sources,sheet TEXT,line INTEGER,batch TEXT,form TEXT,
 data TEXT,PRIMARY KEY(source,sheet,line));
CREATE VIEW candidate_matches AS SELECT r.id,t.sheet,t.line FROM reports r JOIN tracker t
 ON r.batch=t.batch WHERE length(r.batch)>=4 AND r.batch NOT IN ('NONE','UNKNOWN','N/A','NULL');
CREATE TABLE aggregate_labels(source TEXT REFERENCES sources,line INTEGER,name TEXT,thc TEXT,
 cbd TEXT,terpene TEXT,effects TEXT,PRIMARY KEY(source,line));
CREATE TABLE studies(source TEXT REFERENCES sources,line INTEGER,title TEXT,url TEXT,year TEXT,
 PRIMARY KEY(source,line));
CREATE TABLE literature_index(source TEXT REFERENCES sources,line INTEGER,document TEXT,
 text_digest TEXT,PRIMARY KEY(source,line));
CREATE TABLE reviews(id INTEGER PRIMARY KEY, report TEXT REFERENCES reports NOT NULL,
 reviewer TEXT NOT NULL, reviewed_at TEXT DEFAULT CURRENT_TIMESTAMP, decision TEXT CHECK(decision IN
 ('verified','rejected','pending')) NOT NULL, evidence TEXT NOT NULL);
CREATE TABLE sessions(id TEXT PRIMARY KEY, participant TEXT NOT NULL, report TEXT NOT NULL REFERENCES reports,
 form TEXT NOT NULL, route TEXT NOT NULL, amount REAL CHECK(amount>0), amount_unit TEXT, exposure_mg REAL,
 uncertainty TEXT, prior_use TEXT, co_use TEXT, observed_at TEXT, consent_ref TEXT NOT NULL);
CREATE TABLE outcomes(session TEXT REFERENCES sessions, endpoint TEXT, minutes INTEGER,
 baseline REAL,rating REAL,scale TEXT,PRIMARY KEY(session,endpoint,minutes));
CREATE VIEW eligible AS SELECT s.*,o.endpoint,o.minutes,o.baseline,o.rating,o.scale
 FROM sessions s JOIN outcomes o ON o.session=s.id JOIN reports r ON r.id=s.report
 WHERE r.state='unverified' AND r.truncated=0 AND length(trim(r.batch))>0
 AND (SELECT decision FROM reviews WHERE report=r.id ORDER BY id DESC LIMIT 1)='verified'
 AND length(trim(s.consent_ref))>0 AND length(trim(s.participant))>0 AND length(trim(s.route))>0
 AND length(trim(s.form))>0 AND s.amount>0 AND length(trim(s.amount_unit))>0
 AND s.observed_at IS NOT NULL AND o.minutes>=0 AND o.rating IS NOT NULL AND o.baseline IS NOT NULL;
""")

def register(path, rights="private"):
    with path.open("rb") as stream:
        digest=hashlib.sha256(stream.read()).hexdigest()
    db.execute("INSERT INTO sources VALUES(?,?,?)",(digest,path.name,rights))
    return digest


def batch(val):
    return str(val).strip().upper() if val is not None else None


src=register(source)
for row in json.loads(source.read_text(encoding="utf8"))["reports"]:
    p=row.get("parsed") or {}
    key=row["hash"]
    db.execute("INSERT INTO reports VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        (key,src,p.get("labName"),batch(p.get("batchId")),p.get("productName"),p.get("testDate"),
         row.get("pages"),row.get("truncated"),p.get("parserVersion"),row["state"],json.dumps(p)))
    for kind,items in (("cannabinoid",p.get("cannabinoids",{}).items()),
                       ("terpene",[(v["name"],v["measure"]) for v in p.get("terpenes",[])])):
        for name,m in items:
            if not m:
                continue
            value,unit=m["value"],m["unit"]
            factor={"%":10,"mg/g":1}.get(unit)
            normalized=value*factor if value is not None and factor and p["parserVersion"]>=3 else None
            db.execute("INSERT INTO measurements VALUES(?,?,?,?,?,?,?,?)",
                (key,kind,name,value,unit,m["raw"],m.get("limit"),normalized))
    db.executemany("INSERT INTO panels VALUES(?,?,?)",[(key,k,v) for k,v in p.get("safety",{}).items()])

tracker=next(root.rglob("strains.xlsx"))
src=register(tracker)
for sheet in openpyxl.load_workbook(tracker,read_only=True,data_only=True):
    rows=iter(sheet.values)
    headers=next(rows)
    for i,row in enumerate(rows,2):
        if not row[0]:
            continue
        item=dict(zip(headers,row))
        db.execute("INSERT INTO tracker VALUES(?,?,?,?,?,?)",(src,sheet.title,i,
            batch(item.get("Batch #")),item.get("Form"),json.dumps(item,default=str)))

for name in ["leafly_strain_data.csv","merged_strains_cleaned.csv","cannabis_studies_complete_2025_classified.csv"]:
    path=next(root.rglob(name))
    src=register(path,"local audit only, reuse unverified")
    with path.open(encoding="utf-8-sig",newline="") as stream:
        for i,row in enumerate(csv.DictReader(stream),2):
            if "study_title" in row:
                db.execute("INSERT INTO studies VALUES(?,?,?,?,?)",(src,i,row["study_title"],row["study_link"],row["study_year"]))
            else:
                labels=row.get("effects_clean") or json.dumps({k:row.get(k) for k in
                    ("relaxed","happy","euphoric","uplifted","sleepy","anxious","paranoid","dizzy","dry_mouth","dry_eyes")})
                db.execute("INSERT INTO aggregate_labels VALUES(?,?,?,?,?,?,?)",(src,i,
                    row.get("name") or row.get("strain_name"),row.get("thc_level") or row.get("thc_standardized"),
                    row.get("cbd_standardized"),row.get("most_common_terpene"),labels))
path=root/"cannadata pubmed"/"cannabis_dataset_filtered.jsonl"
src=register(path,"index only, check rights per document")
with path.open(encoding="utf8") as stream:
    for i,line in enumerate(stream,1):
        entry=json.loads(line)
        db.execute("INSERT INTO literature_index VALUES(?,?,?,?)",(src,i,entry["source_file"],
            hashlib.sha256(entry["text_content"].encode()).hexdigest()))
db.commit()
assert db.execute("PRAGMA integrity_check").fetchone()==("ok",)
assert not db.execute("PRAGMA foreign_key_check").fetchall()
for name in ("reports","measurements","panels","tracker","candidate_matches","aggregate_labels","studies","literature_index","eligible"):
    print(name,db.execute("SELECT count(*) FROM "+name).fetchone()[0])
db.close()

# Private research workflow

Run from the checkout with Node dependencies installed and a separate Python 3.11 environment. Use private, access-controlled storage outside the repository. The SQLite file is unencrypted. Do not load personal observations until authorization, security, retention, deletion, and ethics requirements have been reviewed. No research service is deployed.

## Create an immutable input snapshot

The following PowerShell example assumes an authorized archive in ../archive with PDFs in reports. The scripts use a new output filename for each run.

```powershell
python -m pip install openpyxl scikit-learn==1.7.2 numpy
node_modules/.bin/tsx.cmd tools/private-import.mts ../archive/reports ../snapshot.json
python tools/research_snapshot.py ../archive ../snapshot.json ../snapshot.sqlite
python -m unittest discover -s tools -p "test_*.py"
python tools/evaluate_effects.py ../snapshot.sqlite ../evaluation.csv
```

The archive adapter expects one strains.xlsx, leafly_strain_data.csv, merged_strains_cleaned.csv, cannabis_studies_complete_2025_classified.csv and cannadata pubmed/cannabis_dataset_filtered.jsonl. Source files are not distributed. Check rights before use. Automated study summaries are excluded. Strain label percentages are aggregate audit data only. They must never be matched to a COA by name for individual prediction.

The importer deduplicates identical PDF bytes. Verify batch, product form, lab, units, reported totals, limits and individual rows against each original. Record a review in the reviews table using the report digest, reviewer code, decision and evidence such as page and table references. A candidate batch match is insufficient. Use pending or rejected for unresolved records. Never promote OCR guesses. See [offline scan review](scan-review.md).

## Import eligible observations

Use a working copy of the database. Copy the header in observations.csv outside the repository. One row is one outcome at one elapsed minute. Use independently generated 32-character lowercase hexadecimal session, participant and consent references. Keep identity and permission records separately. Reuse session fields for multiple observations. The report digest must identify the original PDF. Use timezone-qualified ISO timestamps. Never substitute a measured concentration for exposure. Leave incomplete observations out of this strict import.

Use 21+ for confirmed adults. Routes are oral, smoked or vaporized. Forms are flower, concentrate, edible, beverage, oil or capsule. Amount units are mg, g, mL or unit. Exposure uncertainty is low, medium or high. Prior use is none, occasional, regular or unknown. Co-use is yes, no or unknown. Endpoints are sleepiness, relaxation, anxiety, dizziness or unpleasantness. Use 0-10 for the scale. Validate the underlying consent and permission for each use separately. The importer checks field formats only.

```powershell
python tools/import_observations.py ../working.sqlite ../authorized.csv
python tools/evaluate_effects.py ../working.sqlite ../evaluation-next.csv
```

The exploratory session evaluation compares change in sleepiness at 60 minutes within each route. It requires a verified, untruncated report and complete chemistry. Five folds keep connected participant and batch groups together. The 100-row and 20-group floors are software checks only. Before any application, determine a meaningful improvement and sample size, evaluate other times, test new laboratories and later cohorts, and calibrate uncertainty. Never interpret association as causation. No individual predictions or medical recommendations.

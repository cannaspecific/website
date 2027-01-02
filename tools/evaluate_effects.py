"""Internal retrospective evaluation only. No individual prediction API."""
import csv
import json
import re
import sqlite3
import sys
from pathlib import Path

import numpy as np
from sklearn.feature_extraction import DictVectorizer
from sklearn.linear_model import Ridge, QuantileRegressor
from sklearn.model_selection import GroupKFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler


def percent(text):
    if not text or not re.fullmatch(r"\d+(?:\.\d+)?%", text.strip()):
        return None
    n = float(text.strip()[:-1])
    return n if 0 <= n <= 100 else None


def family(name):
    # Conservative grouping by first alphabetic token. This cannot resolve aliases.
    tokens = re.findall("[a-z]+", (name or "").lower())
    return tokens[0] if tokens else ""


def components(rows):
    # A participant or batch shared across rows forces a shared fold, transitively.
    parents = {}

    def root(x):
        parents.setdefault(x, x)
        while parents[x] != x:
            parents[x] = parents[parents[x]]
            x = parents[x]
        return x

    for row in rows:
        a, b = ("person", row["participant"]), ("batch", row["batch"])
        parents[root(a)] = root(b)
    return [root(("person", r["participant"]))[1] for r in rows]


def score(rows, groups, variants, median_fit=False):
    n = len(rows)
    # Engineering minimum for an exploratory comparison, not a power calculation.
    if n < 100 or len(set(groups)) < 20:
        return []
    y = np.array([r["target"] for r in rows])
    errors = {name: np.zeros(n) for name in variants}
    folds = GroupKFold(n_splits=5)
    for train, test in folds.split(y, groups=groups):
        assert not set(groups[i] for i in train).intersection(groups[i] for i in test)
        for name, keys in variants.items():
            if not keys:
                pred = np.median(y[train])
            else:
                def features(index):
                    return [{k: rows[i][k] for k in keys} for i in index]
                model = make_pipeline(DictVectorizer(sparse=False), StandardScaler(),
                                      QuantileRegressor(alpha=.01) if median_fit else Ridge(alpha=10))
                model.fit(features(train), y[train])
                pred = model.predict(features(test))
            errors[name][test] = np.abs(y[test] - pred)
    # Paired bootstrap resampling held-out groups. Conditional on fitted folds.
    _, index = np.unique(groups, return_inverse=True)
    sizes = np.bincount(index)
    rng = np.random.default_rng(27)
    draws = rng.multinomial(len(sizes), np.ones(len(sizes))/len(sizes), size=1000)
    result = []
    previous = None
    for name, loss in errors.items():
        delta = errors[previous] - loss if previous else np.zeros(n)
        ci = np.quantile(draws @ np.bincount(index, weights=delta) / (draws @ sizes), [.025, .975])
        result.append([name, n, len(sizes), *[round(float(x), 4) for x in
                       (loss.mean(), delta.mean(), *ci)]])
        previous = name
    return result


def aggregate(db, exclude_empty=False):
    sql = """SELECT aggregate_labels.name,thc,terpene,effects FROM aggregate_labels
             JOIN sources ON digest=source WHERE sources.name='leafly_strain_data.csv'"""
    # Select only the local strain-level source. Never join on strain to a lab record.
    data = db.execute(sql).fetchall()
    for endpoint in ("sleepy", "relaxed", "happy", "anxious", "paranoid"):
        rows, groups = [], []
        for name, raw, terp, effects in data:
            thc = percent(raw)
            labels = json.loads(effects)
            if exclude_empty and all(value == "0%" for value in labels.values()):
                continue
            target = percent(labels.get(endpoint))
            if not family(name) or not terp or thc is None or target is None:
                continue
            rows.append(dict(thc=thc, terp=terp, target=target))
            groups.append(family(name))
        for result in score(rows, groups, {"median": [], "THC": ["thc"], "THC + terpene": ["thc","terp"]}, median_fit=True):
            yield [endpoint, *result]


def session_scores(rows):
    usable = []
    for r in rows:
        keys = ["participant","batch","route","form","prior_use","co_use","uncertainty"]
        if not all(str(r.get(k) or "").strip() for k in keys):
            continue
        numeric = ["minutes","baseline","rating","exposure_mg","thc","cbd","myrcene","limonene"]
        if not all(isinstance(r.get(k), (int,float)) and np.isfinite(r[k]) and r[k]>=0 for k in numeric):
            continue
        if max(r["baseline"],r["rating"]) > 10:
            continue
        usable.append(dict(r, target=r["rating"]-r["baseline"]))
    context = ["form","minutes","baseline","exposure_mg","prior_use","co_use","uncertainty"]
    cannabinoids = context + ["thc","cbd"]
    results = {}
    for route in sorted({r["route"] for r in usable}):
        subset = [r for r in usable if r["route"] == route]
        results[route] = score(subset, components(subset), {
            "context": context, "cannabinoids": cannabinoids,
            "terpenes": cannabinoids + ["myrcene","limonene"]})
    return results


def sessions(db):
    # Use only the common scale and a prespecified first observation window.
    db.row_factory = sqlite3.Row
    query = """WITH chemistry AS (
        SELECT report, max(CASE WHEN analyte='totalThc' THEN mg_g END) thc,
        max(CASE WHEN analyte='totalCbd' THEN mg_g END) cbd,
        max(CASE WHEN lower(analyte)='myrcene' THEN mg_g END) myrcene,
        max(CASE WHEN lower(analyte)='limonene' THEN mg_g END) limonene
        FROM measurements GROUP BY report)
        SELECT e.*,r.batch,c.thc,c.cbd,c.myrcene,c.limonene FROM eligible e
        JOIN reports r ON r.id=e.report JOIN chemistry c ON c.report=e.report
        WHERE e.endpoint='sleepiness' AND e.scale='0-10' AND e.minutes=60"""
    return session_scores([dict(row) for row in db.execute(query)])


if __name__ == "__main__":
    db = sqlite3.connect(Path(sys.argv[1]).resolve().as_uri()+"?mode=ro", uri=True)
    with open(sys.argv[2], "x", newline="", encoding="utf8") as stream:
        writer = csv.writer(stream)
        writer.writerow(["sample","outcome","model","rows","groups","mae_pp","gain_vs_previous_pp","lower_pp","upper_pp"])
        for exclude in (False, True):
            for row in aggregate(db, exclude):
                writer.writerow(["exclude_all_zero" if exclude else "complete", *row])
    print("Session models:", sessions(db) or "abstain - no eligible complete observations")

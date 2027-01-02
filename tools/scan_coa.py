"""Offline OCR for private COAs. Output stays outside the repository."""
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
import pypdfium2 as pdf
from rapidocr_onnxruntime import RapidOCR


def scan(path, engine):
    if path.stat().st_size > 8 * 1024 * 1024:
        raise ValueError("File exceeds 8 MB")
    data = path.read_bytes()
    result = dict(sha256=hashlib.sha256(data).hexdigest(), method="RapidOCR 1.4.4",
                  review="required", pages=[])
    from contextlib import closing
    with closing(pdf.PdfDocument(data)) as doc:
        if not 1 <= len(doc) <= 12:
            raise ValueError("Review files of 1 to 12 pages only")
        for i in range(len(doc)):
            page = doc[i]
            scale = min(3, 2400 / max(page.get_size()))
            image = page.render(scale=scale).to_pil().convert("RGB")
            rows, _ = engine(np.asarray(image)[:, :, ::-1].copy())
            cells = [dict(box=np.asarray(box).tolist(), text=text, confidence=float(score))
                     for box, text, score in (rows or [])]
            result["pages"].append(dict(page=i+1, size=image.size, cells=cells))
            page.close()
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("files", nargs="+", type=Path)
    args = parser.parse_args()
    if args.output.resolve().is_relative_to(Path(__file__).resolve().parents[1]):
        parser.error("Choose a private output directory outside the checkout")
    args.output.mkdir(exist_ok=True, parents=True)
    engine = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    failures = 0
    for index, path in enumerate(args.files, 1):
        try:
            report = scan(path, engine)
            dest = args.output / (report["sha256"] + ".ocr.json")
            if not dest.exists():
                dest.write_text(json.dumps(report, indent=2), encoding="utf8")
            print(index, "review required", len(report["pages"]), "pages")
        except Exception as error:
            failures += 1
            print(index, "unreadable", type(error).__name__)
    raise SystemExit(int(bool(failures)))

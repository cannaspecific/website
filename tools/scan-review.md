# Private scan review

Use a local Python 3.11 virtual environment. Keep both input and output outside the repository. Install the dependencies once.

```
python -m pip install -r tools/requirements-ocr.txt
python tools/scan_coa.py ../private-review ../private-input/example.pdf
```

Pass more PDF paths to process a batch. Each scan must be at most 8 MB and 12 pages. Treat output as confidential. The JSON includes the original file digest, page numbers, image dimensions, bounding boxes and recognition scores. It is not a verified certificate.

After unlocking the reader and confirming age, open Review a local scan. Select one JSON file. Compare every cell with the original, reconstruct column headings and rows, and correct errors before confirming. If uncertain, do not save. The server receives the corrected text and digest. The saved parsed fields include reviewedScan for traceability. Keep the private JSON and original available for audit. Recognition scores do not establish measurement accuracy.

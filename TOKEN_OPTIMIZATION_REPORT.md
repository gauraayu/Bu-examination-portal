# Token and API Optimisation Report

## Processing order (code first, AI last)

```
Page image ─► OCR (Google Vision, or Tesseract offline) ─► page classification (code)
          ─► template fields / OMR / booklet-number box (code) ─► validation (code)
          ─► Gemini ONLY for an unsure cover (crop of the ID block) or a paper the rules could not total
```

| Work | Done by | Gemini? |
|---|---|---|
| Page type (cover, supplementary, instructions, writing page, blank, question paper) | rules on OCR text, several signals | never |
| OMR roll number, empty-grid detection, double marks | pixel density on the template grid | never |
| Booklet / serial number with wrong length | second OCR of that small box only | never |
| Value written in the wrong box (name in "Roll No. in words", class line) | value-type rules | only if the rules cannot decide (crop) |
| Question paper: sections, bilingual merge, "5×4=20", "attempt any five", totals | rules | only when the rules' total ≠ printed maximum |
| Marks arithmetic (attempt N of M, section and paper totals) | code | never |
| Continuation / answer pages | stored only | never |

## Single answer-sheet upload (one PDF = one student)

Only page 1 is sent to OCR and (if needed) Gemini; pages 2…n are rendered for the evaluator and stored, nothing else.
Checked by `npm run test:single` against the real API-usage table:

| Case | Pages uploaded | Pages sent to OCR | Gemini calls |
|---|---|---|---|
| 3 PDFs (4, 5, 6 pages) | 15 | 3 | 0 (covers clear) |
| 32-page booklet + 6-page booklet | 38 | 2 | ≤ 2 (first pages only) |
| Masking and building the evaluation PDF afterwards | — | 0 (no OCR again) | 0 |

Opening, annotating, downloading or re-evaluating a copy never calls OCR or Gemini (they use the stored masked PDF).

## Caching

* OCR results are cached per page image hash + engine version (`ocr_cache`); a retried batch or re-uploaded file is not read again.
* Region reads (booklet number) are cached the same way (the crop is the cached image).
* Question-paper OCR is shared: the paper read on the upload page to detect the examination is reused when the paper is processed.
* Version tags (`v2`, `osd-cols`, `table`) make a changed reading method re-read pages once, never silently mix old results.

## Gemini token estimates (per call, from the image size rule, not measured on the live API here)

| Call | Image sent | Estimated input tokens |
|---|---|---|
| Cover, whole page (old) | 1 page | ~7,740 |
| Cover, ID-block crop (current) | crop at 1280 px | ~4,100 – 5,200 (−33 % to −47 %) |
| Question paper (only when rules fail) | up to 8 pages | ~3,000 per page + OCR text |

For the three supplied documents with Tesseract, the rules alone totalled the paper (60) and classified every booklet
page, so **0 Gemini calls** were needed. With Vision the same holds unless a cover is unclear.

## Measuring on your server

```
npm run docs:test          # the three BU documents with your .env engines; prints Vision pages + Gemini tokens
npm run gemini:estimate -- file.pdf
```
Both read the real `ai_usage` / `ocr_usage` tables; nothing is estimated in those numbers.

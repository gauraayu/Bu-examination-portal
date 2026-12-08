# Document Detection — Test Report

Reference documents (supplied by the university, kept in `tests/fixtures/bu-samples/`):

| File | Pages | What it is |
|---|---|---|
| `answer-booklet-sem-wise.pdf` | 4 | Unfilled BU main answer booklet: Part-I + Part-II cover on one scan, instruction page, writing pages |
| `supplementary-copy-sample.pdf` | 11 | Filled BU supplementary / practical booklet; red-pen marks; rotated and two-page scans; blank ruled pages |
| `bu-sample-question.pdf` | 10 | EB-182 bilingual (Hindi + English) question paper, 9 printed pages + 1 blank scan |

Every page was inspected by eye before the rules were written. Expected values live only in the tests
(`tests/bu-documents.ts`, `tests/fixtures/bu-eb182-transcript.txt`), never in the detection code.

## How to run

| Command | Engine | Mocked? |
|---|---|---|
| `OCR_PROVIDER=tesseract TESSERACT_LANG=hin+eng npm run test:bu-docs` (portal running with the same settings) | Tesseract (offline) | No |
| `npm run docs:test` | Whatever `.env` configures — Google Vision + Gemini when their keys are set | No |

`docs:test` writes `DOCUMENT_DETECTION_REAL_RUN.md` with expected vs found, Vision pages and Gemini tokens.

## Important limitation of this run

The Google Vision and Gemini keys are not available in the development environment (and must not be). **All results
below are from Tesseract, the free offline engine, on the real PDFs.** Tesseract cannot read handwriting, so the
handwritten fields of the supplementary cover (name, enrollment number, date, main answer book number) were checked
on a hand-made transcript of that cover, not on OCR output. Those fields must be confirmed with `npm run docs:test`
on a machine that has the Vision / Gemini keys. Nothing here claims Vision or Gemini accuracy.

## Results — `npm run test:bu-docs` (Tesseract, 52 / 52 passed, 102 s)

### Test A — main answer booklet

| Check | Result |
|---|---|
| Page 1 recognised as the BU main booklet cover (8 independent anchors) | ✓ |
| Part-I and Part-II are one booklet; instruction and writing pages join it (1 booklet, 4 pages) | ✓ |
| Answer Book No. **0062917**, leading zeros kept (full-page reading gave "006297"; read again from its box) | ✓ |
| OMR roll-number grid empty → **no roll number** (printed 1–0 digits never used) | ✓ |
| Blank fields stay empty; no student name invented | ✓ |
| Page 2 classified as booklet instructions (not a question paper, not a cover) | ✓ |
| OMR filled synthetically (2 0 2 6 1 3 0 4) → read as `20261304`; two marks in one column → `MULTIPLE` | ✓ (bench check) |

### Test B — supplementary booklet

| Check | Result |
|---|---|
| Page 1 recognised as supplementary / practical booklet | ✓ (Tesseract) |
| Booklet serial **3462014** (read from its box) | ✓ (Tesseract) |
| All 11 pages one booklet; rotated, spread and blank pages never start a new copy | ✓ (Tesseract) |
| 6 empty ruled pages recognised as blank | ✓ (Tesseract) |
| "Ankita Deshmukh" written in *Roll No. (in words)* → stored as the **name**, never as a roll number | ✓ (transcript) |
| "MSC-I Year" on the next line → class | ✓ (transcript) |
| Enrollment R238105230003 from its boxes; subject and paper title kept apart; date 07/12/26 | ✓ (transcript) |
| Booklet serial and Main Answer Book No. kept as two fields although both are 3462014 | ✓ (transcript) |
| Existing red-pen marks are not read as marks (the portal never reads marks from scans) | ✓ by design |

### Test C — question paper EB-182

| Check | Transcript | Tesseract on the PDF |
|---|---|---|
| Paper code EB-182, additional code CC-22 | ✓ | CC-22 ✓; code read as "EB-82" ✗ (OCR dropped a digit in every footer) |
| Course, REG./PVT., Main Examination, 2026, Second Semester, title, 3 hours, 60 marks, 24 questions, 9 pages | ✓ | ✓ (course read as "M. Se." → normalised to MSC) |
| Exactly 3 sections, 24 questions (Hindi + English counted once) | ✓ | ✓ |
| 5 to attempt in every section; 1 / 4 / 7 marks; 5 + 20 + 35 = **60** | ✓ | ✓ — Section C's "5×7=35" was not read; worked out from the maximum and **flagged** |
| Instructions, footers, scanner mark not questions; Q15 (a)(b) kept inside Q15 | ✓ | ✓ |
| Blank 10th page excluded | — | ✓ |
| Question text present for all 24 | ✓ | 18 / 24 — six numbers lost by Tesseract became flagged placeholders |

### Test D — cross-document

"Environmental Microbiology" (supplementary cover) vs "Biodiversity and Conservation" (paper) → `PAPER_MISMATCH`
on that copy only; other copies are not blocked. ✓

### Through the running portal (Tesseract)

| Step | Result |
|---|---|
| Paper uploaded on the upload page → no matching examination → "MSC Second Semester Main Examination, 2026" offered and created (course, class, section, subject EB-…/Biodiversity and Conservation, max 60) | ✓ |
| Same paper again → the examination is reused, nothing duplicated | ✓ |
| Marking scheme stored: 24 questions | ✓ |
| Both booklets in one batch (15 pages) → 2 copies, every page accounted for | ✓ |
| Copy numbers 0062917 and 3462014 | ✓ |
| Supplementary without its main booklet → `SUPPLEMENTARY_UNLINKED` (tracked, awaiting association) | ✓ |
| No student created from the empty OMR grid | ✓ |

## Existing suites after the change

See the regression table in `FINAL_TESTING_REPORT.md` / the reply that delivered these files.

## Known gaps (honest list)

* Handwriting on covers needs Google Vision / Gemini; not verified here.
* Deskew and perspective correction are not implemented (orientation 90/180/270 is, via Tesseract OSD; Vision does its own).
* OMR and box positions are template coordinates shifted by the anchor word; a heavily skewed scan may need the manual
  correction screen.
* Barcodes are masked as regions but not decoded.

# OCR Accuracy, Token Use and Cost Report

Barkatullah University Digital Copy Evaluation Portal. Date: 6 December 2026.

## What was tested and how (please read first)

Two kinds of reading power exist:

| Reading | Where it was tested | Notes |
|---|---|---|
| **Google Vision + Gemini** (the real setup) | Only on your own computer. The test sandbox cannot reach Google. | Your earlier runs: `npm run ocr:check` all ✓ and Gemini 3.8 Flash working after the fixes. |
| **Tesseract** (free, offline, weaker on handwriting) | Here, on the same documents, through the real portal (upload → Process Documents) | Every result below comes from this engine. Google Vision normally reads handwriting much better, so these numbers are a **lower bound**. |

All documents are **synthetic**: the MAT-301 handwritten set and the DBMS demo set. No real student data was sent anywhere.

## 1. Results on the MAT-301 handwritten set

The set has a question paper, 5 students in one 22-page PDF, and an attendance sheet. It was processed through the browser as a normal uploader would.

| Item | Original document | Read automatically | Result |
|---|---|---|---|
| Question paper: questions and marks | 30 marks; internal OR and choices | 30 / 30 marks, choices understood | ✅ Approved automatically |
| Answer-sheet boundaries | 1–4, 5–9, 10–12, 13–18, 19–22 | Exactly the same 5 sheets | ✅ 5 / 5 |
| Continuation pages kept | 17 | 17, none lost | ✅ |
| Copy numbers (printed) | 304512–304516 | 5 / 5 exact | ✅ |
| Student names (handwritten) | 5 | 3 exact by OCR; 1 partly ("Mohd , Ari € Khan"); 1 wrong ("Poo Raghuwalichi") | ⚠️ 3 / 5 |
| Roll numbers (handwritten in boxes) | 5 | Tesseract cannot read boxed digits | ❌ 0 / 5 by OCR alone |
| **Students identified in the end** | 5 | **4 automatically**, through the attendance sheet (copy number + name). 1 needed the uploader. | ✅ 4 / 5 automatic |
| New students created | 5 | 4 automatically, plus 1 typed by the uploader | ✅ no duplicates |
| Attendance sheet rows | 6 | **Before the fix: 0 rows. After: 6 / 6 rows.** | ✅ |
| Attendance: absent student | 1 (Harsh Vardhan Tiwari) | Marked absent automatically | ✅ |
| Attendance: roll numbers (printed) | 6 | 5 clean, 1 garbled ("u2026135") | ⚠️ 5 / 6 |
| Attendance: handwritten booklet numbers | 5 | 2 exact; the rest have look-alike slips such as 4↔9 and S↔5 | ⚠️ tolerated by the matching rules |

The one copy that needed the uploader was Pooja Raghuwanshi:

- The cover name was misread.
- The roll number in the boxes was unreadable.
- The attendance sheet's roll number for her was garbled.

The portal did not guess. It showed the attendance-sheet row and pre-filled her name. The uploader typed the roll number once.

**Manual interventions for the whole batch:** 1 roll number typed, 1 click on "Mark all as absent", and 1 click on "Submit".

## 2. Fixes made in this round (all tested again on the same documents)

1. **Attendance sheet table lines.** The free engine treated table borders as text and lost whole rows (0 of 6 read).
   - Long ruled lines are now removed before reading, and only on attendance sheets and registers.
   - Now 6 of 6 rows are read.
   - On covers this step was removed again, because it damaged the boxed digits. That was found by testing, then reversed.
2. **Name recovery from the attendance sheet.** When the roll number on a cover cannot be read, the cover's printed copy number finds its row in the attendance sheet.
   - Look-alike characters are allowed (S/5, )/1, stray marks before the number).
   - One or two slips are allowed only when the name also agrees.
   - The student's name, roll and enrollment number then come from that row. Such sheets get the badge "Found via attendance sheet".
3. **Garbled attendance rows never create students.** A roll number whose shape differs from most rows (e.g. `u2026135` among `BU2026131…`) is not stored. Leading garbage in names ("lect Sneha Kushwaha") is cleaned.
4. **Copy-number mismatch is no longer raised for register slips.** The sheet's own printed number is read clearly. One or two look-alike slips in the handwritten register number no longer create a "Needs attention" item.
5. **Gemini sees only the student-details block.** Details are in section 3.

## 3. Gemini tokens and cost: before vs after

What changed:

- **Gemini is called only for covers the OCR is unsure about** (earlier round). On the 34-page test this cut Gemini calls from 34 to 4.
- **Only the cropped student-details block is sent, not the whole page** (this round). The OCR's own line positions find the block: Name, Roll No., Enrollment No., Copy No. and Subject Code labels, plus three more form rows. The crop is 1280 px wide, the same pixel density as the whole page had before, so **no detail is lost**.
- The question paper is read once per subject and reused by later batches. Pages are cached by their hash, so the same page is never paid for twice. Pressing a button twice or refreshing does not start a second job.

Image tokens for cover pages were estimated with `npm run gemini:estimate` (Gemini image tiling rule):

| Document | Before (whole page) | After (details block) | Saving |
|---|---|---|---|
| MAT-301 handwritten, 5 covers | 7,740 | 4,128 | **−47%** |
| DBMS demo set, 5 covers | 7,740 | 5,160 | **−33%** |

Estimated cost per Gemini cover call:

- **Before:** about 1,900 input + 150 output tokens ≈ **$0.0020**.
- **After:** about 1,050–1,400 input + 150 output tokens ≈ **$0.0014**.
- This uses the price set in the portal ($0.75 input / $3.75 output per million tokens). **Check Google's current price and set it under OCR Cost.**
- **A 60-student batch** needs about 10–15 unsure covers, so Gemini costs about **2 to 3 US cents**, plus one question-paper reading per subject.

Google Vision usage is 1 unit per scanned page, and cached pages are free. Measured time in the sandbox (Tesseract): **about 45–50 seconds** for paper + 22 pages + attendance sheet, end to end.

**Real numbers on your computer:**

```
npm run ocr:test -- --gemini answers.pdf
set GEMINI_COVER_CROP=0 && npm run ocr:test -- --gemini answers.pdf
```

The first command uses the crop (after). The second sends whole pages (before). Both print Gemini's own input and output token counts and the cost.

## 4. Honest limits

- Handwritten roll numbers in boxes are the hardest field. Google Vision plus Gemini on the cropped block should read most of them; Tesseract cannot.
- Real Google Vision and Gemini accuracy on these documents has **not** been measured here, because the sandbox has no access to Google. Please run the two commands above and share the output.
- Very messy handwriting, or a cover whose labels the OCR cannot find, falls back to sending the whole page (safe but costlier).
- A sheet is never linked to a student on Gemini's word alone. The page's OCR text, the attendance sheet, or the uploader must confirm it.

---

## Update — BU reference documents (code-first engine)

Measured with the offline engine (Tesseract, hin+eng) on the three supplied PDFs; Google Vision / Gemini were not
available in the development environment. Full details: `DOCUMENT_DETECTION_TEST_REPORT.md`.

| Measure | Result (Tesseract) |
|---|---|
| Page classification (25 pages) | 25 / 25 correct type or safe "unknown continuation"; 0 false new booklets |
| Booklet boundaries | 2 / 2 booklets, 15 / 15 pages accounted for |
| Printed booklet numbers | 2 / 2 (0062917, 3462014) after the box re-read; full-page reading alone: 0 / 2 |
| Empty OMR grid → no roll number | ✓ (no student created from printed bubble digits) |
| Handwritten name / enrollment (supplementary) | not measurable with Tesseract — run `npm run docs:test` with Vision |
| Question paper: questions found | 24 / 24 numbers (18 with text; 6 flagged placeholders) |
| Bilingual duplicates | 0 |
| Sections / attempt rules / marks per question | 3 / 3 sections, 5 / 5 / 5, 1 / 4 / 7 |
| Maximum marks | 60 = printed 60 (Section C derived from the maximum, flagged) |
| Paper code | CC-22 ✓, EB-182 read as EB-82 ✗ (OCR) — Vision expected to read it |
| Incorrect students created | 0 |

# Final Testing Report

Date: 6 December 2026. All tests were run on a fresh demo database against the built portal (`npm run build && npm start`).

## Automated test suites

| Suite | What it checks | Result |
|---|---|---|
| unit | name similarity, question-paper rules, totals with choices, mark limits, register reading | 7 / 7 |
| ocr | OCR providers, cache, budget, failure messages | 16 / 16 |
| scans | scanned-image covers, page labels | 12 / 12 |
| separation | answer-sheet boundaries, variable lengths | 11 / 11 |
| **simple** (new) | Process Documents → automatic → Mark all absent → Submit Batch, in one click each | 20 / 20 |
| accounts | professor and uploader creation, passwords, real login, permissions | 22 / 22 |
| e2e | full workflow: upload → verify → mask → submit → assign → evaluate → results → re-evaluation → file access | 61 / 61 |
| students | automatic student registration, no duplicates | 20 / 20 |
| single | one PDF per student | 11 / 11 |
| names | names split across lines | 6 / 6 |
| edge | wrong order, empty, duplicate and other edge cases | 22 / 22 |
| security | roles, cross-site, signed links, uploads | 60 / 60 |
| papers | question papers, instructions, OR / any-N, marks | 25 / 25 |
| gemini / gemini-paper / gemini-model | Gemini covers, papers, model switch on 404, quota and pauses (Gemini stand-in) | 16 / 21 / 27 |
| real | handwritten demo booklets with the free OCR | 10 / 10 |

Run them yourself:

```
npm run test:simple
npm run test:e2e
npm run test:accounts
```

The other suites run the same way (`npm run test:<name>`).

## Browser walkthrough (as a real uploader)

Documents: the MAT-301 handwritten set (question paper, 5 students in 22 pages, attendance sheet), using the free OCR.

1. Upload Copies: choose MAT-301 and Section A, then **Continue to upload**.
2. Three boxes: the paper is read automatically ("Questions and marks ready · 30 marks"). The answer sheets show 22 pages; the attendance sheet shows 1 page.
3. **Process Documents**. The progress showed "Reading answer sheet page 8 of 22…", "Reading the attendance sheet…" and the four stages. It finished in about 45–50 s.
4. Result: 5 answer sheets with correct page ranges and 4 students identified automatically (via the attendance sheet). Harsh Vardhan Tiwari was marked absent from the attendance sheet. 1 item needed attention.
5. Needs Attention: the name came pre-filled from the attendance sheet ("Pooja Raghuwanshi"). The roll number was typed once, then **Add**.
6. Absent / Missing: **Mark all as absent** for the 10 demo students not in the attendance sheet.
7. **Submit Batch for Evaluation**. Status: **Submitted**.

Account creation was also checked in the browser: Add faculty, the "Account created" dialog, Copy login details, and signing in with the new password (it goes to /faculty).

## Not testable here

The sandbox cannot reach Google, so real Google Vision and Gemini were not called here. They were checked on your computer (`ocr:check` ✓, `gemini:check` ✓). Real accuracy numbers need `npm run ocr:test -- --gemini <files>` on your computer (see OCR_ACCURACY_REPORT.md).

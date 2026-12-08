# Production Readiness Report

Date: 6 December 2026. The portal is ready for a **demo and pilot**. It is not yet ready for full production: the items below need to be finished first.

## Ready

- **Roles:** Super Admin, College Admin, Faculty, Uploader and Re-Evaluation Manager, each with access rules (security tests: 60 checks).
- **Accounts:** a password can be generated or set by hand. Passwords are stored encrypted (bcrypt), and a generated password must be changed at first login. A plaintext password is shown only once, at creation or reset.
- **Simple upload:** three upload boxes, then **Process Documents**, then one review screen, then **Submit Batch for Evaluation**. The detailed tools stay under "Advanced view".
- **Automatic processing:** reading, answer-sheet separation, matching, new-student creation, attendance matching (absent students filled in from the sheet), hiding names, and submission.
- **Question papers:** instructions are not treated as questions; OR / any-N choices are understood. A paper is read once per subject and reused.
- **Evaluation, results, publication, re-evaluation and exports:** covered by the end-to-end tests.
- **Cost control:**
  - Gemini reads only covers it is unsure about, and only the student-details block.
  - Pages are cached by hash.
  - A monthly OCR budget can be set, with an 80% warning.
  - Admins get alerts when the Google key or quota fails.

## Before going live (must do)

1. **Rotate every secret.** The real `.env` was pasted into chat twice. Create new values for the MongoDB password, Google Vision key, Gemini key and `FILE_URL_SECRET`. Never share `.env` again.
2. **Measure real accuracy on your own documents** with Google Vision and Gemini: `npm run ocr:test -- --gemini <files>`. The sandbox could not reach Google, so these engines were tested only on your computer.
3. **Check the AI prices** under OCR Cost against Google's current price list.
4. **Data permission.** Use real student documents with Google's services only with the university's written approval. Until then, use synthetic documents.
5. **Hosting:** HTTPS; MongoDB Atlas backups and an IP allow-list; a server that keeps the background job worker running (do not use serverless); and regular database backups.

## Known limits

- Handwritten roll numbers written in boxes are the hardest field. When OCR and Gemini cannot confirm them, the uploader confirms them. The portal never guesses a student.
- A missing answer sheet is not treated as an absence automatically. It might be a scanning problem, so the uploader confirms absentees with one click.
- The free Tesseract engine is a fallback for trying the portal only; it is much weaker on handwriting.

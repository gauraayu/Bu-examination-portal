# Barkatullah University, Bhopal — Digital Copy Evaluation Portal

A web portal for the university and its colleges to scan answer books, identify students with OCR,
hide identities before checking, allocate whole batches to examiners, evaluate on screen, publish
results and run re-evaluation.

Built with Next.js 15 (React 19, TypeScript, Tailwind), MongoDB (Prisma 6), PDF.js + @napi-rs/canvas
for page rendering and masking, and Google Cloud Vision for OCR (with a labelled simulation mode).

---

## 1. Quick start (local computer)

Requirements: **Node.js 20 or 22**, and a MongoDB database (MongoDB Atlas free tier is fine).

```bash
npm install                 # also downloads Prisma's engine and copies the PDF worker
cp .env.example .env        # then edit .env (DATABASE_URL and FILE_URL_SECRET at least)
npm run db:push             # creates collections, indexes and validators in MongoDB
npm run db:seed             # OPTIONAL: synthetic demo data (takes ~1–2 minutes)
npm run dev                 # open http://localhost:3000
```

Demo sign-ins (password `Demo@12345`, shown on the sign-in page in development):

| Role | Email |
|---|---|
| Super Admin | superadmin@bu.demo |
| College Admin | admin@bu.demo |
| Faculty | buf101@bu.demo, buf102@bu.demo, buf103@bu.demo |
| Authorized Uploader | uploader1@bu.demo, uploader2@bu.demo, uploader3@bu.demo |
| Re-Evaluation Manager | reeval@bu.demo, reeval2@bu.demo |

`npm run db:reset` **deletes everything** in the database and seeds again.

### MongoDB Atlas notes
* Use a new database name in the connection string, e.g. `…mongodb.net/bu_copy_evaluation?retryWrites=true&w=majority`.
* Atlas → Network Access must allow your server's IP address.
* If your network blocks DNS "SRV" lookups, the portal resolves `mongodb+srv://` itself. If it still
  cannot connect, use Atlas → Connect → Drivers → the older "standard connection string".

## 2. Real OCR (Google Cloud Vision)

Without credentials the portal runs in **OCR simulation mode**: it reads the PDF's own text layer
(useful only for the generated demo scans) and shows an "OCR: simulation mode" label everywhere.
Nothing is sent to Google and nothing is billed.

To switch to real OCR, no code change is needed:

1. In Google Cloud Console create (or pick) a project and enable **Cloud Vision API**; billing must be enabled.
2. Either create an **API key** (APIs & Services → Credentials → Create credentials → API key; restrict it
   to "Cloud Vision API" and to your server's IP), **or** a **service account** with the
   "Cloud Vision AI Service Agent"/"Vision AI User" role and download its JSON key.
3. Put it in `.env` on the server: `GOOGLE_VISION_API_KEY=…` **or** `GOOGLE_SERVICE_ACCOUNT_JSON='{…}'`
   **or** `GOOGLE_APPLICATION_CREDENTIALS=/path/key.json`.
4. Restart the portal (and the worker). The simulation label disappears; new uploads use
   `DOCUMENT_TEXT_DETECTION` with English and Hindi hints, bounding boxes and confidence scores.

Cost control (Super Admin → OCR Usage & Cost): monthly budget, warning threshold, maximum pages per
batch, retry limit, free-tier pages and price per 1,000 pages. Results are cached per page image and
answer sheets are never read again during evaluation. Figures there are **estimates**; the actual
charge is on your Google Cloud billing account. Other providers can be added in `src/lib/ocr/` by
implementing the `OcrProvider` interface.

## 3. How the portal works

**Roles:** Super Admin (university) → College Admin → Faculty → Authorized Uploader (works for one
faculty member); plus Re-Evaluation Manager. Every college's data is isolated.

**Upload (10 steps)** — `Upload Copies`: select exam/subject/section → upload bulk scans (one large
PDF with many students, several PDFs, TIFF/JPEG/PNG; resumable 4 MB parts, duplicate detection) →
upload the copy-number register (Excel/CSV/PDF/photo) → select or upload the question paper → OCR &
automatic separation (background job) → **Verify students** → masking → review → mark completed →
submit to admin.

*Separation*: a page starts a new answer sheet only when several cover signals agree (heading, roll /
enrolment / copy-number labels, subject…), never from a name alone. Every page belongs to exactly one
answer sheet or is flagged; nothing is discarded and the original upload is kept.

*Verification Required*: only uncertain or conflicting records are listed, each with a specific
message (e.g. "Copy Number 10925 does not match the uploaded copy number register…"), the detected and
expected values, page numbers, a first-page preview, the OCR reading and a suggested correction. Actions:
confirm, select student, correct copy number, split, merge, move/reorder pages, set pages aside,
re-upload only the affected pages, mark absent. After each correction the batch is re-checked
automatically; final submission is blocked until everything is resolved. The audit history keeps the
original OCR output, the correction, who made it and when.

*Masking*: names, roll/enrolment/copy numbers, signatures and barcodes are blacked out using OCR boxes
plus the cover template, then each page is flattened to an image-only PDF (nothing recoverable). Each
sheet gets an anonymous ID (`BU-COPY-000001`). Reviewers can adjust masked areas.

*Marking scheme*: OCR extracts questions, sub-questions, marks, sections and choices ("OR", "attempt
any N"). It must be reviewed and confirmed; an unverified scheme cannot be used. Approved papers are
reused by other batches of the same subject.

**Assignment** (College Admin → Evaluation): whole batches only — automatic shuffle with preview, or
manual. Eligible: same college, same/equivalent subject, active, available, within workload. Never the
batch owner or uploader, never a duplicate assignment, never an incomplete batch. Started evaluations are
never moved automatically.

**Evaluation**: three panels — question paper, masked answer sheet with tools (red/blue pen, tick and
cross that stay on, highlight, underline, circle, rectangle, text, comment, marks stamp, eraser,
undo/redo, zoom, rotate; mouse, touch and stylus), and question-wise marks with limits enforced in the
browser and on the server, decimal step, Not Attempted, remarks and choice groups. Ticks and crosses
never set marks. "Evaluating Copy 12 of 60", autosave and restore, Submit & Next. An annotated PDF is
generated for each submitted sheet.

**Results**: subject marks sheets and a consolidated marksheet (pending is never counted as zero);
Excel/CSV/PDF downloads; verify → publish by subject, section or whole exam with a publication record.
Faculty see their own batches' results (submitted vs published) but cannot edit marks.

**Re-evaluation**: search a student, request re-evaluation of a subject (reason, document, deadline).
Assignment excludes the original evaluator, batch owner, uploader and previous re-evaluators (checked on
the server). The re-evaluator gets a clean anonymous copy. The comparison report shows question-by-question
changes; on approval the policy (revised / higher / average) is applied, the result gets a new version and
the marksheet updates.

## 4. Commands

| Command | What it does |
|---|---|
| `npm run dev` | Development server on port 3000 |
| `npm run build` / `npm start` | Production build / server |
| `npm run worker` | Stand-alone background worker (OCR, masking, annotated PDFs) |
| `npm run db:push` | Create/update MongoDB collections, indexes and validators (safe to repeat) |
| `npm run db:seed` / `npm run db:reset` | Demo data / wipe and reseed |
| `npm run setup:admin -- --email x@y --name "Name"` | Create the first real Super Admin (no demo data) |
| `npm run test:unit` | Parsing and marking rules |
| `npm run test:e2e` | Full workflow against a running, freshly seeded server (`APP_URL`) |

## 5. Deployment (production)

1. A Linux server or VM with Node.js 22 (e.g. Ubuntu 22.04+, 4 GB RAM or more for large scans).
   Serverless hosts are not suitable: OCR and masking jobs run for minutes and need a writable disk or bucket.
2. `git clone …`, `npm ci`, create `.env` from `.env.example`:
   * `DATABASE_URL` (Atlas, with backups enabled), a long random `FILE_URL_SECRET`, `APP_URL=https://…`,
   * `SHOW_DEMO_LOGINS=false`, `RUN_JOBS_IN_APP=false`,
   * storage: a private bucket (`STORAGE_DRIVER=s3`) or a disk path outside the web root that is backed up,
   * OCR credentials (section 2).
3. `npm run db:push`, then `npm run setup:admin -- --email … --name "…"`. Do **not** run `db:seed` on real data.
4. `npm run build`, then run two processes under a supervisor (pm2/systemd):
   `npm start` (web) and `npm run worker` (jobs). Example with pm2:
   `pm2 start "npm start" --name bu-web && pm2 start "npm run worker" --name bu-worker && pm2 save`.
5. Put Nginx (or another reverse proxy) in front with HTTPS (Let's Encrypt) and
   `client_max_body_size 8m;` (uploads are sent in 4 MB parts).
6. Backups: enable Atlas continuous backup; enable versioning/retention on the storage bucket (or back up
   `STORAGE_LOCAL_DIR`). Keep `.env` secret and outside version control.

Branding: replace `public/brand/campus.jpg` with an official photograph of the university gate and,
if needed, `public/brand/bu-logo.png` with the official logo file.

## 6. Security summary

bcrypt password hashes; temporary passwords must be changed at first sign-in; HTTP-only session cookies;
rate-limited sign-in; role-based access checked on every server action and again inside each service;
college isolation; private storage served only through expiring, user-bound signed links with access
re-checked on every request; file type and content (magic-byte) validation; server-side mark validation;
document locks and transactions for assignments; locked, versioned published results; complete audit log.

## 7. Project layout

```
prisma/schema.prisma      data model (MongoDB)        prisma/seed.ts, demo-pdfs.ts   synthetic demo data
src/lib/                  db, auth, storage, pdf, ocr, cover-page analysis, question-paper parser, marking
src/services/             pipeline (OCR, separation, validation, masking), batch actions, assignment,
                          evaluation, results, re-evaluation, users and academic setup
src/server/actions.ts     every write action (role check + validation) → /api/act/[action]
src/app/                  pages per role, upload / evaluation / scheme screens, API routes
scripts/                  db setup, worker, setup:admin        tests/   unit and end-to-end tests
```

All names, students, staff and documents in the demo data are synthetic.

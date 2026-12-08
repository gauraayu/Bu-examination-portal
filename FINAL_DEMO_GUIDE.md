# Demo Guide: Barkatullah University Digital Copy Evaluation Portal

Run it on your own computer with Google Vision and Gemini keys in `.env`. Never share the `.env` file.

## Before the demo (5 minutes)

```
npm run ocr:check        all ✓  (Google Vision works)
npm run gemini:check     ✓      (Gemini works)
npm run build
npm start
```

Demo documents (synthetic): `MAT-301_Handwritten_Question_Paper.pdf`, `MAT-301_Answer_Sheets_5_Students_Bulk.pdf` and `MAT-301_Attendance_Sheet.pdf`.

## 1. Create a professor and an uploader (College Admin)

1. Sign in as the College Admin. Go to **Faculty & Students → Add faculty**.
2. Fill in name, email (login ID), department, branch, subjects, and classes and sections.
3. Choose **Generate automatically** or **Set password myself**. Show / Hide and Copy are available.
4. Press Save. The **Account created** box shows the login ID and password. **Copy login details** copies everything.
5. Sign in as that professor in another browser window to show the login works.
6. The professor goes to **Profile → Create uploader account** to create an uploader the same way.

## 2. Upload: three boxes and one button (Uploader)

1. **Upload Copies**: choose the subject and section, then **Continue to upload**.
2. **1 · Upload Question Paper**: the paper is read and shows "Questions and marks ready · 30 marks".
3. **2 · Upload Answer Sheets**: one bulk PDF. For one file per student, tick "Each file is one student's answer sheet".
4. **3 · Upload Attendance Sheet** (optional): PDF, photo, Excel or CSV.
5. Press **Process Documents**. One progress bar runs through:
   - "Reading answer sheet page 8 of 22…"
   - Identifying student copies
   - Matching student records
   - Preparing evaluation batch (names hidden)

## 3. Review (one screen)

- The summary shows registered students, answer sheets detected, students identified, new students created, students without an answer sheet, and items that need attention.
- **Detected Students**: name, roll number, copy number, pages and status. Badges show *New student* and *Found via attendance sheet*.
- **Absent / Missing**: **Mark all as absent**, mark the selected students, or mark one. Students the attendance sheet already marks absent are filled in automatically.
- **Needs Attention**: only real problems. To identify an unreadable sheet, pick the student or type a new student right there.

## 4. Submit

Press **Submit Batch for Evaluation**. It is enabled once nothing needs attention and every missing student is marked absent. Hiding names, completing and submitting happen in one go.

## 5. Rest of the flow

1. **Admin:** Evaluation → assign the batch to an evaluator.
2. **Evaluator:** marks question by question; the OR choices and best-of rules are applied.
3. **Admin:** Results → publish the results and export them.
4. **Re-Evaluation Manager:** request → second evaluation → decision.

## The old detailed screens

The **Advanced view** link (top right of a batch) opens the earlier 10-step tools. Use it to split or merge sheets, move pages, or draw masks by hand.

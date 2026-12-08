/** Gemini question-paper reading: choices, OR questions, question-wise marks, and the self-check re-read. */
import http from "http";
process.env.GEMINI_API_KEY = "gkey"; process.env.GEMINI_ENDPOINT = "http://127.0.0.1:9914"; process.env.GEMINI_RPM = "600";
let pass = 0, fail = 0;
const ok = (c: unknown, m: string) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail++; console.log(`  ✗ ${m}`); } };
const step = (s: string) => console.log(`\n▶ ${s}`);
const top = (d: { questions: { parentKey: string | null; number: string; maxMarks: number | null; choiceGroup: string | null; choiceCount: number | null }[] }) => d.questions.filter((q) => !q.parentKey).map((q) => `${q.number}=${q.maxMarks}${q.choiceGroup ? `/${q.choiceGroup}:${q.choiceCount}` : ""}`).join(" ");

async function main() {
  const { toDraft, geminiReadPaper } = await import("../src/lib/ai/gemini");
  const base = { examination: "End Semester", subject: "DBMS", subjectCode: "CSE-305", instructions: [] as string[], uncertain: [] as string[] };
  const P = (number: string, marks: number | null, parts: [string, number | null][] = [], extra = {}) => ({ number, text: `Question ${number}`, marks, parts: parts.map(([n, m]) => ({ number: n, text: `part ${n}`, marks: m })), ...extra });

  step("Attempt any TWO of three (your DBMS paper)");
  const d1 = toDraft({ ...base, maxMarks: 20, questions: [P("1", 10, [["a", 5], ["b", 5]]), P("2", 10, [["a", 5], ["b", 5]]), P("3", 10, [["a", 5], ["b", 5]])], choices: [{ questions: ["Q1", "Q2", "Q3"], attempt: 2 }] });
  ok(d1.computedTotal === 20 && !d1.warnings.length, `attainable 20 = Maximum Marks 20 (${top(d1)})`);
  ok(d1.questions.filter((q) => q.parentKey).every((q) => q.maxMarks === 5), "every part (a)/(b) = 5 marks");

  step("OR between whole questions");
  const d2 = toDraft({ ...base, maxMarks: 30, questions: [P("1", 10), P("2", 10), P("3", 10), P("4", 10)], choices: [{ questions: ["3", "Q.4"], attempt: 1 }] });
  ok(d2.computedTotal === 30 && !d2.warnings.length, `Q3 OR Q4 → only one counts: ${top(d2)} → ${d2.computedTotal}`);

  step("OR inside one question: (a) OR (b)");
  const d3 = toDraft({ ...base, maxMarks: 20, questions: [P("1", 10), P("2", 10, [["a", 10], ["b", 10]], { partsChoice: { attempt: 1 } })], choices: [] });
  ok(d3.computedTotal === 20 && !d3.warnings.length, `Q2(a) and Q2(b) are alternatives: ${top(d3)} → ${d3.computedTotal}`);

  step("Only the parts have marks (5 × 2 = 10 style)");
  const d4 = toDraft({ ...base, maxMarks: 10, questions: [P("1", null, [["i", 2], ["ii", 2], ["iii", 2], ["iv", 2], ["v", 2]])], choices: [] });
  ok(d4.questions[0].maxMarks === 10 && d4.computedTotal === 10, "question marks = sum of its parts (10)");

  step("Missing marks are flagged, never guessed");
  const d5 = toDraft({ ...base, maxMarks: 20, questions: [P("1", 10), P("2", null)], choices: [], uncertain: ["Q2 marks not printed"] });
  ok(d5.questions[1].maxMarks === null, "Q2 marks stay empty");
  ok(d5.warnings.some((w) => /Q2 was detected, but its maximum marks could not be determined/.test(w)), "message names Q2 exactly");
  ok(d5.warnings.some((w) => /Gemini was unsure: Q2/.test(w)), "Gemini's own doubt is shown");

  step("Parts that do not add up to their question");
  const d6 = toDraft({ ...base, maxMarks: 10, questions: [P("1", 10, [["a", 5], ["b", 4]])], choices: [] });
  ok(d6.warnings.some((w) => /Q1: its parts add up to 9, but the question is worth 10/.test(w)), "mismatch inside Q1 is reported");

  step("Self-check: a reading that does not add up is sent back to Gemini once");
  const bad = { ...base, maxMarks: 20, questions: [P("1", 10), P("2", 10), P("3", 10)], choices: [] };
  const good = { ...bad, choices: [{ questions: ["Q1", "Q2", "Q3"], attempt: 2 }] };
  const prompts: string[] = [];
  const srv = http.createServer((q, r) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => {
    const body = JSON.parse(b); const txt = body.contents[0].parts.filter((p: { text?: string }) => p.text).map((p: { text: string }) => p.text).join("\n"); prompts.push(txt);
    const out = prompts.length === 1 ? bad : good;
    r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100 } }));
  }); }).listen(9914);
  const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
  const sharp = (await import("sharp")).default;
  const img = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#fff" } }).png().toBuffer(); void png;
  const r = await geminiReadPaper([img], "Attempt any TWO of the three questions", {});
  ok(prompts.length === 2, `Gemini asked twice (first reading added up to 30, paper says 20)`);
  ok(/It has these problems:[\s\S]*add up to 30, but the paper says Maximum Marks 20/.test(prompts[1]), "the second request tells Gemini the exact problem");
  ok(r.computedTotal === 20 && !r.warnings.length, `corrected reading used: ${top(r)} → ${r.computedTotal}`);
  ok(/never guess|NEVER guess/i.test(prompts[0]) && /OR/.test(prompts[0]) && /5 × 2 = 10/.test(prompts[0]), "prompt covers OR, attempt-any and printed mark styles, and forbids guessing");

  step("Gemini's real answer style: null text for question headings, marks as text, numbers as numbers (seen on a real key)");
  prompts.length = 0;
  const loose = { examination: "B.Sc. Semester III", subject: "Mathematics", subjectCode: "MAT-301", maxMarks: "30",
    instructions: ["Section A is compulsory.", null, "Attempt any TWO questions from Section B."],
    questions: [
      { number: 1, text: null, marks: "(5 × 2 = 10)", section: "A", parts: [{ number: "a", text: "Define a group.", marks: 2 }, { number: "b", text: "State Rolle's theorem.", marks: "2" }, { number: "c", text: "Rank of I3.", marks: 2 }, { number: "d", text: "Order of y''+y=0.", marks: 2 }, { number: "e", text: "Define a subgroup.", marks: 2 }] },
      { number: "Q2", text: null, marks: null, section: "B", parts: [{ number: "(a)", text: "Solve dy/dx + y = x.", marks: "[6]" }, { number: "(b)", text: "Laplace transform of sin at.", marks: 4 }] },
      { number: "Q3", text: "Prove Lagrange's theorem.", marks: "10 marks", section: "B", parts: null },
      { number: "Q4", text: null, marks: 10, section: "B", parts: [{ number: "a", text: "Eigenvalues of A.", marks: 10 }, { number: "b", text: "Integral of x e^x.", marks: 10 }], partsChoice: { attempt: "1" } },
    ],
    choices: [{ questions: [2, "Q3", "Q4"], attempt: "2", rule: null }], uncertain: null };
  srv.removeAllListeners("request");
  srv.on("request", (q, res) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { prompts.push(b); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(loose) }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 2000, candidatesTokenCount: 300, thoughtsTokenCount: 50 } })); }); });
  const r3 = await geminiReadPaper([img], "", {});
  ok(r3.questions.length === 13, `accepted (no "expected string, received null"): ${r3.questions.length} rows`);
  ok(top(r3) === "Q1=10 Q2=10/C1:2 Q3=10/C1:2 Q4=10/C1:2", `questions: ${top(r3)}`);
  const q4 = r3.questions.filter((x) => x.number.startsWith("Q4("));
  ok(q4.length === 2 && q4.every((x) => x.maxMarks === 10 && x.choiceGroup && x.choiceCount === 1), "Q4 (a) OR (b): alternatives inside Q4, and Q4 stays one of the 'any TWO'");
  ok(r3.computedTotal === 30 && r3.maxMarks === 30 && !r3.warnings.length, `attainable 30 = Maximum Marks 30, nothing to review (${r3.warnings.join(" | ")})`);
  ok(/thinkingConfig/.test(prompts[0]) && /"thinkingLevel":"low"/.test(prompts[0]), "low thinking requested for Gemini 3 (faster answers)");

  step("A Gemini answer that cannot be used still counts its tokens");
  srv.removeAllListeners("request");
  srv.on("request", (q, res) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"questions": "not a list"}' }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 40 } })); }); });
  let msg = ""; try { await geminiReadPaper([img], "", {}); } catch (e) { msg = (e as Error).message; }
  const { prisma } = await import("../src/lib/db");
  const lastRow = await prisma.aiUsage.findFirst({ orderBy: { createdAt: "desc" } });
  ok(/could not be used \(questions:/.test(msg), `clear reason: "${msg.slice(0, 90)}"`);
  ok(lastRow?.failed && lastRow.inputTokens === 1500 && lastRow.outputTokens === 40, `failed call saved with its real tokens (${lastRow?.inputTokens}/${lastRow?.outputTokens}), not 0/0`);

  step("OCR fills marks Gemini could not see");
  prompts.length = 0;
  const miss = { ...base, maxMarks: 20, questions: [P("1", 10), P("2", null)], choices: [] };
  srv.removeAllListeners("request");
  srv.on("request", (q, res) => { let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => { prompts.push(b); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(miss) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 } })); }); });
  const r2 = await geminiReadPaper([img], "", {}, { questions: [{ key: "a", number: "Q2", text: "", maxMarks: 10, section: null, parentKey: null, choiceGroup: null, choiceCount: null }], warnings: [], instructions: [], computedTotal: 10 });
  ok(r2.questions[1].maxMarks === 10 && r2.computedTotal === 20 && !r2.warnings.some((w) => /Q2 was detected|Maximum Marks/.test(w)), "Q2 = 10 taken from the OCR reading, total 20");
  srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });

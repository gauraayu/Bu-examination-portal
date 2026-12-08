/**
 * A stand-in for the Gemini REST API used by the tests (port 9913, or MOCK_PORT).
 * Behaves like the real one: the key is read from x-goog-api-key (or ?key=), GET /models lists models,
 * an unknown model gives 404 NOT_FOUND, a wrong key gives 403.
 * Control: POST /set {mode, cover, models, validKey}; POST /calls returns every request seen.
 */
const http = require("http");
let cover = { isCover: true, name: null, rollNo: null, enrollmentNo: null, copyNo: null, subjectCode: null };
let mode = "ok"; let calls = [];
// like a new key in Dec 2026: Gemini 3.x only (2.5 answers 404), plus models that cannot read pages
let models = ["gemini-2.5-flash", "gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.8-flash-tts", "gemini-omni-1.1-flash", "gemini-embedding-2"];
// Listed by ListModels but refused on use — exactly what Google does for new keys (seen on a real key, Dec 2026).
let blocked = ["gemini-2.5-flash"];
let validKey = "gkey";
const err = (r, code, status, message) => { r.writeHead(code, { "content-type": "application/json" }); r.end(JSON.stringify({ error: { code, message, status } })); };
http.createServer((q, r) => {
  let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => {
    if (q.url.startsWith("/set")) { const j = JSON.parse(b || "{}"); if (j.cover) cover = { ...cover, ...j.cover }; if (j.mode) mode = j.mode; if (j.models) models = j.models; if (j.validKey) validKey = j.validKey; if (j.blocked) blocked = j.blocked; if (j.reset) calls = []; r.end("ok"); return; }
    if (q.url.startsWith("/calls")) { r.end(JSON.stringify(calls)); return; }
    const key = q.headers["x-goog-api-key"] || new URL(q.url, "http://x").searchParams.get("key");
    const path = q.url.split("?")[0];
    if (q.method === "GET" && path === "/models") {
      calls.push({ url: path, list: true, key: key === validKey });
      if (key !== validKey) return err(r, 403, "PERMISSION_DENIED", "API key not valid. Please pass a valid API key.");
      r.writeHead(200, { "content-type": "application/json" });
      r.end(JSON.stringify({ models: models.map((m) => ({ name: `models/${m}`, supportedGenerationMethods: /embedding/.test(m) ? ["embedContent"] : ["generateContent", "countTokens"] })) }));
      return;
    }
    const m = path.match(/^\/models\/([^:]+):generateContent$/);
    const body = b ? JSON.parse(b) : null;
    const prompt = body?.contents?.[0]?.parts?.[0]?.text ?? ""; const imgs = (body?.contents?.[0]?.parts ?? []).filter((p) => p.inline_data).length;
    void 0; calls.push({ url: path, model: m && decodeURIComponent(m[1]), key: key === validKey, keyInUrl: /[?&]key=/.test(q.url), kind: prompt.includes("question papers") ? "paper" : /"ok": true/.test(prompt) ? "check" : "cover", imgs, json: body?.generationConfig?.responseMimeType });
    if (key !== validKey) return err(r, 403, "PERMISSION_DENIED", "API key not valid. Please pass a valid API key.");
    if (m && blocked.includes(decodeURIComponent(m[1]))) return err(r, 404, "NOT_FOUND", `This model models/${decodeURIComponent(m[1])} is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features and improvements. We recommend you to use the Interactions API (https://aistudio.google.com/docs/get-started).`);
    if (!m || !models.includes(decodeURIComponent(m[1]))) return err(r, 404, "NOT_FOUND", `models/${m ? m[1] : "?"} is not found for API version v1beta, or is not supported for generateContent. Call ListModels to see the list of available models and their supported methods.`);
    if (mode === "fail") { r.writeHead(500); r.end("boom"); return; }
    let out;
    const allText = (body?.contents?.[0]?.parts ?? []).map((p) => p.text || "").join("\n");
    if (/7 \+ 5/.test(prompt)) out = { answer: 12 };
    else if (prompt.includes("question papers") && mode === "dbms") out = { examination: "B.Sc. Semester III Examination, November 2026", subject: "Database Management Systems", subjectCode: "CSE-305", maxMarks: 20,
      instructions: ["Attempt any TWO of the three questions.", "Figures in the right margin indicate full marks.", "Use of calculator is not allowed."],
      questions: ["1", "2", "3"].map((n, i) => ({ number: `Q${n}`, text: `Question ${n}`, marks: 10, marksPrinted: "[10 marks]", parts: [{ number: "(a)", text: ["What is a DBMS?", "Explain normalization.", "Write an SQL query using GROUP BY."][i], marks: 5 }, { number: "(b)", text: ["Explain primary and foreign keys.", "Explain ACID properties.", "What is an index?"][i], marks: 5 }] })),
      choices: [{ questions: ["Q1", "Q2", "Q3"], attempt: 2, rule: "Attempt any TWO of the three questions" }], uncertain: [] };
    else if (prompt.includes("question papers")) out = { examination: "B.Sc. Semester III", subject: "Chemistry", subjectCode: "CHE-301", maxMarks: 30, instructions: ["Answer all questions.", "Figures in brackets show marks."],
      questions: [{ number: "Q1", text: "Define molarity.", marks: 10, section: "A" }, { number: "Q2", text: "Explain SN1.", marks: 20, section: "B", parts: [{ number: "a", text: "Mechanism", marks: 12 }, { number: "b", text: "Example", marks: 8 }] }, { number: "Q3", text: "Explain SN2.", marks: 20, section: "B" }],
      choices: [{ questions: ["Q2", "Q3"], attempt: 1 }] };
    else if (/"ok": true/.test(prompt)) out = { ok: true };
    else out = cover;
    r.writeHead(200, { "content-type": "application/json" });
    r.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "```json\n" + JSON.stringify(out) + "\n```" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 1300 * Math.max(1, imgs), candidatesTokenCount: 120, thoughtsTokenCount: 30 } }));
  });
}).listen(Number(process.env.MOCK_PORT || 9913), "127.0.0.1");

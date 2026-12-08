// Copies the PDF.js worker into /public so the browser can load it from the same origin.
const fs = require("fs");
const path = require("path");
const src = path.join(__dirname, "..", "node_modules", "pdfjs-dist", "build", "pdf.worker.min.mjs");
const dst = path.join(__dirname, "..", "public", "pdf.worker.min.mjs");
if (fs.existsSync(src)) { fs.copyFileSync(src, dst); console.log("pdf.js worker copied to public/"); }

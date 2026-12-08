"use client";
export function PrintButton() {
  return <button onClick={() => window.print()} style={{ background: "#7a1f2b", color: "#fff", border: 0, borderRadius: 6, padding: "8px 16px", font: "600 14px system-ui, sans-serif", cursor: "pointer" }}>Print / Save as PDF</button>;
}

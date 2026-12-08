import type { Config } from "tailwindcss";

/**
 * Barkatullah University palette (restrained, institutional):
 *  burgundy #8B2027 primary · academic blue #174A70 · background #F7F8FA · surface #FFFFFF
 *  text #20242A / #667085 · border #E2E5E9 · success #287A57 · warning #B7791F · error #B42318
 */
export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        burgundy: { 50: "#FBF1F1", 100: "#F4DCDD", 200: "#E7B5B8", 500: "#A83A41", 600: "#8B2027", 700: "#72191F", 800: "#5C1419" },
        navy: { 50: "#EEF4F9", 100: "#D6E4EF", 200: "#AFC8DD", 500: "#2A6293", 600: "#174A70", 700: "#123B5A", 800: "#0E2F48" },
        ink: { DEFAULT: "#20242A", muted: "#667085", soft: "#98A2B3" },
        line: { DEFAULT: "#E2E5E9", strong: "#CDD2D9" },
        page: "#F7F8FA",
        ok: { DEFAULT: "#287A57", bg: "#E9F5EF" },
        warn: { DEFAULT: "#B7791F", bg: "#FDF4E3" },
        bad: { DEFAULT: "#B42318", bg: "#FDECEA" },
      },
      fontFamily: { sans: ['"Inter Variable"', "Inter", "system-ui", "Segoe UI", "Arial", "sans-serif"] },
      borderRadius: { DEFAULT: "6px" },
    },
  },
  plugins: [],
} satisfies Config;

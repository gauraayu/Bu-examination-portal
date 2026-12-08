import "@fontsource/merriweather/700.css";
import "@fontsource/merriweather/900.css";
import { FileSearch, Layers, SquarePen, BarChart3, GraduationCap } from "lucide-react";

const HIGHLIGHTS = [
  { icon: FileSearch, label: "Digital Answer Sheet Management" },
  { icon: Layers, label: "Automatic & Manual Batch Allocation" },
  { icon: SquarePen, label: "Digital Evaluation & Annotation" },
  { icon: BarChart3, label: "Automated Marks & Results" },
];
const serif = { fontFamily: '"Merriweather", Georgia, "Times New Roman", serif' };

/** Left half of the sign-in screen (university branding). */
export function BrandPanel() {
  return (
    <div className="relative flex flex-col overflow-hidden bg-gradient-to-br from-[#FBFAF6] via-[#F7F6F0] to-[#EEF4EE] lg:h-full lg:min-h-0">
      <GraduationCap aria-hidden className="pointer-events-none absolute right-8 top-40 hidden h-28 w-28 text-[#1F6B45]/15 xl:block" strokeWidth={1} />
      <div className="relative z-10 flex shrink-0 flex-col items-center px-6 pt-8 text-center sm:px-10 lg:pt-[3.5vh]">
        <div className="flex items-center gap-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/bu-logo.png" alt="Barkatullah University logo" className="h-24 w-auto sm:h-[120px] lg:h-[min(124px,14vh)]" />
          <span className="h-20 w-px bg-burgundy-600/60 sm:h-24" />
          <div className="text-left leading-[1.05]">
            <p className="text-2xl font-bold text-burgundy-700 sm:text-[30px]" style={serif}>Barkatullah</p>
            <p className="text-2xl font-bold text-burgundy-700 sm:text-[30px]" style={serif}>University</p>
            <p className="mt-0.5 text-base text-ink sm:text-lg">Bhopal</p>
          </div>
        </div>
        <div className="mt-6 flex w-full max-w-xl items-center gap-4 lg:mt-[2.2vh]">
          <span className="h-0.5 flex-1 bg-[#1F6B45]" />
          <p className="text-lg font-bold text-[#123E2A] sm:text-[22px]" style={serif}>Digital Copy Evaluation Portal</p>
          <span className="h-0.5 flex-1 bg-[#1F6B45]" />
        </div>
        <p className="mt-1.5 text-[11px] font-medium tracking-[0.28em] text-ink sm:text-xs">BARKATULLAH UNIVERSITY, BHOPAL</p>
      </div>

      <div className="relative z-10 mx-auto w-full max-w-2xl shrink-0 px-6 pt-7 sm:px-10 lg:pt-[3vh]">
        <h1 className="text-[28px] font-black leading-[1.15] text-[#123E2A] sm:text-[44px] lg:text-[min(44px,5.6vh)]" style={serif}>
          Transforming<br />Examination <span className="text-[#1F7A4C]">Evaluation.</span>
        </h1>
        <div className="mt-3 flex"><span className="h-1 w-16 bg-burgundy-600" /><span className="h-1 w-14 bg-navy-500" /></div>
        <p className="mt-4 hidden text-[15px] leading-relaxed text-ink sm:block lg:mt-[1.8vh] lg:[@media(max-height:820px)]:hidden lg:[@media(min-aspect-ratio:17/10)_and_(max-height:1000px)]:hidden lg:[@media(min-aspect-ratio:2/1)]:hidden">
          A centralized digital platform to streamline answer sheet management, faculty-wise evaluation, result processing, and ensure a transparent and efficient evaluation process.
        </p>
        <ul className="mt-6 hidden grid-cols-4 sm:grid lg:mt-[2.4vh] lg:[@media(max-height:620px)]:hidden">
          {HIGHLIGHTS.map(({ icon: Icon, label }, i) => (
            <li key={label} className={`flex flex-col items-center gap-2 px-2 text-center ${i > 0 ? "border-l border-[#CFD8CF]" : ""}`}>
              <span className="flex h-11 w-11 items-center justify-center rounded-md bg-[#E3EFE5]"><Icon className="h-6 w-6 text-[#1F6B45]" /></span>
              <span className="text-[12.5px] font-semibold leading-snug text-ink">{label}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* Gate photo: always shown whole (never cropped), clear and sharp; only the very top edge blends into the panel. */}
      <div className="relative mt-auto hidden pt-6 sm:block lg:pointer-events-none lg:absolute lg:inset-x-0 lg:bottom-0 lg:z-0 lg:pt-0">
        {/* Replace public/brand/campus.jpg with an official photograph of the university gate when available. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/campus.jpg" alt="Main gate of Barkatullah University, Bhopal" className="block h-auto w-full [mask-image:linear-gradient(to_bottom,transparent_0%,black_7%)]" />
      </div>
    </div>
  );
}

export function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen bg-[#F4F6F4] lg:h-screen lg:grid-cols-[1.35fr_1fr] lg:overflow-hidden">
      <BrandPanel />
      <div className="flex items-start justify-center px-4 py-6 sm:px-8 sm:py-10 lg:h-full lg:items-center lg:overflow-y-auto lg:py-4">
        <div className="w-full max-w-[460px]">{children}</div>
      </div>
    </div>
  );
}

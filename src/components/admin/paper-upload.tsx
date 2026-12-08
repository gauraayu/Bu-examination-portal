"use client";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { FileUpload, act } from "../client";

/** Upload a question paper for one exam subject (admin). The paper is read and checked automatically. */
export function PaperUpload({ examSubjectId, label = "Upload question paper" }: { examSubjectId: string; label?: string }) {
  const router = useRouter();
  return (
    <FileUpload
      kind="QUESTION_PAPER" accept=".pdf,.jpg,.jpeg,.png" label={label}
      onUploaded={async (f) => {
        try { await act("uploadPaper", { examSubjectId, fileId: f.id }); toast.success("Question paper uploaded. It is being read — questions and marks will fill in by themselves."); }
        catch (e) { toast.error((e as Error).message); }
      }}
      onAllDone={() => router.refresh()}
    />
  );
}

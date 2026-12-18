import { expect, test } from "bun:test";
import { academicSummary } from "../../src/components/campus/campus-academic";

test("campus preserves academic reasons, separates grade appeals and filters historical reopening decisions", () => {
  const lines = academicSummary("a", {
    units: [{ semester: 2, progression: { open: false, reasons: ["بانتظار اعتماد النتيجة"] } }],
    semesterExams: [{ title: "امتحان", semester: 2, tuitionGate: { allowed:false, message:"دفعة مستحقة" } }],
  }, [{ title:"تقييم",status:"NONE",canAppeal:true }], [
    { programId:"b", semester:9, status:"REJECTED" }, { programId:"a", semester:1, status:"PENDING" },
  ]).join(" ");
  for (const expected of ["بانتظار اعتماد النتيجة","دفعة مستحقة","يمكنك الاعتراض","قيد الدراسة"]) expect(lines).toContain(expected);
  expect(lines).not.toContain("مرفوض");
  expect(academicSummary("a").join(" ")).not.toContain("يمكنك الاعتراض");
});

INSERT INTO "User" (id,email,password,name,role,"createdAt","updatedAt")
VALUES ('rehearsal-student','rehearsal-student@example.test','not-a-login','طالب تاريخي','STUDENT',NOW(),NOW());
INSERT INTO "Program" (id,slug,"titleAr",description,category)
VALUES ('rehearsal-program','rehearsal-program','برنامج تاريخي','Synthetic migration fixture','MASTERS');
INSERT INTO "AdmissionApplication" (id,reference,"fullName",email,phone,country,education,program,"programId","userId",status)
VALUES ('rehearsal-admission','REHEARSAL-ADMISSION','طالب تاريخي','rehearsal-student@example.test','000','PS','BACHELOR','برنامج تاريخي','rehearsal-program','rehearsal-student','CERTIFIED');
INSERT INTO "Enrollment" (id,"userId","programId",status,"finalScore","certificateNo","createdAt","updatedAt")
VALUES ('rehearsal-enrollment','rehearsal-student','rehearsal-program','COMPLETED',83.75,'REHEARSAL-CERT',NOW(),NOW());
INSERT INTO "Certificate" (id,serial,"qrToken",type,"holderName",program,grade,"userId","enrollmentId","admissionId",legacy)
VALUES ('rehearsal-certificate','REHEARSAL-CERT','REHEARSAL-QR','PROGRAM_COMPLETION','طالب تاريخي','برنامج تاريخي','83.75%','rehearsal-student','rehearsal-enrollment','rehearsal-admission',true);
INSERT INTO "ThesisSubmission" (id,"userId","admissionId",title,abstract,status,"resultScore",passed,"aiScore","defenseStatus","defenseDate","defenseCompletedAt","defenseMinutes",committee,"fileStorageKey","recordingStorageKey","createdAt","updatedAt")
VALUES ('rehearsal-passed','rehearsal-student','rehearsal-admission','بحث تاريخي','ملخص محفوظ','RESULT_APPROVED',81.5,true,86.25,'COMPLETED',NOW(),NOW(),'محضر أصلي','["اسم قديم"]','thesis/rehearsal/original.pdf','defense-recordings/rehearsal/original.webm',NOW(),NOW()),
('rehearsal-unscoped','rehearsal-student',NULL,'بحث بلا تسجيل محدد','ملخص قديم','RESULT_APPROVED',45,false,NULL,'COMPLETED',NOW(),NOW(),'محضر رسوب','اسم غير موثوق',NULL,NULL,NOW(),NOW());
INSERT INTO "DefenseMessage" (id,"thesisId",role,content,score)
VALUES ('rehearsal-message','rehearsal-passed','STUDENT','رسالة محفوظة قبل الهجرة',7.5);
INSERT INTO "DefenseGuestInvite" (id,"thesisId",name,role,"tokenHash","expiresAt")
VALUES ('rehearsal-invite','rehearsal-passed','ضيف تاريخي','COMMITTEE','synthetic-hash-not-a-token',NOW()-INTERVAL '1 day');
INSERT INTO "AgentApplication" (id,"orgName","repName",email,phone,country,status)
VALUES ('rehearsal-agent','وكالة اختبار','ممثل اختبار','rehearsal-agent@example.test','000','PS','APPROVED');
INSERT INTO "RevenueShareTransaction" (id,"agentId",type,description,amount,currency,status,"paidAt")
VALUES ('rehearsal-fee-paid','rehearsal-agent','COMMITTEE_FEE','Historical paid fee',100,'USD','PAID',NOW()),
('rehearsal-fee-due','rehearsal-agent','COMMITTEE_FEE','Historical unlinked fee',100,'USD','DUE',NULL);
CREATE TABLE "_GraduationRehearsalSnapshot" (table_name text NOT NULL,row_data jsonb NOT NULL);
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['User','Program','AdmissionApplication','Enrollment','Certificate','ThesisSubmission','DefenseMessage','DefenseGuestInvite','AgentApplication','RevenueShareTransaction']
  LOOP
    EXECUTE format('INSERT INTO "_GraduationRehearsalSnapshot" SELECT %L,to_jsonb(r) FROM %I r',t,t);
  END LOOP;
END $$;
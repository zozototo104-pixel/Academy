type Booking = {
  id: string; ownerId: string; activeOwnerId: string | null;
  state: string; startsAt: Date; endsAt: Date; caseId: string;
  caseType: string; caseDecidedAt: Date;
};
type CaseVersion = {caseId: string; type: string; decidedAt: string};

export function directorReminderDraft(
  booking: Booking,
  verifiedOwner: string,
  currentCases: readonly CaseVersion[],
  at: Date,
  leadMinutes = 30,
) {
  const now = at.getTime();
  const starts = booking.startsAt.getTime();
  const ends = booking.endsAt.getTime();
  const decided = booking.caseDecidedAt.getTime();
  if (![now, starts, ends, decided].every(Number.isFinite) ||
      !Number.isInteger(leadMinutes) || leadMinutes < 1 || leadMinutes > 60 ||
      booking.state !== 'BOOKED' || !booking.id || !verifiedOwner ||
      booking.ownerId !== verifiedOwner || booking.activeOwnerId !== verifiedOwner ||
      ends <= starts || starts <= now || starts - now > leadMinutes * 60_000 ||
      !currentCases.some(c => c.caseId === booking.caseId &&
        c.type === booking.caseType && c.decidedAt === booking.caseDecidedAt.toISOString())) return null;
  return {
    deduplicationId: 'campus-director-reminder:' + booking.id,
    userId: verifiedOwner,
    title: 'تذكير بموعد مقابلة',
    body: 'عندك موعد قريب في مكتب الدكتور محمد داخل المقر.',
    link: '/campus/director',
  };
}

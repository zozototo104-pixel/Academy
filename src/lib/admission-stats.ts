import { getServiceFlow } from './service-flows'
export const isStudyAdmission = (app: { programRef?: { slug?: string | null; category?: string | null } | null }) => {
  const flow = getServiceFlow(app.programRef?.slug)
  return flow ? flow.isStudyProgram : app.programRef?.category !== 'SERVICE'
}
export const pendingAdmissionStatuses = ['PENDING', 'AWAITING_FEE', 'UNDER_REVIEW']

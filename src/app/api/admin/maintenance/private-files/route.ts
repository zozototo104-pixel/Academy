import { NextRequest } from 'next/server'
import { handlePrivateFilesMaintenancePost } from '@/lib/private-files-maintenance-handler'

export const maxDuration = 60

export async function POST(req: NextRequest) {
  return handlePrivateFilesMaintenancePost(req)
}

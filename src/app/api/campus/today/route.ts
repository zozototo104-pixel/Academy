import { NextRequest } from 'next/server'
import { campusTodayResponse } from '@/lib/campus-today-reader'

export const dynamic='force-dynamic'
export async function GET(request:NextRequest) {
  return campusTodayResponse(request)
}

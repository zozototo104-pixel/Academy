import { NextRequest } from 'next/server'
import { openAttempt, submitAttempt } from './handler'

export const runtime = 'nodejs'

// Stamp the server receipt time before any body parsing or database
// read, so deadline/grace decisions use when the request arrived.
export async function GET(req: NextRequest) {
  return openAttempt(req, Date.now())
}

export async function POST(req: NextRequest) {
  return submitAttempt(req, Date.now())
}

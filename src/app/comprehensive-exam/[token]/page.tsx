'use client'

import { useParams } from 'next/navigation'
import { ComprehensiveAttempt } from '@/components/aact/ComprehensiveAttempt'

export default function ComprehensiveExamPage() {
  const params = useParams()
  const token = String(params?.token || '')
  return <ComprehensiveAttempt key={token} token={token} />
}

import React from 'react'
import { createRoot } from 'react-dom/client'
import { AgentDocumentPreviewButton } from '@/components/aact/AgentDocumentPreviewButton'

createRoot(document.getElementById('root')!).render(
  <AgentDocumentPreviewButton url="/api/agent-docs/synthetic-doc" name="صورة تجريبية.png">
    فتح المستند التجريبي
  </AgentDocumentPreviewButton>
)

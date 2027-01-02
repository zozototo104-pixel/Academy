import { defineConfig } from '@playwright/test'
import isolation from './playwright.campus-isolation.config'

export default defineConfig({
  ...isolation,
  testMatch:'campus-dialogue-matrix.spec.ts',
  retries:0,
  workers:1,
  reporter:'list',
})

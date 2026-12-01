export const defenseModes = {
  ACADEMY: 'قاعة الأكاديمية', ZOOM: 'Zoom', MEET: 'Google Meet', EXTERNAL: 'اجتماع خارجي', ONSITE: 'مناقشة حضورية',
} as const
export type DefenseMode = keyof typeof defenseModes

export function externalDefense(mode: string) {
  return mode === 'ZOOM' || mode === 'MEET' || mode === 'EXTERNAL'
}

export function validCommitteeScore(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
}

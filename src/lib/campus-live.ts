import { directory } from '../components/campus/campus-data'
import { responsibilities } from './campus-specialties'
import {
  emailSteps,
  examSteps,
  retrySteps,
  grantSteps,
  registrationSteps,
  trackingSteps,
  paymentSteps,
} from './campus-procedures'
import { voicePermission } from './campus-access'
import { deskProfile } from './campus-hub'

export async function campusLiveDesk(id: unknown, verifiedPermission?: 'admin' | 'member') {
  const desk = directory.find((d) => d.id === id)
  if (!desk) return null
  const permission = verifiedPermission ?? await voicePermission()
  if (!permission) return null
  const profile = await deskProfile(desk.id)
  if (profile?.ai === false || (profile?.voice === false && permission !== 'admin')) return null
  const female = profile?.voiceGender ? profile.voiceGender === 'female' : desk.female
  const specialty = desk.id === 'faculty-exams' ? 'exams-appeals' : desk.id
  const task = responsibilities[specialty as keyof typeof responsibilities]
  return {
    voice: female ? 'Kore' : 'Charon',
    topic: desk.specialty,
    instruction: [
      'أنت ' +
        (female ? 'موظفة افتراضية' : 'موظف افتراضي') +
        ' في ' +
        desk.role +
        ' بالأكاديمية. تحدث بالعربية بصيغة تناسب شخصيتك. تابع الأسئلة المتتالية وتوقف عند مقاطعتك.',
      desk.specialty,
      task,
      // Private desk instructions must not become an external provider prompt.
      'التزم بالتعليمات الرسمية التالية. لا تخمّن مبالغ أو مواعيد. عند غياب بيانات الحساب اطلب استخدام خانة السؤال المكتوب في المكتب لعرض السجل والأزرار. لا تطلب أسرارًا ولا تدّع تنفيذ طلب أو دفع أو اعتماد.',
      emailSteps,
      registrationSteps,
      grantSteps,
      paymentSteps,
      examSteps,
      retrySteps,
      trackingSteps,
    ]
      .filter(Boolean)
      .join('\n'),
  }
}

/**
 * Closed, safe classes for a failed campus model call. Used for diagnostics and
 * counters only; it never changes which model the router picks and never
 * carries the question, a record value, a provider/model name or a key.
 * A single failure of one model is never a reason to stop that model: the
 * router already skips an output-quality failure for one request only.
 */
export type CampusProviderFailureClass=
  |'provider_rate_limited'|'provider_quota'|'provider_unavailable'|'provider_timeout'|'provider_error'

export function classifyCampusProviderFailure(error:unknown):CampusProviderFailureClass{
  const value=error as {code?:unknown;status?:unknown;message?:unknown}|null
  const text=[value?.code,value?.status,value?.message].filter(v=>v!==undefined&&v!==null&&v!=='').join(' ')
  const status=Number(value?.status??value?.code)
  if(/CAMPUS_DEADLINE|deadline|timed? ?out|etimedout|abort/i.test(text)||status===504||/\b504\b/.test(text))return 'provider_timeout'
  const perMinute=/per.?minute|\brpm\b|\btpm\b|requests? per|retry.?after/i.test(text)
  const quota=status===402||/insufficient[_ ]?(quota|balance|credit)|billing|payment required|exceeded your current quota|free-models-per-day|per.?day|daily|no resource package|out of credit/i.test(text)
  if(quota&&!perMinute)return 'provider_quota'
  if(status===429||/rate.?limit|too many requests|resource.?exhausted|quota/i.test(text))return 'provider_rate_limited'
  if([500,502,503].includes(status)||/\b50[023]\b|service unavailable|overloaded|econn(reset|refused)|enotfound|eai_again|fetch failed|socket hang up|network error/i.test(text))return 'provider_unavailable'
  return 'provider_error'
}

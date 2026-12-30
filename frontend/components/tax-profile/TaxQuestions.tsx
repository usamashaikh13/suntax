'use client'

import React, { useState, useEffect, useMemo } from 'react'
import {
  CheckCircle,
  Loader2,
  Sparkles,
  Save,
  Check,
  Bike,
  Car,
  Train,
  Footprints,
  Calendar,
  AlertTriangle,
  Users,
  HeartHandshake,
  ShieldCheck,
  PiggyBank,
  HeartPulse,
  ArrowRight,
  FileQuestion,
} from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useToast } from '@/components/ui/toast'
import { api } from '@/lib/api'
import { TaxProfile, TaxQuestion } from '@/types'
import { QuestionInfoTextData } from './ContextualInfoModal'
import { useTranslation } from '@/lib/i18n/LanguageContext'
import { formatApiError } from '@/lib/utils'

interface Props {
  profile: TaxProfile
  taxReturnId: string
  cantonCode?: string
  taxYear?: number
  calculation?: any
  onUpdate?: () => void
  onNavigateTab?: (tab: string) => void
  onValidationChange?: (isValid: boolean, missingHint: string) => void
}

const questionTargets: Record<string, string> = {
  q_commuting_mode: 'commute',
  q_childcare_expenses: 'childcare',
  q_pillar3a_contribution: 'pillar3a',
  q_health_insurance: 'health-insurance-input',
}

function FollowUpQuestions({ taxReturnId, isGerman }: { taxReturnId: string; isGerman: boolean }) {
  const [prompts, setPrompts] = useState<TaxQuestion[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)

  async function checkProfile() {
    setLoading(true)
    setFailed(false)
    try {
      setPrompts(await api.taxProfile.getQuestions(taxReturnId, isGerman ? 'de' : 'en'))
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }

  return (
    <section className="space-y-3 rounded-2xl border bg-white p-4" data-testid="follow-up-questions">
      <Button type="button" variant="outline" disabled={loading} onClick={checkProfile}>
        {isGerman ? 'Gespeicherte Angaben prüfen' : 'Check saved details'}
      </Button>
      <div aria-live="polite" className="text-sm text-slate-700">
        {loading && (isGerman ? 'Angaben werden geprüft …' : 'Checking details…')}
        {failed && (isGerman ? 'Bitte versuche es erneut.' : 'Please try again.')}
        {!loading && !failed && prompts && (
          prompts.length ? (
            <ul className="space-y-2">
              {prompts.map(item => (
                <li key={item.id}>
                  {item.question}{' '}
                  {questionTargets[item.id] ? (
                    <a className="text-emerald-800 underline" href={'#' + questionTargets[item.id]}>
                      {isGerman ? 'Zur Frage' : 'Go to question'}
                    </a>
                  ) : (
                    <span className="text-xs text-slate-500">
                      {isGerman ? 'Schritt 4 · Steuerprofil' : 'Step 4 · Tax profile'}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (isGerman ? 'Keine weiteren Rückfragen.' : 'No further questions.')
        )}
      </div>
    </section>
  )
}

type AddressSuggestion = { label: string; lat: number; lon: number }

async function lookupAddresses(query: string, signal: AbortSignal): Promise<AddressSuggestion[]> {
  const params = new URLSearchParams({ type: 'locations', origins: 'address', searchText: query, limit: '6' })
  const response = await fetch(`https://api3.geo.admin.ch/rest/services/ech/SearchServer?${params}`, { signal })
  if (!response.ok) throw new Error('Address lookup unavailable')
  const data = await response.json()
  const results = new Map<string, AddressSuggestion>()
  for (const { attrs } of data.results || []) {
    const label = String(attrs?.label || '').replace(/<[^>]+>/g, '').trim()
    if (label && Number.isFinite(attrs?.lat) && Number.isFinite(attrs?.lon)) {
      results.set(label, { label, lat: attrs.lat, lon: attrs.lon })
    }
  }
  return [...results.values()]
}

function SavingsBadge({ amount, isGerman }: { amount?: number | null; isGerman: boolean }) {
  if (!amount || amount <= 0) return null
  return (
    <span
      data-testid="deduction-savings-badge"
      className="text-[11px] font-bold text-[#1E7B52] bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200 whitespace-nowrap"
    >
      {isGerman ? `Spart ca. CHF ${Math.round(amount).toLocaleString('de-CH')}` : `Saves approx. CHF ${Math.round(amount).toLocaleString('de-CH')}`}
    </span>
  )
}

export function TaxQuestions({
  profile,
  taxReturnId,
  cantonCode = 'ZH',
  taxYear = 2025,
  calculation,
  onUpdate,
  onNavigateTab,
  onValidationChange,
}: Props) {
  const { toast } = useToast()
  const { isGerman } = useTranslation()
  const [saving, setSaving] = useState(false)
  const [infoTexts, setInfoTexts] = useState<Record<string, QuestionInfoTextData>>({})
  const [catalogueCards, setCatalogueCards] = useState<any[]>([])
  const [deductionRules, setDeductionRules] = useState<any>(null)

  // Form states based on profile data
  const deductions = (profile?.deductions_data || {}) as Record<string, any>
  const income = (profile?.income_data || {}) as Record<string, any>
  const personal = (profile?.personal_data || {}) as Record<string, any>

  // 1. Commute mode: pt, bike, car, foot
  const [commuteMode, setCommuteMode] = useState<string>(
    deductions.commute_mode || (deductions.commute_bike ? 'bike' : deductions.commute_car ? 'car' : 'pt')
  )
  const [carReason, setCarReason] = useState<string>(deductions.car_reason || '')
  const [commuteKm, setCommuteKm] = useState<number>(
    deductions.commute_km_one_way ??
      (deductions.commute_km_per_day ? Math.round(Number(deductions.commute_km_per_day) / 2) : 15)
  )
  const [workplaceAddress, setWorkplaceAddress] = useState<string>(deductions.workplace_address || '')
  const [searchWorkplace, setSearchWorkplace] = useState(false)
  const [workplaceSuggestions, setWorkplaceSuggestions] = useState<AddressSuggestion[]>([])
  const [workLocation, setWorkLocation] = useState<AddressSuggestion | null>(null)
  const [routeBusy, setRouteBusy] = useState(false)
  const [routeMessage, setRouteMessage] = useState('')
  const [oevCost, setOevCost] = useState<number>(deductions.oev_annual_cost || 0)

  // 2. Working days & home office
  const [homeOfficeWeekEdited, setHomeOfficeWeekEdited] = useState(false)
  const [homeOfficeDaysPerWeek, setHomeOfficeDaysPerWeek] = useState<number>(
    deductions.home_office_days_per_week ?? (deductions.home_office_days ? Math.round(deductions.home_office_days / 48) : 0)
  )
  const [workingDays, setWorkingDays] = useState<number>(deductions.working_days ?? 240)
  const [holidays, setHolidays] = useState<number>(deductions.holidays ?? 25)

  // 3. Meal
  const boxGChecked = Boolean(income.has_canteen || income.field_g_canteen || deductions.has_canteen)
  const [mealType, setMealType] = useState<string>(
    // A historic "shift" value was not a valid independent eligibility
    // reason under the Zürich flow.  Treat it as an unanswered choice so the
    // customer explicitly confirms whether they can return home for lunch.
    deductions.meal_type === 'shift' ? '' : (deductions.meal_type || (boxGChecked ? 'cheap' : ''))
  )
  const [mealShiftDays, setMealShiftDays] = useState(Number(deductions.meal_shift_days || 0))
  const [workedFullYear, setWorkedFullYear] = useState(String(personal.worked_full_year ?? ''))
  const [residentFullYear, setResidentFullYear] = useState(String(personal.zh_resident_full_year ?? ''))
  const [residenceChange, setResidenceChange] = useState(String(personal.zh_residence_change || ''))

  // 4. Unclear docs resolution
  const [hasUnsureDocs] = useState<boolean>(Boolean(deductions.has_unsure_docs))
  const [unsureDocsResolved, setUnsureDocsResolved] = useState<string>(deductions.unsure_docs_resolved || '')

  // 5 & 6. Partner 2 (if married)
  const numChildren = Number(personal.children_count || personal.number_of_children || (Array.isArray(personal.children) ? personal.children.length : 0) || 0)
  const maritalStatus = String(personal.marital_status || personal.civil_status || 'single').toLowerCase()
  const isMarried = ['married', 'registered_partnership', 'partnership', 'verheiratet', 'eingetragene partnerschaft'].includes(maritalStatus)
  const savedSpouseSalary = Number(income.employment_income_spouse ?? income.spouse_employment_income ?? income.salary_p2 ?? 0)
  const [spouseWorks, setSpouseWorks] = useState<string>(
    deductions.spouse_works || (savedSpouseSalary > 0 ? 'yes' : '')
  )
  const [spouseSalary, setSpouseSalary] = useState(savedSpouseSalary)
  const [spousePillar3a, setSpousePillar3a] = useState(Number(deductions.pillar3a_spouse || 0))
  const [spouseWork, setSpouseWork] = useState<{
    commute_mode: string; ticket_cost: number; commute_km_one_way: number; car_reason: string;
    working_days: number; holidays: number; home_office_days: number; meal_type: string;
    meal_shift_days: number; has_pillar2: boolean;
  }>({
    commute_mode: 'pt', ticket_cost: Number(deductions.commute_spouse || 0), commute_km_one_way: 0,
    car_reason: '', working_days: 240, holidays: 25, home_office_days: 0, meal_type: 'none',
    meal_shift_days: 0, has_pillar2: true, ...deductions.spouse_work,
  })
  const updateSpouseWork = (key: string, value: string | number | boolean) =>
    setSpouseWork(previous => ({ ...previous, [key]: value }))

  // 7–11. Children & Custody (ESTV KS 30) & Childcare
  const [custodyType, setCustodyType] = useState<string>(deductions.custody_type || personal.custody_type || '')
  const [alimonyReceived, setAlimonyReceived] = useState<string>(deductions.alimony_received_flag || (Number(deductions.kid_alimony_paid || 0) > 0 ? 'paid' : Number(income.child_alimony_received || 0) > 0 ? 'yes' : ''))
  const [alimonyAmount, setAlimonyAmount] = useState<number>(Number(income.child_alimony_received ?? (deductions.alimony_received_flag === 'yes' ? income.alimony_received : 0) ?? 0))
  const [alimonyPaid, setAlimonyPaid] = useState<number>(Number(deductions.kid_alimony_paid || 0))
  const [equalChildSupport, setEqualChildSupport] = useState(Boolean(deductions.equal_child_support))
  const [alimonyFrom, setAlimonyFrom] = useState<string>(String(personal.alimony_received_from || ''))
  const [childResidence, setChildResidence] = useState<string>(deductions.child_residence || personal.child_residence || '')
  const [higherEarner, setHigherEarner] = useState<string>(deductions.higher_earner || '')
  const [childcareCosts, setChildcareCosts] = useState<number>(Number(deductions.childcare_costs || 0))
  const [childcareType, setChildcareType] = useState<string>(
    deductions.childcare_type || (Number(deductions.childcare_costs || 0) > 0 ? 'external' : '')
  )

  // 12. Pillar 3a (the current customer flow intentionally excludes catch-up)
  const [p3aAsked, setP3aAsked] = useState<string>(
    deductions.pillar3a_asked || (Number(deductions.pillar3a_contributions || 0) > 0 ? 'yes' : '')
  )
  const [hasPillar2, setHasPillar2] = useState<boolean>(deductions.has_pillar2 ?? personal.has_pillar2 ?? true)
  const [p3aPaid, setP3aPaid] = useState<number>(Number(deductions.pillar3a_contributions || 0))

  // 13. Health insurance premiums
  const [healthPremiumsStr, setHealthPremiumsStr] = useState<string>(
    deductions.health_insurance_premiums !== undefined && deductions.health_insurance_premiums !== null
      ? String(deductions.health_insurance_premiums)
      : ''
  )

  // 14. Church membership (+ spouse confession when married)
  const [confession, setConfession] = useState<string>(
    personal.confession || ''
  )
  const [confessionSpouse, setConfessionSpouse] = useState<string>(String(personal.confession_spouse || ''))

  // Fetch canonical 14-card catalog & info texts
  useEffect(() => {
    api.taxEngine
      .getInfoTexts(cantonCode, taxYear)
      .then(data => setInfoTexts(data))
      .catch(() => {})
    api.rules
      .getQuestions(taxYear, cantonCode)
      .then(data => {
        if (Array.isArray(data?.cards)) setCatalogueCards(data.cards)
      })
      .catch(() => {})
    api.rules.getDeductionRules(cantonCode, taxYear).then(setDeductionRules).catch(() => {})
  }, [cantonCode, taxYear])

  useEffect(() => {
    const query = workplaceAddress.trim()
    if (!searchWorkplace || query.length < 3) {
      setWorkplaceSuggestions([])
      return
    }
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const locations = await lookupAddresses(query, controller.signal)
        if (!controller.signal.aborted) setWorkplaceSuggestions(locations)
      } catch (error: any) {
        if (error?.name !== 'AbortError') setWorkplaceSuggestions([])
      }
    }, 250)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [workplaceAddress, searchWorkplace])

  const calculateCommuteDistance = async () => {
    if (!workLocation || routeBusy) return
    const street = String(personal.address_street || personal.street || '').trim()
    const postcode = String(personal.address_zip || personal.postal_code || personal.plz || '').trim()
    if (!street || !/^\d{4}$/.test(postcode)) {
      setRouteMessage(isGerman ? 'Ergänze zuerst deine Wohnadresse im Steuerprofil oder gib die Distanz manuell ein.' : 'Add your home address to the tax profile or enter the distance manually.')
      return
    }
    setRouteBusy(true)
    setRouteMessage('')
    try {
      const locations = await lookupAddresses(`${street} ${postcode}`, AbortSignal.timeout(5000))
      const prefix = `${street} ${postcode} `.toLocaleLowerCase('de-CH')
      const home = locations.find(location => location.label.toLocaleLowerCase('de-CH').startsWith(prefix))
      if (!home) throw new Error('No matching home address')
      setCommuteKm(await api.rules.getCommuteDistance(home, workLocation))
    } catch {
      setRouteMessage(isGerman ? 'Der Arbeitsweg konnte nicht berechnet werden. Gib die einfache Distanz manuell ein.' : 'The route could not be calculated. Enter the one-way distance manually.')
    } finally {
      setRouteBusy(false)
    }
  }

  // Counterfactual savings lookup from backend calculation (Addendum 1 § 7)
  const savingsByDed = (
    calculation?.savings_analysis?.by_deduction ||
    calculation?.results?.savings_analysis?.by_deduction ||
    {}
  ) as Record<string, number>
  const ruleMax = (code: string, level: 'canton_rules' | 'federal_rules' = 'canton_rules') =>
    deductionRules?.[level]?.[code]?.max ?? deductionRules?.[level]?.[code]?.value ?? null

  const commuteRules = deductionRules?.commute
  const carRatePerKm = commuteRules ? Number(commuteRules.car_rate) : null
  const carRateLabel = carRatePerKm === null ? '' : `CHF ${carRatePerKm.toFixed(2)} / km`
  const netWorkingDays = Math.max(0, workingDays - holidays)
  const legacyHomeOfficeDays = deductions.home_office_days_per_week == null &&
    !homeOfficeWeekEdited ? Number(deductions.home_office_days || 0) : null
  const homeOfficeDaysTotal = legacyHomeOfficeDays ?? Math.round(netWorkingDays * homeOfficeDaysPerWeek / 5)
  const effectiveDays = Math.max(0, workingDays - homeOfficeDaysTotal - holidays)
  const mealDays = mealType === 'shift_meals' ? mealShiftDays : mealType === 'none' ? 0 : effectiveDays

  const getCommuteEstimate = () => {
    if (!commuteRules) return null
    if (commuteMode === 'bike') return Number(commuteRules.bike)
    if (commuteMode === 'car') {
      if (!carReason) return Math.min(oevCost, Number(commuteRules.max))
      const annual = Number(commuteRules.car_rate) * commuteKm * 2 * effectiveDays
      return Math.min(annual, Number(commuteRules.max))
    }
    // Public-transport costs are the actual annual ticket/pass cost.  Do not
    // invent a distance-based or regional-pass estimate when no receipt was entered.
    if (commuteMode === 'pt') return oevCost
    return 0
  }

  const getMealEstimate = () => {
    if (mealType === 'cheap') return Math.min(1600, 7.5 * mealDays)
    return Math.min(3200, 15 * mealDays)
  }

  const cardById = (id: string) =>
    catalogueCards.find(
      (c: any) => c.id === id || c.legacy_id === id || (Array.isArray(c.aliases) && c.aliases.includes(id))
    )
  const cardTitle = (id: string, _numPrefix: string, fallbackEn: string, fallbackDe?: string) => {
    const c = cardById(id)
    // Cards are conditional (for example partner and children cards), so a
    // static number sequence creates misleading gaps.  Use clear titles only.
    if (!isGerman) return fallbackEn
    return c?.title || fallbackDe || fallbackEn
  }
  const cardSub = (id: string, fallbackEn: string, fallbackDe?: string) => {
    const c = cardById(id)
    if (!isGerman) return fallbackEn
    if (isMarried && c?.subtitle_married) return c.subtitle_married
    return c?.subtitle || fallbackDe || fallbackEn
  }
  const cardOptLabel = (id: string, value: any, fallbackEn: string, fallbackDe?: string) => {
    if (!isGerman) return fallbackEn
    const opts = cardById(id)?.options || []
    const match = opts.find((o: any) => o.value === value)
    return match?.label || fallbackDe || fallbackEn
  }
  const cardOptNote = (id: string, value: any, fallbackEn: string, fallbackDe?: string) => {
    if (!isGerman) return fallbackEn
    const opts = cardById(id)?.options || []
    const match = opts.find((o: any) => o.value === value)
    return match?.note || fallbackDe || ''
  }
  const cardChipLabel = (id: string, value: string, fallbackEn: string, fallbackDe?: string) => {
    if (!isGerman) return fallbackEn
    const chips = cardById(id)?.chips || []
    const match = chips.find((ch: any) => ch.value === value)
    return match?.label || fallbackDe || fallbackEn
  }

  // Validate required active Step-3 questions directly against questions.json missing_hints
  const missingInfo = useMemo(() => {
    const missingHint = (id: string, fallbackDe: string, fallbackEn: string) => {
      const card = catalogueCards.find(
        (c: any) => c.id === id || c.legacy_id === id || (Array.isArray(c.aliases) && c.aliases.includes(id))
      )
      return isGerman ? (card?.missing_hint || fallbackDe) : fallbackEn
    }
    if (commuteMode === 'car' && !carReason && (!oevCost || oevCost <= 0)) {
      return missingHint(
        'q01_commute',
        'Bitte wähle bei «Auto» den Grund aus (oder gib die alternativen ÖV-Abo-Kosten ein).',
        'Please select why you need a car (or enter alternative public transit pass cost).'
      )
    }
    if (mealType === 'shift_meals' && (!Number.isInteger(mealShiftDays) || mealShiftDays < 1 || mealShiftDays > 366)) {
      return isGerman ? 'Gib die Anzahl ausgewiesener Schichttage ein (1–366).' : 'Enter the number of documented shift days (1–366).'
    }
    if (!mealType) {
      return missingHint(
        'q03_meals',
        'Bitte wähle eine Option für deine Mittagsverpflegung (Frage 3).',
        'Please select a lunch option (Question 3).'
      )
    }
    if (hasUnsureDocs && !unsureDocsResolved) {
      return missingHint(
        'q04_unsure_docs',
        'Bitte kläre die unklaren Belege mit Ja oder Nein (Frage 4).',
        'Please clarify unclear receipts with Yes or No (Question 4).'
      )
    }
    if (isMarried && !spouseWorks) {
      return missingHint(
        'q05_partner2_works',
        'Bitte gib an, ob deine Partnerin / dein Partner gearbeitet hat (Frage 5).',
        'Please state whether your partner worked (Question 5).'
      )
    }
    if (isMarried && spouseWorks === 'yes' && spouseSalary <= 0) {
      return isGerman ? 'Bitte gib den Nettolohn von Person 2 ein.' : 'Enter Partner 2’s net salary.'
    }
    if (!isMarried && numChildren > 0) {
      if (!custodyType) {
        return missingHint('q07_custody', 'Bitte wähle die Sorgerechtsregelung aus (Frage 7).', 'Please select child custody type (Question 7).')
      }
      if (!alimonyReceived) {
        return missingHint('q08_child_alimony_in', 'Bitte beantworte die Frage zu Kinderalimenten (Frage 8).', 'Please answer child alimony question (Question 8).')
      }
      if ((alimonyReceived === 'yes' && alimonyAmount <= 0) || (alimonyReceived === 'paid' && alimonyPaid <= 0)) {
        return isGerman ? 'Bitte gib die jährlichen Kinderalimente ein.' : 'Enter the annual child maintenance amount.'
      }
      if (!childResidence) {
        return missingHint('q09_child_residence', 'Bitte gib an, wo die Kinder wohnen (Frage 9).', 'Please select child residence (Question 9).')
      }
      if (custodyType === 'joint' && alimonyReceived === 'no' && ['alt', 'together'].includes(childResidence) && !higherEarner) {
        return missingHint('q10_higher_earner', 'Bitte wähle aus, wer mehr verdient (Frage 10).', 'Please select higher earner (Question 10).')
      }
    }
    if (numChildren > 0 && !childcareType) {
      return missingHint('q11_childcare', 'Bitte wähle die Kinderbetreuung aus (Frage 11).', 'Please select childcare option (Question 11).')
    }
    if (!p3aAsked) {
      return missingHint(
        'q12_pillar3a',
        'Bitte wähle bei Frage 12 (Säule 3a) «Ja» oder «Nein» aus.',
        'Please choose Yes or No for Question 12 (Pillar 3a).'
      )
    }
    if (p3aAsked === 'yes' && (!p3aPaid || p3aPaid <= 0)) {
      return missingHint(
        'q12_pillar3a',
        'Bitte gib deinen Säule-3a-Einzahlungsbetrag ein (oder wähle Nein).',
        'Please enter your Pillar 3a contribution amount (or choose No).'
      )
    }
    if (healthPremiumsStr.trim() === '') {
      return missingHint(
        'q13_health_insurance',
        'Bitte gib deine bezahlten Krankenkassen-Prämien ein (mindestens 0).',
        'Please enter your health insurance premiums paid (at least 0).'
      )
    }
    return ''
  }, [
    catalogueCards,
    commuteMode,
    carReason,
    oevCost,
    mealType,
    mealShiftDays,
    hasUnsureDocs,
    unsureDocsResolved,
    isMarried,
    spouseWorks,
    spouseSalary,
    numChildren,
    custodyType,
    alimonyReceived,
    alimonyAmount,
    alimonyPaid,
    childResidence,
    higherEarner,
    childcareType,
    p3aAsked,
    p3aPaid,
    healthPremiumsStr,
    isGerman,
  ])

  const allAnswered = missingInfo === ''

  useEffect(() => {
    onValidationChange?.(allAnswered, missingInfo)
  }, [allAnswered, missingInfo, onValidationChange])

  const buildPayload = () => {
    const parsedHealth = healthPremiumsStr.trim() === '' ? 0 : Math.max(0, Number(healthPremiumsStr) || 0)
    const updatedDeductions = {
      ...deductions,
      commute_mode: commuteMode,
      car_reason: commuteMode === 'car' ? carReason : '',
      commute_km_one_way: commuteKm,
      commute_km_per_day: commuteKm * 2,
      workplace_address: workplaceAddress,
      oev_annual_cost: oevCost,
      commute_alternative_oev: oevCost,
      has_pillar2: hasPillar2,
      home_office_days_per_week: legacyHomeOfficeDays === null ? homeOfficeDaysPerWeek : undefined,
      home_office_days: homeOfficeDaysTotal,
      working_days: workingDays,
      holidays: holidays,
      meal_type: mealType,
      meal_shift_days: mealType === 'shift_meals' ? mealShiftDays : 0,
      has_canteen: mealType === 'cheap',
      travel_expenses: commuteMode === 'pt' ? oevCost : 0,
      unsure_docs_resolved: unsureDocsResolved,
      spouse_works: spouseWorks,
      ...(isMarried && spouseWorks === 'yes' ? {
        spouse_work: spouseWork,
        commute_spouse: spouseWork.commute_mode === 'pt' ? spouseWork.ticket_cost : 0,
        pillar3a_spouse: spousePillar3a,
      } : {}),
      custody_type: custodyType,
      alimony_received_flag: alimonyReceived,
      ...(alimonyReceived ? { kid_alimony_paid: alimonyReceived === 'paid' ? alimonyPaid : 0 } : {}),
      equal_child_support: childResidence === 'alt' && equalChildSupport,
      child_residence: childResidence,
      higher_earner: higherEarner,
      childcare_costs: childcareType === 'external' ? childcareCosts : 0,
      childcare_type: childcareType || 'self',
      pillar3a_asked: p3aAsked,
      pillar3a_contributions: p3aAsked === 'yes' ? Math.max(0, p3aPaid) : 0,
      pillar3a_catchup: 0,
      health_insurance_premiums: parsedHealth,
    }

    const updatedPersonal = {
      ...personal,
      worked_full_year: workedFullYear === '' ? null : workedFullYear === 'true',
      zh_resident_full_year: residentFullYear === '' ? null : residentFullYear === 'true',
      zh_residence_change: residentFullYear === 'false' ? residenceChange : '',
      confession: confession,
      confession_spouse: isMarried ? confessionSpouse : undefined,
      is_church_member: Boolean(confession && confession !== 'none'),
      custody_type: custodyType,
      child_residence: childResidence,
      higher_earner: higherEarner,
      alimony_received_from: alimonyReceived === 'yes' ? alimonyFrom : '',
    }

    const updatedIncome = {
      ...income,
      ...(alimonyReceived ? { child_alimony_received: alimonyReceived === 'yes' ? alimonyAmount : 0 } : {}),
      ...(deductions.alimony_received_flag === 'yes' && income.child_alimony_received == null ? { alimony_received: 0 } : {}),
      ...(isMarried && spouseWorks ? { employment_income_spouse: spouseWorks === 'yes' ? spouseSalary : 0 } : {}),
    }

    return { updatedDeductions, updatedPersonal, updatedIncome }
  }

  const persistAnswers = async (navigateAfter?: boolean) => {
    setSaving(true)
    try {
      const { updatedDeductions, updatedPersonal, updatedIncome } = buildPayload()
      await api.taxProfile.update(taxReturnId, {
        deductions_data: updatedDeductions,
        personal_data: updatedPersonal,
        income_data: updatedIncome,
      } as any)

      try {
        await api.taxEngine.calculate(taxReturnId)
      } catch {}

      toast({
        title: isGerman ? 'Angaben erfolgreich gespeichert' : 'Details saved successfully',
        description: isGerman
          ? 'Deine Abzüge wurden neu berechnet und im Steuerprofil aktualisiert.'
          : 'Your deductions have been calculated and updated in your tax profile.',
      })
      await onUpdate?.()
      if (navigateAfter && allAnswered) {
        onNavigateTab?.('complete')
      }
    } catch (err: any) {
      toast({
        title: isGerman ? 'Speichern fehlgeschlagen' : 'Save failed',
        description: formatApiError(err, isGerman ? 'Bitte überprüfe deine Eingaben.' : 'Please review your inputs.'),
        variant: 'destructive',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* ── Top Header Card (Schritt 3) ── */}
      <div className="p-4 sm:p-5 rounded-2xl bg-white border border-[#ECE8DF] shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xs uppercase font-extrabold tracking-wider bg-emerald-50 text-[#1E7B52] px-2.5 py-0.5 rounded-full border border-emerald-200">
              {isGerman ? 'Schritt 3 von 6' : 'Step 3 of 6'}
            </span>
            <h2 className="text-base sm:text-lg font-bold text-slate-900">
              {isGerman ? 'Nur noch ein paar Fragen' : 'Just a few quick questions'}
            </h2>
          </div>
          <p className="text-xs text-slate-500 mt-1 max-w-xl">
            {isGerman
              ? 'Das steht in keinem Dokument – dauert etwa eine Minute. Wähle einfach die zutreffenden Optionen aus.'
              : 'Details not listed on documents – takes about one minute. Simply select your options.'}
          </p>
        </div>

        <Button
          onClick={() => persistAnswers(false)}
          disabled={saving}
          className="bg-[#1E7B52] hover:bg-[#165C3D] text-white font-bold text-xs h-9 px-4 rounded-xl shadow-xs flex items-center gap-1.5 flex-shrink-0"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          {isGerman ? 'Antworten speichern' : 'Save answers'}
        </Button>
      </div>

      {/* ── 1. Arbeitsweg ── */}
      <FollowUpQuestions key={taxReturnId + isGerman} taxReturnId={taxReturnId} isGerman={isGerman} />
      <Card id="commute" className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs overflow-hidden">
        <CardHeader className="bg-slate-50/70 border-b pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Train className="h-4 w-4 text-[#1E7B52]" />
              <span>{cardTitle('q01_commute', '1.', 'How do you commute to work?', 'Wie kommst du zur Arbeit?')}</span>
            </CardTitle>
            <div className="flex items-center gap-2">
              <SavingsBadge amount={savingsByDed.commuting} isGerman={isGerman} />
              <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
                {isGerman ? 'Abzug Arbeitsweg:' : 'Commute deduction:'} {getCommuteEstimate() === null
                  ? '…' : `« ca. CHF ${Math.round(getCommuteEstimate() ?? 0).toLocaleString('de-CH')} »`}
              </span>
            </div>
          </div>
          <CardDescription className="text-xs text-slate-500">
            {cardSub('q01_commute', 'Choose the transport mode you use on the majority of working days.', 'Wähle, was du meistens nutzt.')}
            {commuteMode === 'car' && (
              <span className="mt-1 block">
                {isGerman
                  ? `${effectiveDays} Pendeltage: ${workingDays} Ausgangstage abzüglich ${holidays} Ferientage und ${homeOfficeDaysTotal} Homeoffice-Tage.`
                  : `${effectiveDays} commuting days: ${workingDays} starting days less ${holidays} vacation days and ${homeOfficeDaysTotal} remote-work days.`}
              </span>
            )}
          </CardDescription>
        </CardHeader>

        <CardContent className="pt-4 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { id: 'pt', labelDe: 'ÖV', labelEn: 'Public Transit', subDe: 'Zug, Bus, Tram', subEn: 'Train, Bus, Tram', icon: Train },
              { id: 'bike', labelDe: 'Velo / E-Bike', labelEn: 'Bicycle / E-Bike', subDe: 'CHF 700 Pauschale', subEn: 'CHF 700 flat fee', icon: Bike },
              { id: 'car', labelDe: 'Auto', labelEn: 'Car', subDe: carRateLabel, subEn: carRateLabel, icon: Car },
              { id: 'foot', labelDe: 'Zu Fuss', labelEn: 'On Foot', subDe: 'Kein Abzug', subEn: 'No deduction', icon: Footprints },
            ].map(item => {
              const Icon = item.icon
              const isSelected = commuteMode === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setCommuteMode(item.id)}
                  className={`p-3.5 rounded-xl border text-center transition-all flex flex-col items-center justify-center gap-1.5 cursor-pointer ${
                    isSelected
                      ? 'border-[#1E7B52] bg-emerald-50 text-[#1E7B52] font-bold shadow-xs'
                      : 'border-slate-200 bg-white hover:border-slate-300 text-slate-700'
                  }`}
                >
                  <Icon className={`h-5 w-5 ${isSelected ? 'text-[#1E7B52]' : 'text-slate-400'}`} />
                  <span className="text-xs font-bold">{cardOptLabel('q01_commute', item.id, item.labelEn, item.labelDe)}</span>
                  <span className="text-[11px] text-slate-400">{isGerman ? item.subDe : item.subEn}</span>
                </button>
              )
            })}
          </div>

          <div className="relative max-w-xl">
            <label className="font-bold text-slate-800 block mb-1 text-xs">
              {isGerman ? 'Arbeitsort (Adresse)' : 'Workplace address'}
            </label>
            <Input
              value={workplaceAddress}
              disabled={routeBusy}
              onChange={e => {
                setWorkplaceAddress(e.target.value)
                setSearchWorkplace(true)
                setWorkLocation(null)
                setRouteMessage('')
              }}
              placeholder={isGerman ? 'Strasse, PLZ Ort' : 'Street, postal code, city'}
              autoComplete="off"
              className="h-9 text-xs bg-white rounded-lg"
            />
            {workplaceSuggestions.length > 0 && (
              <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
                {workplaceSuggestions.map(address => (
                  <button
                    type="button"
                    key={address.label}
                    onClick={() => {
                      setWorkplaceAddress(address.label)
                      setWorkLocation(address)
                      setRouteMessage('')
                      setSearchWorkplace(false)
                      setWorkplaceSuggestions([])
                    }}
                    className="block w-full px-3 py-2 text-left text-xs text-slate-700 hover:bg-emerald-50"
                  >
                    {address.label}
                  </button>
                ))}
              </div>
            )}
            <p className="mt-1 text-[11px] text-slate-500">
              {isGerman ? 'Adresse auswählen und die tatsächliche einfache Wegstrecke bestätigen.' : 'Select an address, then confirm the actual one-way route distance.'}
            </p>
          </div>

          {commuteMode === 'car' && (
            <div className="p-4 rounded-xl bg-amber-50/70 border border-amber-200 space-y-3 text-xs">
              <div className="flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 text-amber-600 flex-shrink-0 mt-0.5" />
                <div className="text-amber-950 font-medium">
                  <strong>{isGerman ? (cardById('q01_commute')?.chip_title || 'Warum brauchst du das Auto? (Pflicht für den Abzug):') : 'Why do you need the car? (Required for deduction):'}</strong>{' '}
                  {isGerman ? 'Ohne anerkannte Begründung anerkennt das Steueramt grundsätzlich nur die Kosten des öffentlichen Verkehrs.' : 'Without recognized reason, tax authorities only grant public transit costs.'}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                {[
                  { id: 'noov', labelDe: 'Kein ÖV vorhanden', labelEn: 'No public transit' },
                  { id: 'time', labelDe: 'Über 1 Std. Zeitersparnis', labelEn: 'Over 1 hr time saving' },
                  { id: 'employer', labelDe: 'Vom Arbeitgeber verlangt', labelEn: 'Required by employer' },
                  { id: 'health', labelDe: 'Gesundheit (Arztzeugnis)', labelEn: 'Medical certificate' },
                ].map(r => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setCarReason(carReason === r.id || carReason === r.labelDe ? '' : r.id)}
                    className={`p-2.5 rounded-xl border text-left font-medium transition-all cursor-pointer ${
                      carReason === r.id || carReason === r.labelDe
                        ? 'border-[#1E7B52] bg-emerald-50 text-[#1E7B52] font-bold shadow-xs'
                        : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                    }`}
                  >
                    {cardChipLabel('q01_commute', r.id, r.labelEn, r.labelDe)}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-amber-200">
                <div>
                  <label htmlFor="commute-distance" className="font-bold text-slate-800 block mb-1">
                    {isGerman ? 'Arbeitsweg einfach in km:' : 'One-way commute (km):'}
                  </label>
                  <Input
                    id="commute-distance"
                    type="number"
                    min={0}
                    step={0.1}
                    disabled={routeBusy}
                    value={commuteKm}
                    onChange={e => setCommuteKm(Number(e.target.value))}
                    className="h-8 text-xs bg-white font-mono rounded-lg"
                  />
                  <Button type="button" size="sm" variant="outline" className="mt-2"
                    disabled={!workLocation || routeBusy} onClick={calculateCommuteDistance}>
                    {isGerman ? 'Arbeitsweg berechnen' : 'Calculate commute distance'}
                  </Button>
                  <a className="mt-1 block text-[11px] text-slate-600 underline"
                    href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
                    {isGerman ? '© OpenStreetMap-Mitwirkende' : '© OpenStreetMap contributors'}
                  </a>
                  {routeMessage && <p role="status" className="mt-1 text-amber-900">{routeMessage}</p>}
                </div>
              </div>
              {!carReason && (
                <div className="pt-2 border-t border-amber-200">
                  <label className="font-bold text-slate-800 block mb-1">
                    {isGerman ? 'Was würde ein ÖV-Abo kosten? (falls kein Ausnahmegrund)' : 'Alternative ÖV pass annual cost'}
                  </label>
                  <Input
                    type="number"
                    value={oevCost || ''}
                    onChange={e => setOevCost(Number(e.target.value))}
                    placeholder="z. B. 2100"
                    className="h-8 text-xs bg-white font-mono rounded-lg max-w-xs"
                  />
                </div>
              )}
            </div>
          )}

          {commuteMode === 'pt' && (
            <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div>
                <span className="font-bold text-slate-800">
                  {isGerman ? 'Kosten deines ÖV-Abos pro Jahr (CHF):' : 'Annual public transit pass costs (CHF):'}
                </span>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {isGerman ? 'Gib die tatsächlich bezahlten Jahreskosten für dein ÖV-Abonnement ein (GA, Halbtax, Z-Pass).' : 'Enter the actual annual amount paid for your public-transport pass (GA, Half Fare, Z-Pass).'}
                </p>
              </div>
              <div className="w-36">
                <Input
                  type="number"
                  value={oevCost || ''}
                  onChange={e => setOevCost(Number(e.target.value))}
                  placeholder="z. B. 2100"
                  className="h-8 text-xs bg-white font-mono rounded-lg"
                />
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── 2. Homeoffice & Arbeitstage ── */}
      <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs overflow-hidden">
        <CardHeader className="bg-slate-50/70 border-b pb-3">
          <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Calendar className="h-4 w-4 text-[#1E7B52]" />
            <span>{cardTitle('q02_homeoffice', '2.', 'How often do you work from home?', 'Wie viele Tage pro Woche arbeitest du im Homeoffice?')}</span>
          </CardTitle>
          <CardDescription className="text-xs text-slate-500">
            {cardSub('q02_homeoffice', 'Home office days adjust commute and meal deductions proportionally.', 'An diesen Tagen fallen Arbeitsweg und Mittagessen weg.')}
          </CardDescription>
        </CardHeader>

        <CardContent className="pt-4 space-y-4">
          <div className="grid grid-cols-6 gap-2">
            {[0, 1, 2, 3, 4, 5].map(d => (
              <button
                key={d}
                type="button"
                onClick={() => { setHomeOfficeDaysPerWeek(d); setHomeOfficeWeekEdited(true) }}
                className={`py-2.5 rounded-xl border text-center font-bold text-xs transition-all cursor-pointer ${
                  homeOfficeDaysPerWeek === d
                    ? 'border-[#1E7B52] bg-emerald-50 text-[#1E7B52] shadow-xs'
                    : 'border-slate-200 bg-white hover:border-slate-300 text-slate-700'
                }`}
              >
                {cardOptLabel('q02_homeoffice', d, d === 0 ? 'Never' : `${d} day${d > 1 ? 's' : ''}`, d === 0 ? 'Keinen' : `${d}`)}
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* ── 3. Mittagessen & Verpflegung ── */}
      {cantonCode === 'ZH' && (
        <Card className="border-[#ECE8DF] bg-white rounded-2xl">
          <CardContent className="grid gap-3 pt-4 text-xs sm:grid-cols-2">
            {([
              [isGerman ? 'Hast du das ganze Jahr gearbeitet?' : 'Did you work the whole year?', workedFullYear, setWorkedFullYear],
              [isGerman ? 'Hast du das ganze Jahr im Kanton Zürich gewohnt?' : 'Did you live in Canton Zürich the whole year?', residentFullYear, setResidentFullYear],
            ] as const).map(([label, value, setValue]) => (
              <label key={label} className="grid gap-1">
                {label}
                <select className="rounded-lg border p-2" value={value} onChange={e => setValue(e.target.value)}>
                  <option value="">{isGerman ? 'Bitte auswählen' : 'Please select'}</option>
                  <option value="true">{isGerman ? 'Ja' : 'Yes'}</option>
                  <option value="false">{isGerman ? 'Nein' : 'No'}</option>
                </select>
              </label>
            ))}
            {workedFullYear === 'false' && (
              <label className="grid gap-1">
                {isGerman ? 'Arbeitstage im Steuerjahr vor Abzug von Ferien und Homeoffice' : 'Workdays in the tax year before vacation and remote work'}
                <Input type="number" min={0} max={240} step={1} value={workingDays} onChange={e => setWorkingDays(Math.max(0, Math.min(240, Math.floor(Number(e.target.value)))))} />
              </label>
            )}
            {workedFullYear === 'false' && (
              <label className="grid gap-1">
                {isGerman ? 'Ferientage im Beschäftigungszeitraum' : 'Vacation days during employment'}
                <Input type="number" min={0} max={workingDays} step={1} value={holidays} onChange={e => setHolidays(Math.max(0, Math.min(workingDays, Math.floor(Number(e.target.value)))))} />
              </label>
            )}
            {residentFullYear === 'false' && (
              <label className="grid gap-1 sm:col-span-2">
                {isGerman ? 'Wo hast du vor dem Zuzug nach Zürich gewohnt?' : 'Where did you live before moving to Zürich?'}
                <select className="rounded-lg border p-2" value={residenceChange} onChange={e => setResidenceChange(e.target.value)}>
                  <option value="">{isGerman ? 'Bitte auswählen' : 'Please select'}</option>
                  <option value="swiss_canton">{isGerman ? 'In einem anderen Schweizer Kanton' : 'In another Swiss canton'}</option>
                  <option value="international">{isGerman ? 'Im Ausland oder andere Situation' : 'Abroad or another situation'}</option>
                </select>
                {residenceChange !== 'swiss_canton' && (
                  <span className="text-amber-800">{isGerman ? 'Der Fall muss vor der Zahlung und dem Export geprüft werden.' : 'This case requires review before payment and export.'}</span>
                )}
              </label>
            )}
          </CardContent>
        </Card>
      )}
      <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs overflow-hidden">
        <CardHeader className="bg-slate-50/70 border-b pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#1E7B52]" />
              <span>{isGerman ? 'Kannst du über Mittag nach Hause?' : 'Can you go home for lunch?'}</span>
            </CardTitle>
            <div className="flex items-center gap-2">
              <SavingsBadge amount={savingsByDed.meals} isGerman={isGerman} />
              <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
                {isGerman ? 'Verpflegungsabzug:' : 'Meal deduction:'} « ca. CHF {getMealEstimate().toLocaleString('de-CH')} »
              </span>
            </div>
          </div>
          <CardDescription className="text-xs text-slate-500">
            {boxGChecked
              ? (isGerman
                ? 'Auf deinem Lohnausweis wurde Feld G (Kantine / Lunch-Checks) erkannt. Bitte bestätige die passende Option.'
                : 'Box G (canteen / lunch checks) was detected on your salary certificate. Please confirm the applicable option.')
              : cardSub('q03_meals', 'A meal deduction only applies when you cannot reasonably go home for lunch.', 'Ein Verpflegungsabzug ist nur möglich, wenn du über Mittag nicht zumutbar nach Hause gehen kannst.')}
          </CardDescription>
          {mealType !== 'none' && (
            <p className="text-xs text-slate-600">
              {mealType === 'shift_meals'
                ? (isGerman ? `${mealDays} ausgewiesene Schichttage` : `${mealDays} documented shift days`)
                : (isGerman
                  ? `${mealDays} Verpflegungstage = ${workingDays} Arbeitstage − ${holidays} Ferientage − ${homeOfficeDaysTotal} Homeoffice-Tage (mindestens 0).`
                  : `${mealDays} meal days = ${workingDays} workdays − ${holidays} vacation days − ${homeOfficeDaysTotal} remote-work days (minimum 0).`)}
            </p>
          )}
        </CardHeader>

        <CardContent className="pt-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { id: 'none', labelDe: 'Ja, ich kann nach Hause', labelEn: 'Yes, I can go home', noteDe: 'kein Verpflegungsabzug', noteEn: 'no meal deduction' },
              { id: 'out', labelDe: 'Nein, ich kann nicht nach Hause', labelEn: 'No, I cannot go home', noteDe: 'selbst bezahlt · max. CHF 3’200', noteEn: 'self-funded · max. CHF 3’200' },
              { id: 'cheap', labelDe: 'Nein – Kantine / Lunch-Checks (Feld G)', labelEn: 'No – canteen / lunch checks (Box G)', noteDe: 'vom Arbeitgeber verbilligt · max. CHF 1’600', noteEn: 'subsidised by employer · max. CHF 1’600' },
              ...(cantonCode === 'ZH' ? [{ id: 'shift_meals', labelDe: 'Schicht- oder Nachtarbeit', labelEn: 'Shift or night work', noteDe: 'CHF 15 pro ausgewiesenem Schichttag · max. CHF 3’200', noteEn: 'CHF 15 per documented shift day · max. CHF 3’200' }] : []),
            ].map(m => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMealType(m.id)}
                className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                  mealType === m.id
                    ? 'border-[#1E7B52] bg-emerald-50 text-[#1E7B52] font-bold shadow-xs'
                    : 'border-slate-200 bg-white hover:border-slate-300 text-slate-700'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold">{cardOptLabel('q03_meals', m.id, m.labelEn, m.labelDe)}</span>
                  {mealType === m.id && <Check className="h-4 w-4 text-[#1E7B52]" />}
                </div>
                <p className="text-[11px] text-slate-500 mt-0.5">{cardOptNote('q03_meals', m.id, m.noteEn, m.noteDe)}</p>
              </button>
            ))}
          </div>
          {mealType === 'shift_meals' && (
            <label className="mt-3 block text-xs">
              {isGerman ? 'Ausgewiesene Schichttage (durchgehend mindestens acht Stunden)' : 'Documented shift days (at least eight continuous hours)'}
              <Input type="number" min={1} max={366} step={1} value={mealShiftDays || ''} onChange={e => setMealShiftDays(Number(e.target.value))} />
            </label>
          )}
        </CardContent>
      </Card>

      {/* ── 4. Unklare Belege (conditional when detected) ── */}
      {hasUnsureDocs && (
        <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs overflow-hidden">
          <CardHeader className="bg-slate-50/70 border-b pb-3">
            <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <FileQuestion className="h-4 w-4 text-[#1E7B52]" />
              <span>{cardTitle('q04_unsure_docs', '4.', 'Review unclear receipts (e.g. training)', 'Unklare Belege prüfen (z. B. Weiterbildung)')}</span>
            </CardTitle>
            <CardDescription className="text-xs text-slate-500">
              {cardSub('q04_unsure_docs', 'Indicate whether this expense is job-related.', 'Gib kurz an, ob dieser Beleg beruflich veranlasst ist.')}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 grid grid-cols-2 gap-3 text-xs">
            {[
              { id: 'yes', labelDe: 'Ja', labelEn: 'Yes (job-related)' },
              { id: 'no', labelDe: 'Nein', labelEn: 'No (private)' },
            ].map(o => (
              <button
                key={o.id}
                type="button"
                onClick={() => setUnsureDocsResolved(o.id)}
                className={`p-3 rounded-xl border font-semibold cursor-pointer ${
                  unsureDocsResolved === o.id ? 'border-[#1E7B52] bg-emerald-50 text-[#1E7B52]' : 'border-slate-200 bg-white'
                }`}
              >
                {cardOptLabel('q04_unsure_docs', o.id, o.labelEn, o.labelDe)}
              </button>
            ))}
          </CardContent>
        </Card>
      )}

      {/* ── 5 & 6. Person 2 (Verheiratete) ── */}
      {isMarried && (
        <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs overflow-hidden">
          <CardHeader className="bg-slate-50/70 border-b pb-3">
            <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Users className="h-4 w-4 text-[#1E7B52]" />
              <span>{cardTitle('q05_partner2_works', '5.', 'Did your spouse / partner work?', 'Hat deine Partnerin oder dein Partner gearbeitet?')}</span>
            </CardTitle>
            <CardDescription className="text-xs text-slate-500">
              {cardSub('q05_partner2_works', 'Indicate whether partner 2 earned employment income.', 'Wir haben keinen zweiten Lohnausweis gefunden.')}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3">
              {[
                { id: 'yes', labelDe: 'Ja', labelEn: 'Yes' },
                { id: 'no', labelDe: 'Nein', labelEn: 'No' },
              ].map(o => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => setSpouseWorks(o.id)}
                  className={`p-3 rounded-xl border font-semibold cursor-pointer ${
                    spouseWorks === o.id ? 'border-[#1E7B52] bg-emerald-50 text-[#1E7B52]' : 'border-slate-200 bg-white'
                  }`}
                >
                  {cardOptLabel('q05_partner2_works', o.id, o.labelEn, o.labelDe)}
                </button>
              ))}
            </div>

            {spouseWorks === 'yes' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-slate-50 rounded-xl border border-slate-200">
                <div>
                  <label className="font-bold text-slate-800 block mb-1">
                    {isGerman ? (cardById('q05_partner2_works')?.followup_fields?.[0]?.label || 'Nettolohn Person 2 (Lohnausweis Ziffer 11)') : 'Partner 2 net salary (CHF)'}
                  </label>
                  <Input
                    type="number" min={0}
                    aria-label={isGerman ? 'Nettolohn Person 2' : 'Partner 2 net salary'}
                    value={spouseSalary || ''}
                    onChange={e => setSpouseSalary(Math.max(0, Number(e.target.value)))}
                    placeholder="CHF"
                    className="h-8 text-xs bg-white font-mono rounded-lg"
                  />
                </div>
                <label className="grid gap-1">{isGerman ? 'Säule 3a Person 2 (CHF)' : 'Partner 2 pillar 3a (CHF)'}
                  <Input type="number" min={0} value={spousePillar3a || ''}
                    onChange={e => setSpousePillar3a(Math.max(0, Number(e.target.value)))} />
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={spouseWork.has_pillar2} onChange={e => updateSpouseWork('has_pillar2', e.target.checked)} />
                  {isGerman ? 'Person 2 hat eine Pensionskasse' : 'Partner 2 has a pension fund'}
                </label>
                <label className="grid gap-1">{isGerman ? 'Arbeitsweg Person 2' : 'Partner 2 commute'}
                  <select className="rounded-lg border bg-white p-2" value={spouseWork.commute_mode}
                    onChange={e => updateSpouseWork('commute_mode', e.target.value)}>
                    <option value="pt">{isGerman ? 'Öffentlicher Verkehr' : 'Public transport'}</option>
                    <option value="bike">{isGerman ? 'Velo' : 'Bicycle'}</option>
                    <option value="car">{isGerman ? 'Auto' : 'Car'}</option>
                    <option value="foot">{isGerman ? 'Zu Fuss' : 'On foot'}</option>
                  </select>
                </label>
                {['pt', 'car'].includes(spouseWork.commute_mode) && (
                  <label className="grid gap-1">{isGerman ? 'ÖV-Kosten Person 2 pro Jahr (CHF)' : 'Partner 2 annual public transport cost (CHF)'}
                    <Input type="number" min={0} value={spouseWork.ticket_cost || ''}
                      onChange={e => updateSpouseWork('ticket_cost', Math.max(0, Number(e.target.value)))} />
                  </label>
                )}
                {spouseWork.commute_mode === 'car' && (
                  <>
                    <label className="grid gap-1">{isGerman ? 'Arbeitsweg Person 2 einfach (km)' : 'Partner 2 one-way commute (km)'}
                      <Input type="number" min={0} step="any" value={spouseWork.commute_km_one_way || ''}
                        onChange={e => updateSpouseWork('commute_km_one_way', Math.max(0, Number(e.target.value)))} />
                    </label>
                    <label className="grid gap-1">{isGerman ? 'Grund für das Auto (Person 2)' : 'Partner 2 reason for driving'}
                      <select className="rounded-lg border bg-white p-2" value={spouseWork.car_reason} onChange={e => updateSpouseWork('car_reason', e.target.value)}>
                        <option value="">{isGerman ? 'Kein Ausnahmegrund (ÖV-Kosten)' : 'No exception (public transport cost)'}</option>
                        <option value="noov">{isGerman ? 'Kein ÖV vorhanden' : 'No public transport'}</option>
                        <option value="time">{isGerman ? 'Über 1 Std. Zeitersparnis' : 'More than 1 hour saved'}</option>
                        <option value="employer">{isGerman ? 'Vom Arbeitgeber verlangt' : 'Required by employer'}</option>
                        <option value="health">{isGerman ? 'Gesundheit (Arztzeugnis)' : 'Medical reason (certificate)'}</option>
                      </select>
                    </label>
                  </>
                )}
                <label className="grid gap-1">{isGerman ? 'Mittagsverpflegung Person 2' : 'Partner 2 lunch'}
                  <select className="rounded-lg border bg-white p-2" value={spouseWork.meal_type} onChange={e => updateSpouseWork('meal_type', e.target.value)}>
                    <option value="none">{isGerman ? 'Zu Hause / kein Abzug' : 'At home / no deduction'}</option>
                    <option value="out">{isGerman ? 'Auswärts, selbst bezahlt' : 'Away from home, self-funded'}</option>
                    <option value="cheap">{isGerman ? 'Kantine / Lunch-Checks' : 'Canteen / lunch vouchers'}</option>
                    {cantonCode === 'ZH' && <option value="shift_meals">{isGerman ? 'Schicht- oder Nachtarbeit' : 'Shift or night work'}</option>}
                  </select>
                </label>
                {([
                  ['working_days', 'Arbeitstage Person 2', 'Partner 2 workdays', 240],
                  ['holidays', 'Ferientage Person 2', 'Partner 2 vacation days', 240],
                  ['home_office_days', 'Homeoffice-Tage Person 2', 'Partner 2 remote-work days', 240],
                  ...(spouseWork.meal_type === 'shift_meals'
                    ? [['meal_shift_days', 'Schichttage Person 2', 'Partner 2 documented shift days', 366] as const]
                    : []),
                ] as const).map(([key, de, en, max]) => (
                  <label className="grid gap-1" key={key}>{isGerman ? de : en}
                    <Input type="number" min={0} max={max} step={1} value={spouseWork[key]}
                      onChange={e => updateSpouseWork(key, Math.min(max, Math.max(0, Math.trunc(Number(e.target.value)))))} />
                  </label>
                ))}
                <p className="sm:col-span-2 text-slate-600">{isGerman ? 'Die übrigen Berufskosten für Person 2 werden aus dem Nettolohn berechnet.' : 'Other work expenses for Partner 2 are calculated from their net salary.'}</p>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* ── 7–10. Sorgerecht & Kinder (Ledige/Geschiedene mit Kindern) ── */}
      {!isMarried && numChildren > 0 && (
        <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs overflow-hidden">
          <CardHeader className="bg-slate-50/70 border-b pb-3">
            <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Users className="h-4 w-4 text-[#1E7B52]" />
              <span>{isGerman ? '7.–10. Kinder, Sorgerecht & Alimente (ESTV KS 30)' : '7–10. Children, Custody & Alimony'}</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4 space-y-4 text-xs">
            <div>
              <p className="font-bold text-slate-800 mb-2">{isGerman ? (cardById('q07_custody')?.title || 'Wer hat das Sorgerecht für deine Kinder?') : 'Who holds child custody?'}</p>
              <div className="grid grid-cols-2 gap-3">
                {[
                  { id: 'sole', labelDe: 'Ich allein', labelEn: 'Sole custody' },
                  { id: 'joint', labelDe: 'Gemeinsam mit anderem Elternteil', labelEn: 'Joint custody' },
                  { id: 'other', labelDe: 'Anderer Elternteil allein', labelEn: 'Other parent only' },
                ].map(o => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => setCustodyType(o.id)}
                    className={`p-3 rounded-xl border font-semibold cursor-pointer ${
                      custodyType === o.id ? 'border-[#1E7B52] bg-emerald-50 text-[#1E7B52]' : 'border-slate-200 bg-white'
                    }`}
                  >
                    {cardOptLabel('q07_custody', o.id, o.labelEn, o.labelDe)}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="font-bold text-slate-800 mb-2">{isGerman ? (cardById('q08_child_alimony_in')?.title || 'Bekommst du Unterhalt (Alimente) für die Kinder?') : 'Child maintenance for minor children?'}</p>
              <div className="grid grid-cols-2 gap-3">
                {[
                  { id: 'yes', labelDe: 'Ja', labelEn: 'Yes' },
                  { id: 'no', labelDe: 'Nein', labelEn: 'No' },
                  { id: 'paid', labelDe: 'Ich zahle Unterhalt', labelEn: 'I pay maintenance' },
                ].map(o => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => setAlimonyReceived(o.id)}
                    className={`p-3 rounded-xl border font-semibold cursor-pointer ${
                      alimonyReceived === o.id ? 'border-[#1E7B52] bg-emerald-50 text-[#1E7B52]' : 'border-slate-200 bg-white'
                    }`}
                  >
                    {cardOptLabel('q08_child_alimony_in', o.id, o.labelEn, o.labelDe)}
                  </button>
                ))}
              </div>
              {alimonyReceived === 'yes' && (
                <div className="grid grid-cols-2 gap-3 mt-3">
                  <Input
                    type="number"
                    value={alimonyAmount || ''}
                    onChange={e => setAlimonyAmount(Number(e.target.value))}
                    placeholder={isGerman ? (cardById('q08_child_alimony_in')?.followup_fields?.[0]?.label || 'Erhalten im Jahr (CHF)') : 'Annual amount (CHF)'}
                    className="h-8 text-xs font-mono"
                  />
                  <Input
                    value={alimonyFrom}
                    onChange={e => setAlimonyFrom(e.target.value)}
                    placeholder={isGerman ? (cardById('q08_child_alimony_in')?.followup_fields?.[1]?.label || 'Von wem (Name, Adresse)') : 'From whom (Name, Address)'}
                    className="h-8 text-xs"
                  />
                </div>
              )}
              {alimonyReceived === 'paid' && (
                <label className="grid gap-1 mt-3">{isGerman ? 'Bezahlter Unterhalt bis einschliesslich Monat der Volljährigkeit (CHF)' : 'Maintenance paid through the month the child turns 18 (CHF)'}
                  <Input type="number" min={0} step={1} value={alimonyPaid || ''} onChange={e => setAlimonyPaid(Number(e.target.value))} />
                </label>
              )}
            </div>

            {Boolean(custodyType) && (
              <div>
                <p className="font-bold text-slate-800 mb-2">{isGerman ? (cardById('q09_child_residence')?.title || 'Wo wohnen die Kinder?') : 'Where do the children live?'}</p>
                <div className="grid grid-cols-2 gap-3">
                  {[
                    { id: 'me', labelDe: 'Hauptsächlich bei mir', labelEn: 'Mainly with me' },
                    { id: 'alt', labelDe: 'Abwechselnd (ca. gleich viel)', labelEn: 'Alternating custody' },
                    { id: 'other', labelDe: 'Beim anderen Elternteil', labelEn: 'With the other parent' },
                    { id: 'together', labelDe: 'Gemeinsamer Haushalt beider Eltern', labelEn: 'Both parents in one household' },
                  ].map(o => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => setChildResidence(o.id)}
                      className={`p-3 rounded-xl border font-semibold cursor-pointer ${
                        childResidence === o.id ? 'border-[#1E7B52] bg-emerald-50 text-[#1E7B52]' : 'border-slate-200 bg-white'
                      }`}
                    >
                      {cardOptLabel('q09_child_residence', o.id, o.labelEn, o.labelDe)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {custodyType === 'joint' && alimonyReceived === 'no' && ['alt', 'together'].includes(childResidence) && (
              <div>
                <p className="font-bold text-slate-800 mb-2">{isGerman ? (cardById('q10_higher_earner')?.title || 'Wer von euch beiden verdient mehr?') : 'Who earns more?'}</p>
                <div className="grid grid-cols-2 gap-3">
                  {[
                    { id: 'me', labelDe: 'Ich', labelEn: 'Me' },
                    { id: 'other', labelDe: 'Der andere Elternteil', labelEn: 'Other parent' },
                  ].map(o => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => setHigherEarner(o.id)}
                      className={`p-3 rounded-xl border font-semibold cursor-pointer ${
                        higherEarner === o.id ? 'border-[#1E7B52] bg-emerald-50 text-[#1E7B52]' : 'border-slate-200 bg-white'
                      }`}
                    >
                      {cardOptLabel('q10_higher_earner', o.id, o.labelEn, o.labelDe)}
                    </button>
                  ))}
                </div>
                {childResidence === 'alt' && (
                  <label className="flex items-center gap-2 mt-3">
                    <input type="checkbox" checked={equalChildSupport} onChange={e => setEqualChildSupport(e.target.checked)} />
                    {isGerman ? 'Wir leisten beide gleich hohe finanzielle Beiträge zum Kindesunterhalt.' : 'We both contribute equal financial amounts to child maintenance.'}
                  </label>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* ── 11. Fremdbetreuung Kinder (if children > 0) ── */}
      {numChildren > 0 && (
        <Card id="childcare" className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs overflow-hidden">
          <CardHeader className="bg-slate-50/70 border-b pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#1E7B52]" />
                <span>{cardTitle('q11_childcare', '11.', 'Childcare while you work', 'Wer betreut deine Kinder unter 14, während du arbeitest?')}</span>
              </CardTitle>
              <SavingsBadge amount={savingsByDed.childcare} isGerman={isGerman} />
            </div>
            <CardDescription className="text-xs text-slate-500">
              {cardSub('q11_childcare', 'Daycare and after-school childcare costs are deductible.', 'Kosten für Kita, Hort oder Tagesfamilie sind abziehbar.')}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                { id: 'external', labelDe: 'Kita, Hort, Tagesfamilie', labelEn: 'Daycare / After-school care' },
                { id: 'self', labelDe: 'Wir selbst / Familie', labelEn: 'Self / Family' },
              ].map(o => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => setChildcareType(o.id)}
                  className={`p-3 rounded-xl border font-semibold cursor-pointer ${
                    childcareType === o.id ? 'border-[#1E7B52] bg-emerald-50 text-[#1E7B52]' : 'border-slate-200 bg-white'
                  }`}
                >
                  {cardOptLabel('q11_childcare', o.id, o.labelEn, o.labelDe)}
                </button>
              ))}
            </div>
            {childcareType === 'external' && (
              <div>
                <label className="font-bold text-slate-800 block mb-1">
                  {isGerman ? (cardById('q11_childcare')?.followup_fields?.[0]?.label || 'Kosten total pro Jahr (CHF)') : 'Total annual childcare costs (CHF)'}
                </label>
                <Input
                  type="number"
                  value={childcareCosts || ''}
                  onChange={e => setChildcareCosts(Number(e.target.value))}
                  placeholder="z. B. 6000"
                  className="h-8 text-xs font-mono max-w-xs"
                />
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* ── 12. Säule 3a ── */}
      <Card id="pillar3a" className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs overflow-hidden">
        <CardHeader className="bg-slate-50/70 border-b pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <PiggyBank className="h-4 w-4 text-[#1E7B52]" />
              <span>{cardTitle('q12_pillar3a', '12.', 'Did you contribute to Pillar 3a?', 'Hast du in die Säule 3a einbezahlt?')}</span>
            </CardTitle>
            <div className="flex items-center gap-2">
              <SavingsBadge amount={savingsByDed.pillar3a} isGerman={isGerman} />
            </div>
          </div>
          <CardDescription className="text-xs text-slate-500">
            {ruleMax('pillar3a') !== null
              ? (isGerman ? `Der anwendbare Maximalabzug aus den Steuerregeln: CHF ${Number(ruleMax('pillar3a')).toLocaleString('de-CH')}.` : `Applicable maximum under the tax rules: CHF ${Number(ruleMax('pillar3a')).toLocaleString('de-CH')}.`)
              : (isGerman ? 'Der anwendbare Maximalabzug wird aus den aktuellen Steuerregeln berechnet.' : 'The applicable maximum is calculated from the current tax rules.')}
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4 space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-3">
            {[
              { id: 'yes', labelDe: 'Ja', labelEn: 'Yes (enter amount)' },
              { id: 'no', labelDe: 'Nein', labelEn: 'No contribution' },
            ].map(o => (
              <button
                key={o.id}
                type="button"
                onClick={() => setP3aAsked(o.id)}
                className={`p-3 rounded-xl border font-semibold cursor-pointer ${
                  p3aAsked === o.id ? 'border-[#1E7B52] bg-emerald-50 text-[#1E7B52] font-bold' : 'border-slate-200 bg-white'
                }`}
              >
                {cardOptLabel('q12_pillar3a', o.id, o.labelEn, o.labelDe)}
              </button>
            ))}
          </div>

          {p3aAsked === 'yes' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 bg-slate-50 rounded-xl border border-slate-200">
              <div>
                <label className="font-bold text-slate-800 block mb-1">
                  {isGerman ? 'Ordentliche Einzahlung Säule 3a' : 'Ordinary Pillar 3a contribution'}
                </label>
                <Input
                  type="number"
                  min={0}
                  value={p3aPaid || ''}
                  onChange={e => setP3aPaid(Math.max(0, Number(e.target.value) || 0))}
                  placeholder={isGerman ? 'Beitrag in CHF' : 'Amount in CHF'}
                  className="h-8 text-xs bg-white font-mono rounded-lg"
                />
              </div>

            </div>
          )}
        </CardContent>
      </Card>

      {/* ── 13. Krankenkassen-Prämien ── */}
      <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs overflow-hidden">
        <CardHeader className="bg-slate-50/70 border-b pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <HeartPulse className="h-4 w-4 text-[#1E7B52]" />
              <span>{cardTitle('q13_health_insurance', '13.', 'How much health insurance premium did you pay?', 'Wie viel Krankenkassen-Prämien hast du bezahlt?')}</span>
            </CardTitle>
            <SavingsBadge amount={savingsByDed.health_insurance} isGerman={isGerman} />
          </div>
          <CardDescription className="text-xs text-slate-500">
            {hasPillar2 && ruleMax('health_insurance') !== null
              ? (isGerman ? `Gib den bezahlten Betrag ein; der Abzug wird gemäss Steuerregel auf CHF ${Number(ruleMax('health_insurance')).toLocaleString('de-CH')} begrenzt.` : `Enter the amount paid; the deduction is capped at CHF ${Number(ruleMax('health_insurance')).toLocaleString('de-CH')} under the tax rules.`)
              : (isGerman ? 'Steht auf der Jahresübersicht deiner Krankenkasse.' : 'Listed on your annual health insurer summary (enter 0 if none).')}
            {' '}{isGerman ? 'Betrag nach Abzug der Prämienverbilligung.' : 'Enter the amount after deducting premium subsidies.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          <fieldset className="mb-3 space-y-2 text-xs">
            <legend className="font-medium">{isGerman ? 'Hast du Beiträge an eine Pensionskasse (2. Säule) geleistet?' : 'Did you contribute to an occupational pension fund (Pillar 2)?'}</legend>
            <div className="flex gap-5">
              <label className="flex items-center gap-2">
                <input type="radio" name="pension-fund" checked={hasPillar2} onChange={() => setHasPillar2(true)} />
                {isGerman ? 'Ja' : 'Yes'}
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="pension-fund" checked={!hasPillar2} onChange={() => setHasPillar2(false)} />
                {isGerman ? 'Nein' : 'No'}
              </label>
            </div>
          </fieldset>
          <Input
            type="number"
            min={0}
            value={healthPremiumsStr}
            onChange={e => setHealthPremiumsStr(e.target.value)}
            placeholder="z. B. 4200 (mindestens 0)"
            data-testid="health-insurance-input"
            className="h-9 text-xs font-mono max-w-xs"
          />
        </CardContent>
      </Card>

      {/* ── 14. Kirchensteuerpflicht ── */}
      <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs overflow-hidden">
        <CardHeader className="bg-slate-50/70 border-b pb-3">
          <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <HeartHandshake className="h-4 w-4 text-[#1E7B52]" />
            <span>{cardTitle('q14_confession', '14.', 'Are you a member of a recognized national church?', 'Bist du Mitglied einer Landeskirche?')}</span>
          </CardTitle>
          <CardDescription className="text-xs text-slate-500">
            {cardSub('q14_confession', `Only relevant for cantonal church tax in ${cantonCode}. Without membership, no church tax is due.`, `Nur für die Kirchensteuer in ${cantonCode}.`)}
          </CardDescription>
        </CardHeader>

        <CardContent className="pt-4 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            {[
              { id: 'ref', labelDe: 'Reformiert', labelEn: 'Evang. Reformed' },
              { id: 'kath', labelDe: 'Röm.-katholisch', labelEn: 'Roman Catholic' },
              { id: 'chk', labelDe: 'Christkatholisch', labelEn: 'Christian Catholic' },
              { id: 'none', labelDe: 'Keine / andere', labelEn: 'None / Other' },
            ].map(k => (
              <button
                key={k.id}
                type="button"
                onClick={() => setConfession(k.id)}
                className={`p-3 rounded-xl border text-center font-semibold transition-all cursor-pointer ${
                  confession === k.id
                    ? 'border-[#1E7B52] bg-emerald-50 text-[#1E7B52] font-bold shadow-xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                }`}
              >
                {cardOptLabel('q14_confession', k.id, k.labelEn, k.labelDe)}
              </button>
            ))}
          </div>

          {isMarried && (
            <div className="pt-2">
              <label className="text-xs font-bold text-slate-700 block mb-1">
                {isGerman ? 'Konfession Person 2 (falls abweichend)' : 'Partner 2 confession (optional)'}
              </label>
              <Input
                value={confessionSpouse}
                onChange={e => setConfessionSpouse(e.target.value)}
                placeholder="z. B. keine, reformiert"
                className="h-8 text-xs max-w-xs"
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Bottom Validation Hint + Save / Next Step Action */}
      <div className="pt-2 flex flex-col items-end gap-2">
        {!allAnswered && (
          <p
            data-testid="questions-missing-hint"
            className="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-3 py-2 rounded-xl"
          >
            {missingInfo}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2.5">
          <Button
            onClick={() => persistAnswers(false)}
            disabled={saving}
            variant="outline"
            className="font-bold text-xs h-10 px-5 rounded-xl"
          >
            {saving ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {isGerman ? 'Wird berechnet & gespeichert...' : 'Calculating & saving...'}
              </>
            ) : (
              <>
                <Save className="mr-2 h-4 w-4" />
                {isGerman ? 'Antworten speichern' : 'Save answers'}
              </>
            )}
          </Button>

          <Button
            onClick={() => persistAnswers(true)}
            disabled={saving || !allAnswered}
            data-testid="questions-next-btn"
            className="bg-[#1E7B52] hover:bg-[#165C3D] disabled:opacity-50 text-white font-bold text-xs h-10 px-6 rounded-xl shadow-xs flex items-center gap-1.5"
          >
            <span>{isGerman ? 'Weiter' : 'Next'}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </div>
  )
}

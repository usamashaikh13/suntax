'use client'

import React, { useState } from 'react'
import {
  Calculator,
  ChevronDown,
  ChevronUp,
  Loader2,
  RefreshCw,
  ShieldCheck,
  TrendingDown,
  Building,
  Landmark,
  PiggyBank,
  CheckCircle2
} from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { useToast } from '@/components/ui/toast'
import { api } from '@/lib/api'
import { formatCurrency, formatApiError } from '@/lib/utils'
import { useTranslation } from '@/lib/i18n/LanguageContext'

interface Props {
  taxReturnId: string
  calculation: any
  profile?: any
  cantonCode?: string
  onCalculate?: () => void
  onNavigateTab?: (tab: string) => void
}

function TaxSummaryCard({
  label,
  amount,
  color,
  icon: Icon,
}: {
  label: string
  amount: number
  color: string
  icon: any
}) {
  return (
    <div className={`p-4 rounded-2xl border bg-white shadow-xs space-y-1.5 ${color}`}>
      <div className="flex items-center justify-between text-slate-500">
        <span className="text-[11px] font-bold uppercase tracking-wider">{label}</span>
        <Icon className="h-4 w-4 opacity-70 text-[#1E7B52]" />
      </div>
      <p className="text-xl font-extrabold font-mono text-slate-900">
        {formatCurrency(amount)}
      </p>
    </div>
  )
}

export function TaxCalculationDisplay({
  taxReturnId,
  calculation,
  profile,
  cantonCode = 'ZH',
  onCalculate,
  onNavigateTab,
}: Props) {
  const { toast } = useToast()
  const { isGerman } = useTranslation()
  const [calculating, setCalculating] = useState(false)

  const handleCalculate = async () => {
    setCalculating(true)
    try {
      await api.taxEngine.calculate(taxReturnId)
      toast({
        title: isGerman ? 'Berechnung aktualisiert' : 'Calculation updated',
        description: isGerman
          ? 'Deine Steuerfaktoren und Abzüge wurden neu berechnet.'
          : 'Your tax rates and deductions have been recalculated.',
      })
      onCalculate?.()
    } catch (error: any) {
      toast({
        title: isGerman ? 'Berechnung fehlgeschlagen' : 'Calculation failed',
        description: formatApiError(
          error,
          isGerman ? 'Bitte überprüfe, ob alle erforderlichen Angaben vorhanden sind.' : 'Please verify all required information is provided.'
        ),
        variant: 'destructive',
      })
    } finally {
      setCalculating(false)
    }
  }

  if (!calculation) {
    return (
      <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs">
        <CardContent className="py-14 text-center space-y-4">
          <div className="h-14 w-14 rounded-2xl bg-emerald-50 text-[#1E7B52] border border-emerald-100 flex items-center justify-center mx-auto">
            <Calculator className="h-7 w-7" />
          </div>
          <div className="space-y-1">
            <h3 className="font-bold text-slate-900 text-base">
              {isGerman ? 'Noch keine Steuerberechnung vorhanden' : 'No tax calculation available yet'}
            </h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {isGerman
                ? 'Lade deine Dokumente hoch oder beantworte die Steuerfragen, um eine provisorische Steuerrechnung zu erstellen.'
                : 'Upload your documents or answer the tax questions to generate a provisional tax assessment.'}
            </p>
          </div>
          <Button
            onClick={handleCalculate}
            disabled={calculating}
            className="bg-[#1E7B52] hover:bg-[#165C3D] text-white font-bold text-xs h-10 px-5 rounded-xl shadow-xs"
          >
            {calculating ? (
              <>
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                {isGerman ? 'Berechne Steuern ...' : 'Calculating taxes ...'}
              </>
            ) : (
              <>
                <Calculator className="h-4 w-4 mr-2" />
                {isGerman ? 'Steuern jetzt berechnen' : 'Calculate taxes now'}
              </>
            )}
          </Button>
        </CardContent>
      </Card>
    )
  }

  const r = calculation.results || calculation || {}
  const fedTax = Number(r.federal_income_tax || calculation.federal_income_tax || 0)
  const canTax = Number(r.cantonal_income_tax || calculation.cantonal_income_tax || 0)
  const munTax = Number(r.municipal_income_tax || calculation.municipal_income_tax || 0)
  const wealthTax = Number(
    r.wealth_tax ??
      calculation.wealth_tax ??
      (Number(r.wealth_tax_canton || 0) + Number(r.wealth_tax_municipal || 0))
  )
  const capitalTax = Number(r.capital_tax_total || 0)
  const totalTax = Number(r.total_tax ?? calculation.total_tax_due ?? (fedTax + canTax + munTax + wealthTax + capitalTax))
  const cantonTaxableIncome = Number(r.canton_taxable_income ?? r.taxable_income ?? calculation.taxable_income ?? 0)
  const federalTaxableIncome = Number(r.federal_taxable_income ?? r.taxable_income ?? calculation.taxable_income ?? 0)
  const taxableIncome = cantonTaxableIncome
  const taxableWealth = Number(r.taxable_wealth ?? calculation.taxable_wealth ?? 0)

  const pData = profile?.personal_data || {}
  const incData = profile?.income_data || {}
  const dedData = profile?.deductions_data || {}

  const grossSalary = Number(incData.net_salary ?? incData.net_employment_income ??
    (incData.employment_records?.length ? 0 : incData.total_employment_income || incData.gross_salary || incData.employment_income || 0))
  const civilStatus = String(pData.marital_status || pData.civil_status || '').toLowerCase()
  const isMarried = ['married', 'registered_partnership', 'partnership', 'verheiratet', 'eingetragene partnerschaft'].includes(civilStatus)
  const spouseSalary = isMarried && dedData.spouse_works !== 'no'
    ? Number(incData.employment_income_spouse ?? incData.spouse_employment_income ?? incData.salary_p2 ?? 0)
    : 0
  const sideIncome = Number(incData.side_job_income || 0)
  const secIncome = Number((r.breakdown || calculation.breakdown || []).find((line: { rule_key: string }) => line.rule_key === 'asset_yield')?.amount ?? (Number(incData.dividends || 0) + Number(incData.bank_interest || 0)))
  const totalIncome = Number(r.gross_income ?? (grossSalary + spouseSalary + sideIncome + secIncome))

  const p3a = Number(dedData.pillar3a_contributions || 0)
  const commute = Number(dedData.travel_expenses || dedData.commute_costs || 0)
  const health = Number(dedData.health_insurance_premiums || 0)
  const care = Number(dedData.childcare_costs || 0)
  const edu = Number(dedData.education_expenses || 0)
  const donations = Number(dedData.donations || 0)
  const cantonDeductionsTotal = Number(r.canton_deductions_total ?? (p3a + commute + health + care + edu + donations))
  const federalDeductionsTotal = Number(r.federal_deductions_total ?? cantonDeductionsTotal)
  const cantonDeductionRows = Array.isArray(r.canton_deductions_list) ? r.canton_deductions_list : []
  const federalDeductionRows = Array.isArray(r.federal_deductions_list) ? r.federal_deductions_list : []
  const cantonDeductionsByCode = new Map(cantonDeductionRows.map((item: any) => [item.code, item]))
  const federalDeductionsByCode = new Map(federalDeductionRows.map((item: any) => [item.code, item]))
  const deductionRows = [...new Set([...cantonDeductionsByCode.keys(), ...federalDeductionsByCode.keys()])]
    .map(code => ({ code, canton: cantonDeductionsByCode.get(code), federal: federalDeductionsByCode.get(code) }))

  const savingsAnalysis = r.savings_analysis || calculation.savings_analysis || null
  const savingsTotalChf = savingsAnalysis ? Math.round(Number(savingsAnalysis.total_savings_chf || 0)) : null
  const savingsItems: Array<{ key: string; label: string; savings_chf: number; display: string }> =
    Array.isArray(savingsAnalysis?.items) ? savingsAnalysis.items : []

  return (
    <div className="space-y-6">
      {/* ── Top Overview Banner: Total Estimated Tax ── */}
      <div className="bg-[#1E7B52] text-white rounded-2xl p-6 shadow-md flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="text-xs uppercase font-extrabold tracking-wider bg-white/20 px-2.5 py-0.5 rounded-full">
              {isGerman ? `Kanton ${cantonCode} & Bund` : `Canton ${cantonCode} & Federal`}
            </span>
            <span className="text-xs opacity-90 font-medium">
              {isGerman ? 'Unverbindliche Schätzung' : 'Non-binding estimate'}
            </span>
          </div>
          <div className="text-3xl sm:text-4xl font-black font-mono tracking-tight mt-1">
            « ca. CHF {Math.round(totalTax).toLocaleString('de-CH')} »
          </div>
          <p className="text-xs opacity-80 max-w-xl">
            {isGerman
              ? 'Diese Berechnung ist eine unverbindliche Schätzung. Die definitive Steuerveranlagung erfolgt durch das kantonale Steueramt.'
              : 'This calculation is a non-binding estimate. Final assessment is made exclusively by the cantonal tax administration.'}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row md:flex-col items-start md:items-end gap-2 text-xs font-mono opacity-90">
          <div>
            {isGerman ? 'Steuerbares Einkommen:' : 'Taxable Income:'}{' '}
            <strong>CHF {Math.round(taxableIncome).toLocaleString('de-CH')}</strong>
          </div>
          <div>
            {isGerman ? 'Steuerbares Vermögen:' : 'Taxable Wealth:'}{' '}
            <strong>CHF {Math.round(taxableWealth).toLocaleString('de-CH')}</strong>
          </div>
        </div>
      </div>

      {/* ── 4 Component Tax Breakdown Cards ── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <TaxSummaryCard
          label={isGerman ? 'Bundessteuer' : 'Federal Tax'}
          amount={fedTax}
          color="border-[#ECE8DF]"
          icon={Landmark}
        />
        <TaxSummaryCard
          label={isGerman ? `Kantonssteuer (${cantonCode})` : `Cantonal Tax (${cantonCode})`}
          amount={canTax}
          color="border-[#ECE8DF]"
          icon={Building}
        />
        <TaxSummaryCard
          label={isGerman ? 'Gemeindesteuer' : 'Municipal Tax'}
          amount={munTax}
          color="border-[#ECE8DF]"
          icon={Building}
        />
        <TaxSummaryCard
          label={isGerman ? 'Vermögenssteuer' : 'Wealth Tax'}
          amount={wealthTax}
          color="border-[#ECE8DF]"
          icon={PiggyBank}
        />
        {Number(r.church_tax) > 0 && (
          <TaxSummaryCard label={isGerman ? 'Kirchensteuer' : 'Church Tax'} amount={Number(r.church_tax)} color="border-[#ECE8DF]" icon={Building} />
        )}
        {capitalTax > 0 && (
          <TaxSummaryCard label={isGerman ? 'Separate Kapitalleistungssteuer' : 'Separate pension capital tax'} amount={capitalTax} color="border-[#ECE8DF]" icon={Building} />
        )}
        {Number(r.personal_tax) > 0 && (
          <TaxSummaryCard label={isGerman ? 'Personalsteuer' : 'Personal Tax'} amount={Number(r.personal_tax)} color="border-[#ECE8DF]" icon={Building} />
        )}
      </div>

      {capitalTax > 0 && (
        <div className="rounded-xl border border-slate-200 p-3 space-y-2 text-xs">
          <h4 className="font-semibold">{isGerman ? 'Kapitalleistungssteuer (separate Jahressteuer)' : 'Pension capital tax (separate annual assessment)'}</h4>
          {[
            [isGerman ? 'Bund' : 'Federal', r.capital_tax_federal],
            [isGerman ? 'Kanton' : 'Canton', r.capital_tax_canton],
            [isGerman ? 'Gemeinde' : 'Municipality', r.capital_tax_municipal],
            [isGerman ? 'Kirche' : 'Church', r.capital_tax_church],
          ].map(([label, amount]) => (
            <div key={label} className="flex justify-between"><span>{label}</span><span className="font-mono">CHF {Number(amount || 0).toLocaleString('de-CH', {minimumFractionDigits:2, maximumFractionDigits:2})}</span></div>
          ))}
        </div>
      )}

      {/* ── Addendum 1 Section 7: «So viel sparst du» Counterfactual Tax Savings ── */}
      {r.deduction_notices?.length > 0 && (
        <ul className="space-y-1 rounded-xl bg-amber-50 p-3 text-xs text-amber-900">
          {r.deduction_notices.map(({code, level, limit}: {code: string; level?: string; limit?: number}) => {
            const scope = level === 'canton' ? (isGerman ? 'Kanton' : 'Canton') : (isGerman ? 'Bund' : 'Federal')
            const amount = `CHF ${limit?.toLocaleString('de-CH') ?? '–'}`
            const messages: Record<string, string> = {
              qualified_participations_review: isGerman ? 'Qualifizierte Beteiligungserträge: Die Teilbesteuerung muss in der kantonalen Steuersoftware geprüft werden. Die Schätzung enthält den vollen Ertrag.' : 'Qualified participation income: confirm partial taxation in the cantonal software. This estimate includes the full income.',
              capital_payments_separate: isGerman ? 'Kapitalleistungen werden getrennt vom ordentlichen Einkommen besteuert. Die separate Steuer ist im geschätzten Gesamtbetrag enthalten.' : 'Pension capital payments are taxed separately from ordinary income. Their separate tax is included in the estimated total.',
              capital_religion_missing: isGerman ? 'Für unbeantwortete Konfessionen wurde keine Kapitalleistungs-Kirchensteuer berechnet. Bitte prüfe die Angaben.' : 'No pension capital church tax is included for unanswered religious affiliation. Please check your details.',
              capital_payments_review: isGerman ? 'Kapitalleistungen werden separat besteuert; diese Steuer ist in der Schätzung nicht enthalten.' : 'Capital payments are taxed separately; this tax is excluded from the estimate.',
              pillar3a_no_income: isGerman ? 'Säule 3a wurde ohne erfasstes Erwerbseinkommen nicht abgezogen. Prüfe deine Angaben.' : 'Pillar 3a was excluded because no earned income was recorded. Check your information.',
              pillar3a: isGerman ? `Säule 3a: Der Abzug ist auf ${amount} begrenzt.` : `Pillar 3a: The deduction is capped at ${amount}.`,
              donations: isGerman ? `Spenden unter ${amount} ergeben keinen Abzug.` : `Donations below ${amount} do not qualify for a deduction.`,
              support: isGerman ? `Unterstützungsleistungen unter ${amount} ergeben keinen Abzug.` : `Support payments below ${amount} do not qualify for a deduction.`,
            }
            return <li key={`${code}-${level}`}>{level ? `${scope} · ` : ''}{messages[code]}</li>
          })}
        </ul>
      )}
      {savingsAnalysis && (
        <Card
          data-testid="so-viel-sparst-du-card"
          className="border-emerald-200 bg-gradient-to-br from-emerald-50/70 to-white rounded-2xl shadow-xs"
        >
          <CardHeader className="pb-3 border-b border-emerald-100">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base font-extrabold text-[#14181F] flex items-center gap-2">
                <TrendingDown className="h-5 w-5 text-[#1E7B52]" />
                <span>{isGerman ? 'So viel sparst du' : 'How much you save'}</span>
              </CardTitle>
              {savingsAnalysis.rough_estimate_notice && (
                <Badge className="bg-amber-100 text-amber-900 border-amber-200 text-[11px]">
                  {isGerman ? 'Grobe Kantonsschätzung' : 'Rough estimate'}
                </Badge>
              )}
            </div>
            <p className="text-sm sm:text-base font-bold text-[#1E7B52] mt-1">
              {isGerman
                ? `Dank deinen Abzügen sparst du ca. CHF ${(savingsTotalChf ?? 0).toLocaleString('de-CH')}.`
                : `Thanks to your deductions, you save approx. CHF ${(savingsTotalChf ?? 0).toLocaleString('de-CH')}.`}
            </p>
          </CardHeader>
          <CardContent className="pt-4 space-y-3">
            {savingsItems.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {savingsItems.map((it) => (
                  <div
                    key={it.key}
                    className="p-2.5 rounded-xl bg-white border border-emerald-100 flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="font-medium text-slate-700">{it.label}</span>
                    <span className="font-mono font-bold text-[#1E7B52] whitespace-nowrap">
                      {isGerman
                        ? `Spart ca. CHF ${Math.round(it.savings_chf).toLocaleString('de-CH')}`
                        : `Saves approx. CHF ${Math.round(it.savings_chf).toLocaleString('de-CH')}`}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {savingsAnalysis.rough_estimate_notice && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 px-3 py-2 rounded-xl">
                {savingsAnalysis.rough_estimate_notice}
              </p>
            )}

            <p className="text-[11px] text-slate-500">
              {isGerman
                ? 'Unverbindliche Schätzung – die definitive Steuer berechnet das Steueramt.'
                : 'Non-binding estimate – the definitive tax assessment is issued by the tax authority.'}
            </p>
          </CardContent>
        </Card>
      )}

      {/* ── Side-by-Side Comparison: Kanton vs. Bund (Redesign Schritt 5) ── */}
      <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs overflow-hidden">
        <CardHeader className="bg-slate-50/70 border-b pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-[#1E7B52]" />
              <span>
                {isGerman
                  ? `Gegenüberstellung: Kanton ${cantonCode} vs. Bund`
                  : `Comparison: Canton ${cantonCode} vs. Federal`}
              </span>
            </CardTitle>
            <CardDescription className="text-xs text-slate-500 mt-0.5">
              {isGerman
                ? 'Alle Positionen auf einen Blick mit Herkunftsnachweis.'
                : 'All line items at a glance with origin verification.'}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handleCalculate}
              disabled={calculating}
              className="h-8 text-xs font-semibold text-slate-700 rounded-xl"
            >
              {calculating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
              )}
              {isGerman ? 'Neu berechnen' : 'Recalculate'}
            </Button>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b bg-slate-100/70 text-slate-600 font-bold">
                  <th className="text-left py-2.5 px-4">{isGerman ? 'Position' : 'Item'}</th>
                  <th className="text-left py-2.5 px-3">{isGerman ? 'Herkunft' : 'Source'}</th>
                  <th className="text-right py-2.5 px-4 font-mono">{isGerman ? `Kanton ${cantonCode}` : `Canton ${cantonCode}`}</th>
                  <th className="text-right py-2.5 px-4 font-mono">{isGerman ? 'Bund (DBG)' : 'Federal (DBG)'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {/* 1. Einkünfte */}
                <tr className="bg-slate-50/60 font-bold text-slate-800">
                  <td colSpan={4} className="py-2 px-4 uppercase text-[10px] tracking-wider text-slate-500">
                    {isGerman ? '1. Einkünfte' : '1. Income'}
                  </td>
                </tr>
                {grossSalary > 0 && (
                <tr>
                  <td className="py-2 px-4 font-medium text-slate-900">
                    {isGerman ? 'Haupterwerb (Lohn)' : 'Primary Employment (Salary)'}
                  </td>
                  <td className="py-2 px-3 text-slate-500">
                    {incData.net_salary_source === 'manual'
                      ? (isGerman ? 'Manuelle Eingabe' : 'Manual entry')
                      : incData.net_salary_source === 'salary_certificate'
                        ? (isGerman ? 'Lohnausweis' : 'Salary certificate')
                        : (isGerman ? 'Steuerprofil' : 'Tax profile')}
                  </td>
                  <td className="py-2 px-4 text-right font-mono font-semibold">CHF {Math.trunc(grossSalary).toLocaleString('de-CH')}</td>
                  <td className="py-2 px-4 text-right font-mono font-semibold">CHF {Math.trunc(grossSalary).toLocaleString('de-CH')}</td>
                </tr>
                )}
                {spouseSalary > 0 && (
                  <tr>
                    <td className="py-2 px-4 font-medium text-slate-900">{isGerman ? 'Nettolohn Person 2' : 'Partner 2 net salary'}</td>
                    <td className="py-2 px-3 text-slate-500">{isGerman ? 'Steuerprofil' : 'Tax profile'}</td>
                    <td className="py-2 px-4 text-right font-mono">CHF {Math.trunc(spouseSalary).toLocaleString('de-CH')}</td>
                    <td className="py-2 px-4 text-right font-mono">CHF {Math.trunc(spouseSalary).toLocaleString('de-CH')}</td>
                  </tr>
                )}
                {[
                  [sideIncome, 'Nebenerwerb', 'Secondary employment'],
                  [incData.self_employment_income, 'Selbständige Erwerbstätigkeit', 'Self-employment'],
                  [incData.ahv_pension || incData.pension_income, 'AHV- / IV-Rente', 'OASI / DI pension'],
                  [incData.pk_pension, 'Pensionskassenrente', 'Occupational pension'],
                  [incData.other_pension_2, 'Weitere Rente', 'Other pension'],
                  [incData.daily_allowances, 'Taggelder', 'Daily allowances'],
                  [incData.unemployment_income, 'Arbeitslosenentschädigung', 'Unemployment benefits'],
                  [incData.alimony_received, 'Ehegattenunterhalt', 'Spousal maintenance'],
                  [incData.child_alimony_received, 'Kinderalimente', 'Child maintenance'],
                  [incData.rental_income, 'Mieteinnahmen', 'Rental income'],
                  [incData.home_imputed_rent || profile?.wealth_data?.imputed_rental_value, 'Eigenmietwert', 'Imputed rental value'],
                  ...(isMarried ? [
                    [incData.side_job_income_spouse, 'Nebenerwerb Person 2', 'Secondary employment, partner 2'],
                    [incData.ahv_pension_spouse, 'AHV- / IV-Rente Person 2', 'OASI / DI pension, partner 2'],
                    [incData.pk_pension_spouse, 'Pensionskassenrente Person 2', 'Occupational pension, partner 2'],
                    [incData.other_pension_2_spouse, 'Weitere Rente Person 2', 'Other pension, partner 2'],
                    [incData.daily_allowances_spouse, 'Taggelder Person 2', 'Daily allowances, partner 2'],
                    [incData.unemployment_income_spouse, 'Arbeitslosenentschädigung Person 2', 'Unemployment benefits, partner 2'],
                  ] : []),
                  ...(Array.isArray(incData.other_income_items || incData.other_income)
                    ? (incData.other_income_items || incData.other_income).map((item: { amount: number; description: string }) => [item.amount, item.description || 'Weitere Einkünfte', item.description || 'Other income'])
                    : [[incData.other_income, 'Weitere Einkünfte', 'Other income']]),
                ].map(([value, de, en], index) => {
                  const amount = Math.trunc(Number(value || 0))
                  return amount > 0 ? (
                    <tr key={index}>
                      <td className="py-2 px-4 font-medium text-slate-900">{isGerman ? de : en}</td>
                      <td className="py-2 px-3 text-slate-500">{isGerman ? 'Steuerprofil' : 'Tax profile'}</td>
                      <td className="py-2 px-4 text-right font-mono">CHF {amount.toLocaleString('de-CH')}</td>
                      <td className="py-2 px-4 text-right font-mono">CHF {amount.toLocaleString('de-CH')}</td>
                    </tr>
                  ) : null
                })}
                {secIncome > 0 && (
                  <tr>
                    <td className="py-2 px-4 font-medium text-slate-900">
                      {isGerman ? 'Ertrag aus Wertschriften & Guthaben' : 'Securities & Interest Income'}
                    </td>
                    <td className="py-2 px-3 text-slate-500">
                      {isGerman ? 'Bank-/Steuerauszug' : 'Bank Statement'}
                    </td>
                    <td className="py-2 px-4 text-right font-mono">CHF {secIncome.toLocaleString('de-CH')}</td>
                    <td className="py-2 px-4 text-right font-mono">CHF {secIncome.toLocaleString('de-CH')}</td>
                  </tr>
                )}
                <tr className="bg-slate-50 font-bold text-slate-900 border-t border-b">
                  <td className="py-2 px-4">{isGerman ? 'Total der Einkünfte' : 'Total Gross Income'}</td>
                  <td className="py-2 px-3 text-slate-400">–</td>
                  <td className="py-2 px-4 text-right font-mono">CHF {totalIncome.toLocaleString('de-CH')}</td>
                  <td className="py-2 px-4 text-right font-mono">CHF {totalIncome.toLocaleString('de-CH')}</td>
                </tr>

                {/* 2. Abzüge */}
                <tr className="bg-slate-50/60 font-bold text-slate-800">
                  <td colSpan={4} className="py-2 px-4 uppercase text-[10px] tracking-wider text-slate-500">
                    {isGerman ? '2. Abzüge' : '2. Deductions'}
                  </td>
                </tr>
                {deductionRows.map(({ code, canton, federal }: any) => (
                  <tr key={code}>
                    <td className="py-2 px-4 font-medium text-slate-900">
                      {!isGerman && code === 'married_deduction' ? 'Married-couple deduction' : !isGerman && code === 'child_deduction' ? 'Child deduction' : !isGerman && code === 'alimony_children_paid' ? 'Minor child maintenance paid' : (canton ?? federal).label}
                    </td>
                    <td className="py-2 px-3 text-slate-500 text-[11px]">{!isGerman && code === 'child_deduction' ? 'Eligibility and custody share' : (canton ?? federal).explanation || (canton ?? federal).source_ref || '–'}</td>
                    <td className="py-2 px-4 text-right font-mono text-emerald-700">− CHF {Number(canton?.amount || 0).toLocaleString('de-CH')}</td>
                    <td className="py-2 px-4 text-right font-mono text-emerald-700">− CHF {Number(federal?.amount || 0).toLocaleString('de-CH')}</td>
                  </tr>
                ))}
                <tr className="bg-slate-50 font-bold text-slate-900 border-t border-b">
                  <td className="py-2 px-4">{isGerman ? 'Total der Abzüge' : 'Total Deductions'}</td>
                  <td className="py-2 px-3 text-slate-400">–</td>
                  <td className="py-2 px-4 text-right font-mono text-emerald-700">− CHF {cantonDeductionsTotal.toLocaleString('de-CH')}</td>
                  <td className="py-2 px-4 text-right font-mono text-emerald-700">− CHF {federalDeductionsTotal.toLocaleString('de-CH')}</td>
                </tr>

                {/* 3. Steuerbare Faktoren */}
                <tr className="bg-emerald-50/60 font-black text-slate-900">
                  <td className="py-3 px-4 text-sm">{isGerman ? 'Steuerbares Einkommen' : 'Taxable Income'}</td>
                  <td className="py-3 px-3 text-emerald-800 text-[11px] font-sans">
                    {isGerman ? 'gerundet auf 100 CHF' : 'rounded to 100 CHF'}
                  </td>
                  <td className="py-3 px-4 text-right font-mono text-sm font-extrabold text-slate-900">
                    CHF {Math.round(cantonTaxableIncome).toLocaleString('de-CH')}
                  </td>
                  <td className="py-3 px-4 text-right font-mono text-sm font-extrabold text-slate-900">
                    CHF {Math.round(federalTaxableIncome).toLocaleString('de-CH')}
                  </td>
                </tr>
                <tr className="bg-slate-50 font-bold text-slate-900">
                  <td className="py-2.5 px-4">{isGerman ? 'Steuerbares Vermögen' : 'Taxable Wealth'}</td>
                  <td className="py-2.5 px-3 text-slate-500 text-[11px] font-sans">
                    {isGerman ? 'nur Kanton' : 'Canton only'}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-900">
                    CHF {Math.round(taxableWealth).toLocaleString('de-CH')}
                  </td>
                  <td className="py-2.5 px-4 text-right font-mono text-slate-400">
                    {isGerman ? '– (keine Bundessteuer)' : '– (no federal tax)'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

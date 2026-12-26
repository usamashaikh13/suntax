'use client';

import React, { useState, useEffect } from 'react';
import {
  Save,
  Plus,
  Trash2,
  Loader2,
  Coins,
  Shield,
  Briefcase,
  Home,
  Users,
  User,
  Sparkles,
  CheckCircle2,
  HelpCircle,
  TrendingDown,
  Info
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { TaxProfile } from '@/types';
import { useTranslation } from '@/lib/i18n/LanguageContext';
import { formatApiError } from '@/lib/utils';

interface Props {
  profile: TaxProfile;
  taxReturnId: string;
  cantonCode?: string;
  taxYear?: number;
  calculation?: any;
  onUpdate?: () => void;
  onNavigateTab?: (tab: string) => void;
}

type DateParts = { day: string; month: string; year: string };

function parseDateParts(value: unknown): DateParts {
  const match = String(value || '').match(/^(?:(\d{4})-(\d{2})-(\d{2})|(\d{2})\.(\d{2})\.(\d{4}))$/);
  return match
    ? { day: match[3] || match[6] || '', month: match[2] || match[5] || '', year: match[1] || match[4] || '' }
    : { day: '', month: '', year: '' };
}

function isValidAdultDate(parts: DateParts) {
  const day = Number(parts.day);
  const month = Number(parts.month);
  const year = Number(parts.year);
  const candidate = new Date(year, month - 1, day);
  const today = new Date();
  if (!day || !month || !year || candidate.getFullYear() !== year || candidate.getMonth() !== month - 1 || candidate.getDate() !== day || candidate >= today) return false;
  const age = today.getFullYear() - year - (today < new Date(today.getFullYear(), month - 1, day) ? 1 : 0);
  return age >= 18 && age <= 120;
}

function isValidAhv(value: string) {
  const digits = value.replace(/\D/g, '');
  if (!/^756\d{10}$/.test(digits)) return false;
  const total = [...digits.slice(0, 12)].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  return Number(digits[12]) === (10 - (total % 10)) % 10;
}

function DeductionSavingsHint({ amount, isGerman }: { amount?: number; isGerman: boolean }) {
  if (!amount || amount <= 0) return null;
  return (
    <span className="ml-1.5 inline-block text-[10px] font-bold text-[#1E7B52] bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-full">
      {isGerman ? `Spart ca. CHF ${Math.round(amount).toLocaleString('de-CH')}` : `Saves approx. CHF ${Math.round(amount).toLocaleString('de-CH')}`}
    </span>
  );
}

function securityTaxValue(position: Record<string, unknown>): number | '' {
  const value = position.tax_value ?? position.val ?? position.value ?? position.value_chf ??
    position.total_value_chf ?? position.total_value;
  if (value == null || value === '') return '';
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.trunc(amount) : '';
}

export function TaxProfileViewer({
  profile,
  taxReturnId,
  cantonCode = 'ZH',
  taxYear = 2025,
  calculation,
  onUpdate,
  onNavigateTab,
}: Props) {
  const { toast } = useToast();
  const { isGerman } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [donationsMin, setDonationsMin] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    setDonationsMin(null);
    api.rules.getDeductionRules(cantonCode, taxYear)
      .then(data => { if (active) setDonationsMin(data?.donations_min ?? null); })
      .catch(() => {});
    return () => { active = false; };
  }, [cantonCode, taxYear]);
  const [localProfile, setLocalProfile] = useState<TaxProfile>(profile);
  const [birthDate, setBirthDate] = useState(() => parseDateParts((profile.personal_data as any)?.date_of_birth || (profile.personal_data as any)?.birth_date));
  const savingsByDed = (
    calculation?.savings_analysis?.by_deduction ||
    calculation?.results?.savings_analysis?.by_deduction ||
    {}
  ) as Record<string, number>;

  useEffect(() => {
    setLocalProfile(profile);
    setBirthDate(parseDateParts((profile.personal_data as any)?.date_of_birth || (profile.personal_data as any)?.birth_date));
  }, [profile]);

  const pData = (localProfile.personal_data || {}) as Record<string, any>;
  const isMarried = ['married', 'registered_partnership', 'partnership', 'verheiratet', 'eingetragene partnerschaft']
    .includes(String(pData.marital_status || pData.civil_status || '').toLowerCase());
  const children = Array.isArray(pData.children) ? pData.children : [];
  const childCount = Math.max(children.length, Math.min(50, Number(pData.children_count ?? pData.number_of_children ?? 0) || 0));
  const childEntries: Array<Record<string, any>> = Array.from({length: childCount}, (_, index) => children[index] || {});
  const incData = (localProfile.income_data || localProfile.income || {}) as Record<string, any>;
  const wData = (localProfile.wealth_data || localProfile.wealth || {}) as Record<string, any>;
  const dedData = (localProfile.deductions_data || localProfile.deductions || {}) as Record<string, any>;
  const liabData = (localProfile.liabilities_data || localProfile.liabilities || {}) as Record<string, any>;
  const supportedPeople = Array.isArray(pData.supported_persons) ? pData.supported_persons : [];
  const supportedCount = Math.max(supportedPeople.length, Math.min(50, Number(dedData.num_supported_persons || 0)));
  const supportEntries = Array.from({length: supportedCount}, (_, index) => supportedPeople[index] || {});
  const extraIncome = Array.isArray(incData.other_income_items) ? incData.other_income_items : Array.isArray(incData.other_income) ? incData.other_income : [];

  // Securities list
  const securitiesList: Array<any> = Array.isArray(wData.securities)
    ? wData.securities
    : Array.isArray(localProfile.securities)
    ? localProfile.securities
    : [];

  const updateSectionField = (
    section: 'personal_data' | 'income_data' | 'wealth_data' | 'deductions_data' | 'liabilities_data',
    key: string,
    value: any,
  ) => {
    setLocalProfile((prev) => {
      const currentSection = { ...((prev[section] as any) || {}) };
      currentSection[key] = value;
      return {
        ...prev,
        [section]: currentSection,
      };
    });
  };

  const updateSecurity = (index: number, key: string, value: any) => {
    const list = [...securitiesList];
    list[index] = { ...list[index], [key]: value };
    // Maintain both standard and short keys
    if (key === 'tax_value') list[index].val = value;
    if (key === 'tax_value') list[index].value_chf = value;
    if (key === 'val') list[index].tax_value = value;
    if (key === 'gross_revenue_with_tax') list[index].mit = value;
    if (key === 'mit') list[index].gross_revenue_with_tax = value;
    if (key === 'gross_revenue_without_tax') list[index].ohne = value;
    if (key === 'ohne') list[index].gross_revenue_without_tax = value;

    updateSectionField('wealth_data', 'securities', list);
  };

  const addSecurity = () => {
    const list = [...securitiesList];
    list.push({
      name: '',
      tax_value: 0,
      val: 0,
      gross_revenue_with_tax: 0,
      mit: 0,
      gross_revenue_without_tax: 0,
      ohne: 0,
    });
    updateSectionField('wealth_data', 'securities', list);
  };

  const removeSecurity = (index: number) => {
    const list = [...securitiesList];
    list.splice(index, 1);
    updateSectionField('wealth_data', 'securities', list);
  };

  const saveChanges = async () => {
    const ahv = String(pData.ahv_number || pData.vn || '').trim();
    const dateSupplied = Boolean(birthDate.day || birthDate.month || birthDate.year);
    if (dateSupplied && !isValidAdultDate(birthDate)) {
      toast({ title: isGerman ? 'Geburtsdatum prüfen' : 'Check date of birth', description: isGerman ? 'Gib Tag, Monat und Jahr eines gültigen vergangenen Geburtsdatums ein.' : 'Enter a valid past date using day, month, and year.', variant: 'destructive' });
      return;
    }
    if (ahv && !isValidAhv(ahv)) {
      toast({ title: isGerman ? 'AHV-Nummer prüfen' : 'Check AHV number', description: isGerman ? 'Die AHV-Nummer muss mit 756 beginnen und eine gültige Prüfziffer haben.' : 'The AHV number must start with 756 and have a valid checksum.', variant: 'destructive' });
      return;
    }
    if (isMarried && ((pData.spouse_ahv_number && !isValidAhv(pData.spouse_ahv_number)) ||
      (pData.spouse_date_of_birth && !isValidAdultDate(parseDateParts(pData.spouse_date_of_birth))))) {
      toast({ title: isGerman ? 'Angaben von Person 2 prüfen' : 'Check Partner 2 details',
        description: isGerman ? 'Prüfe die AHV-Nummer und das Geburtsdatum.' : 'Check the AHV number and date of birth.',
        variant: 'destructive' });
      return;
    }
    if (childEntries.some(child => child.birth_year != null && (!Number.isInteger(child.birth_year) ||
      child.birth_year < 1900 || child.birth_year > taxYear))) {
      toast({ title: isGerman ? 'Geburtsjahr der Kinder prüfen' : 'Check the children’s birth years', variant: 'destructive' });
      return;
    }
    if (childEntries.some(child => taxYear - Number(child.birth_year || parseDateParts(child.date_of_birth).year || taxYear) >= 18 &&
      (child.initial_education == null || (child.initial_education && child.main_support == null)))) {
      toast({ title: isGerman ? 'Angaben zu volljährigen Kindern ergänzen' : 'Complete adult child details',
        description: isGerman ? 'Bitte beantworte die Fragen zur Erstausbildung und zum Unterhalt.' : 'Answer the initial education and financial support questions.', variant: 'destructive' });
      return;
    }
    const personalData = dateSupplied
      ? { ...pData, date_of_birth: `${birthDate.year}-${birthDate.month.padStart(2, '0')}-${birthDate.day.padStart(2, '0')}` }
      : pData;
    setSaving(true);
    try {
      await api.taxProfile.update(taxReturnId, {
        ...localProfile,
        personal_data: personalData,
        income_data: incData,
        wealth_data: {
          ...wData,
          securities: securitiesList,
        },
        deductions_data: dedData,
        liabilities_data: liabData,
      });

      // Recalculate tax
      try {
        await api.taxEngine.calculate(taxReturnId);
      } catch {}

      toast({
        title: isGerman ? 'Angaben gespeichert' : 'Details saved',
        description: isGerman
          ? 'Deine Ergänzungen wurden übernommen und die Steuerberechnung aktualisiert.'
          : 'Your additions were applied and the tax calculation updated.',
      });
      onUpdate?.();
    } catch (err: any) {
      toast({
        title: isGerman ? 'Speichern fehlgeschlagen' : 'Save failed',
        description: formatApiError(err, isGerman ? 'Bitte überprüfe deine Eingaben.' : 'Please verify your entries.'),
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  // Compute securities totals
  const totalSecValue = securitiesList.reduce(
    (acc, s) => acc + Number(securityTaxValue(s)),
    0
  );
  const totalSecMit = securitiesList.reduce(
    (acc, s) => acc + (Number(s.gross_revenue_with_tax ?? s.mit) || 0),
    0
  );
  const totalSecOhne = securitiesList.reduce(
    (acc, s) => acc + (Number(s.gross_revenue_without_tax ?? s.ohne) || 0),
    0
  );
  // Verrechnungssteuer refund (35% on dividend/interest subject to Swiss withholding tax)
  const vstRefund = Math.round(totalSecMit * 0.35 * 100) / 100;

  return (
    <div className="space-y-6">
      {/* ── Intro Header (Schritt 4) ── */}
      <div className="p-4 sm:p-5 rounded-2xl bg-white border border-[#ECE8DF] shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xs uppercase font-extrabold tracking-wider bg-emerald-50 text-[#1E7B52] px-2.5 py-0.5 rounded-full border border-emerald-200">
              {isGerman ? 'Schritt 4 von 6' : 'Step 4 of 6'}
            </span>
            <h2 className="text-base sm:text-lg font-bold text-slate-900">
              {isGerman ? 'Haben wir etwas vergessen?' : 'Did we miss anything?'}
            </h2>
          </div>
          <p className="text-xs text-slate-500 mt-1 max-w-xl">
            {isGerman
              ? 'Abgehakt ist, was wir in deinen Dokumenten gefunden haben. Ergänze oder passe Werte an, die sonst noch zutreffen.'
              : 'Checked items were extracted from your documents. Add or adjust any additional income, deductions, or accounts.'}
          </p>
        </div>

        <Button
          onClick={saveChanges}
          disabled={saving}
          className="bg-[#1E7B52] hover:bg-[#165C3D] text-white font-bold text-xs h-9 px-4 rounded-xl shadow-xs flex items-center gap-1.5 flex-shrink-0"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          {isGerman ? 'Änderungen speichern' : 'Save changes'}
        </Button>
      </div>

      {/* ── 0. Stammdaten & Steueridentifikation ── */}
      <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs">
        <CardHeader className="bg-slate-50/70 border-b pb-3">
          <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <User className="h-4 w-4 text-[#1E7B52]" />
            <span>{isGerman ? 'Persönliche Stammdaten & Steueridentifikation' : 'Personal Identification & Taxpayer Details'}</span>
          </CardTitle>
          <CardDescription className="text-xs text-slate-500">
            {isGerman
              ? 'AHV-Nummer und Geburtsdatum werden für dein eCH-0119-Datendossier und den PDF-Auszug benötigt.'
              : 'OASI / AHV number and date of birth are required for your eCH-0119 data dossier and PDF summary.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4 space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-slate-700 font-semibold block mb-1">
                {isGerman ? 'AHV-Nummer (756.xxxx.xxxx.xx)' : 'AHV / OASI Number (756.xxxx.xxxx.xx)'}
              </label>
              <Input
                type="text"
                value={pData.ahv_number || pData.vn || ''}
                onChange={(e) => updateSectionField('personal_data', 'ahv_number', e.target.value)}
                className="h-8 text-xs font-mono font-medium rounded-lg"
                placeholder="756.0000.0000.00"
              />
            </div>
            <div>
              <label className="text-slate-700 font-semibold block mb-1">
                {isGerman ? 'Geburtsdatum' : 'Date of birth'}
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                {([
                  ['day', isGerman ? 'Tag' : 'Day', 2],
                  ['month', isGerman ? 'Monat' : 'Month', 2],
                  ['year', isGerman ? 'Jahr' : 'Year', 4],
                ] as const).map(([key, label, maxLength]) => (
                  <Input
                    key={key}
                    inputMode="numeric"
                    maxLength={maxLength}
                    aria-label={label}
                    placeholder={label}
                    value={birthDate[key]}
                    onChange={(e) => setBirthDate(current => ({ ...current, [key]: e.target.value.replace(/\D/g, '').slice(0, maxLength) }))}
                    className="h-8 text-xs font-mono font-medium rounded-lg"
                  />
                ))}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-slate-600 font-medium block mb-1">
                {isGerman ? 'Strasse & Hausnummer' : 'Street & House Number'}
              </label>
              <Input
                type="text"
                value={pData.address_street || pData.street || ''}
                onChange={(e) => updateSectionField('personal_data', 'address_street', e.target.value)}
                className="h-8 text-xs rounded-lg"
                placeholder={isGerman ? 'z. B. Bahnhofstrasse 10' : 'e.g. Bahnhofstrasse 10'}
              />
            </div>
            <div>
              <label className="text-slate-600 font-medium block mb-1">
                {isGerman ? 'Wohnort & Gemeinde' : 'Town / Municipality'}
              </label>
              <Input
                type="text"
                value={pData.address_city || pData.city || ''}
                onChange={(e) => updateSectionField('personal_data', 'address_city', e.target.value)}
                className="h-8 text-xs rounded-lg"
                placeholder={isGerman ? 'z. B. Winterthur' : 'e.g. Winterthur'}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {isMarried && (
        <Card className="border-[#ECE8DF] bg-white rounded-2xl">
          <CardHeader><CardTitle className="text-sm">{isGerman ? 'Person 2' : 'Partner 2'}</CardTitle></CardHeader>
          <CardContent className="grid gap-3 text-xs sm:grid-cols-2">
            {([
              ['spouse_first_name', 'Vorname Person 2', 'Partner 2 first name', 'text'],
              ['spouse_last_name', 'Nachname Person 2', 'Partner 2 last name', 'text'],
              ['spouse_ahv_number', 'AHV-Nummer Person 2', 'Partner 2 AHV number', 'text'],
              ['spouse_date_of_birth', 'Geburtsdatum Person 2', 'Partner 2 date of birth', 'date'],
            ] as const).map(([key, de, en, type]) => {
              const date = parseDateParts(pData.spouse_date_of_birth);
              const value = type === 'date' && date.year ? `${date.year}-${date.month}-${date.day}` : pData[key] || '';
              return (
                <label className="grid gap-1" key={key}>{isGerman ? de : en}
                  <Input type={type} value={value}
                    onChange={e => updateSectionField('personal_data', key, e.target.value)} />
                </label>
              );
            })}
            <label className="grid gap-1">{isGerman ? 'Konfession Person 2' : 'Partner 2 religion'}
              <select className="rounded-lg border bg-white p-2" value={pData.spouse_confession || ''}
                onChange={e => updateSectionField('personal_data','spouse_confession',e.target.value)}>
                <option value="">{isGerman ? 'Nicht angegeben' : 'Not provided'}</option>
                <option value="none">{isGerman ? 'Keine / andere' : 'None / other'}</option>
                <option value="reformed">{isGerman ? 'Evangelisch-reformiert' : 'Reformed'}</option>
                <option value="catholic">{isGerman ? 'Römisch-katholisch' : 'Roman Catholic'}</option>
                <option value="christ_catholic">{isGerman ? 'Christkatholisch' : 'Christian Catholic'}</option>
              </select>
            </label>
          </CardContent>
        </Card>
      )}
      {childEntries.length > 0 && (
        <Card className="border-[#ECE8DF] bg-white rounded-2xl">
          <CardHeader><CardTitle className="text-sm">{isGerman ? 'Kinder' : 'Children'}</CardTitle></CardHeader>
          <CardContent className="space-y-4 text-xs">
            {childEntries.map((child, index) => {
              const updateChild = (key: string, value: string | number | boolean | null) =>
                updateSectionField('personal_data', 'children',
                  childEntries.map((entry, i) => i === index ? { ...entry, [key]: value } : entry));
              return (
                <div className="grid gap-3 sm:grid-cols-2" key={index}>
                  <label className="grid gap-1">{isGerman ? `Name Kind ${index + 1}` : `Child ${index + 1} name`}
                    <Input value={child.name ?? [child.first_name, child.last_name].filter(Boolean).join(' ')}
                      onChange={e => updateChild('name', e.target.value)} />
                  </label>
                  <label className="grid gap-1">{isGerman ? `Geburtsjahr Kind ${index + 1}` : `Child ${index + 1} birth year`}
                    <Input type="number" min={1900} max={taxYear} step={1}
                      value={child.birth_year !== undefined ? child.birth_year ?? '' : parseDateParts(child.date_of_birth).year}
                      onChange={e => updateChild('birth_year', e.target.value ? Number(e.target.value) : null)} />
                  </label>
                  <label className="grid gap-1">{isGerman ? 'Geburtsdatum' : 'Date of birth'}
                    <Input type="date" value={child.date_of_birth || ''} onChange={e=>updateChild('date_of_birth',e.target.value || null)} />
                  </label>
                  <label className="grid gap-1">{isGerman ? 'Wohnort des Kindes' : 'Child residence'}
                    <select className="rounded border p-2" value={child.residence || ''} onChange={e=>updateChild('residence',e.target.value || null)}>
                      <option value="">{isGerman ? 'Wie in den Fragen angegeben' : 'As answered in questions'}</option>
                      <option value="me">{isGerman ? 'In meinem Haushalt' : 'In my household'}</option>
                      <option value="other">{isGerman ? 'Ausserhalb meines Haushalts' : 'Outside my household'}</option>
                      <option value="alt">{isGerman ? 'Abwechselnd' : 'Alternating'}</option>
                      <option value="together">{isGerman ? 'Gemeinsamer Haushalt beider Eltern' : 'Both parents in one household'}</option>
                    </select>
                  </label>
                  {(child.residence || dedData.child_residence || pData.child_residence) === 'other' && (
                    <label className="grid gap-1">{isGerman ? 'Adresse des Kindes ausserhalb des Haushalts' : 'Address of child outside the household'}
                      <Input value={child.address || ''} onChange={e=>updateChild('address',e.target.value)} />
                    </label>
                  )}
                  {taxYear - Number(child.birth_year || parseDateParts(child.date_of_birth).year || taxYear) >= 18 && (
                    <>
                      <label className="grid gap-1">{isGerman ? 'Am Jahresende in beruflicher Erstausbildung?' : 'In initial education at year end?'}
                        <select className="rounded border p-2" value={child.initial_education == null ? '' : String(child.initial_education)}
                          onChange={e=>updateChild('initial_education',e.target.value===''?null:e.target.value==='true')}>
                          <option value="">{isGerman?'Nicht angegeben':'Not provided'}</option>
                          <option value="true">{isGerman?'Ja':'Yes'}</option><option value="false">{isGerman?'Nein':'No'}</option>
                        </select>
                      </label>
                      <label className="grid gap-1">{isGerman ? 'Bestreitest du den Unterhalt zur Hauptsache (mindestens in Höhe des Kinderabzugs) und ist das Kind darauf angewiesen?' : 'Do you provide the main support (at least the child deduction amount), and does the child depend on this support?'}
                        <select className="rounded border p-2" value={child.main_support == null ? '' : String(child.main_support)}
                          onChange={e=>updateChild('main_support',e.target.value===''?null:e.target.value==='true')}>
                          <option value="">{isGerman?'Nicht angegeben':'Not provided'}</option>
                          <option value="true">{isGerman?'Ja':'Yes'}</option><option value="false">{isGerman?'Nein':'No'}</option>
                        </select>
                      </label>
                    </>
                  )}
                  <label className="grid gap-1">{isGerman ? 'Schule / Lehrfirma' : 'School / apprenticeship company'}
                    <Input value={child.school_or_company || ''} onChange={e=>updateChild('school_or_company',e.target.value)} />
                  </label>
                  <label className="grid gap-1">{isGerman ? 'Ende Ausbildung' : 'Education end date'}
                    <Input type="date" value={child.education_end || ''} onChange={e=>updateChild('education_end',e.target.value || null)} />
                  </label>
                  <label className="grid gap-1">{isGerman ? 'Unterhalt vom anderen Elternteil?' : 'Maintenance from the other parent?'}
                    <select className="rounded border p-2" value={child.alimony_other_person == null ? '' : String(child.alimony_other_person)}
                      onChange={e=>updateChild('alimony_other_person',e.target.value===''?null:e.target.value==='true')}>
                      <option value="">{isGerman ? 'Nicht angegeben' : 'Not provided'}</option><option value="true">{isGerman?'Ja':'Yes'}</option><option value="false">{isGerman?'Nein':'No'}</option>
                    </select>
                  </label>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* ── 1. Lohn & weitere Einkünfte ── */}
        <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs">
          <CardHeader className="bg-slate-50/70 border-b pb-3">
            <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Briefcase className="h-4 w-4 text-[#1E7B52]" />
              <span>{isGerman ? 'Lohn & weitere Einkünfte' : 'Salary & additional income'}</span>
            </CardTitle>
            <CardDescription className="text-xs text-slate-500">
              {isGerman
              ? 'Haupterwerb, Nebenerwerb, Renten, Taggelder oder Unterhalt.'
                : 'Primary employment, secondary income, pensions, daily allowances, or alimony.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-3 text-xs">
            <div>
              <label htmlFor="primary-net-salary" className="text-slate-700 font-semibold block mb-1">
                {isGerman ? 'Haupterwerb Nettolohn (Lohnausweis Ziffer 11)' : 'Primary Employment Net Salary (Box 11)'}
              </label>
              <Input
                id="primary-net-salary"
                type="number"
                step={1}
                value={incData.net_salary ?? incData.net_employment_income ?? ''}
                onChange={(e) => {
                  updateSectionField('income_data', 'net_salary', Math.trunc(Number(e.target.value) || 0))
                  updateSectionField('income_data', 'net_salary_source', 'manual')
                }}
                className="h-8 text-xs font-semibold rounded-lg"
                placeholder="CHF 0"
              />
              {incData.employment_records?.length > 0 && incData.net_salary == null && incData.net_employment_income == null && (
                <p className="mt-1 text-xs text-amber-800">
                  {isGerman ? 'Bestätige Ziffer 11 im Lohnausweis oder gib den Nettolohn hier ein.' : 'Confirm Box 11 on the salary certificate or enter net salary here.'}
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-slate-600 font-medium">
                  {isGerman ? 'Nebenerwerb (CHF)' : 'Secondary Income (CHF)'}
                </label>
                <Input
                  type="number"
                  value={incData.self_employment_income || incData.side_job_income || ''}
                  onChange={(e) => updateSectionField('income_data', 'side_job_income', Math.trunc(Number(e.target.value) || 0))}
                  className="h-8 text-xs mt-1 rounded-lg"
                  placeholder="0.00"
                />
              </div>
              <div>
                <label className="text-slate-600 font-medium">
                  {isGerman ? 'AHV- / IV-Rente (CHF)' : 'OASI / DI Pension (CHF)'}
                </label>
                <Input
                  type="number"
                  value={incData.ahv_pension || ''}
                  onChange={(e) => updateSectionField('income_data', 'ahv_pension', Math.trunc(Number(e.target.value) || 0))}
                  className="h-8 text-xs mt-1 rounded-lg"
                  placeholder="0.00"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-slate-600 font-medium">
                  {isGerman ? 'Unterstützung bedürftiger Personen (bezahlt, CHF)' : 'Support paid to dependent relatives (CHF)'}
                  <DeductionSavingsHint amount={savingsByDed.support_deduction} isGerman={isGerman} />
                </label>
                <Input
                  type="number"
                  value={dedData.support_expenses || ''}
                  onChange={(e) => updateSectionField('deductions_data', 'support_expenses', Math.trunc(Number(e.target.value) || 0))}
                  className="h-8 text-xs mt-1 rounded-lg"
                  placeholder="0.00"
                />
              </div>
              <div>
                <label className="text-slate-600 font-medium">
                  {isGerman ? 'Unterstützte Personen' : 'Supported persons'}
                </label>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  value={dedData.num_supported_persons || ''}
                  onChange={(e) => {
                    const count = Math.min(50, Math.max(0, parseInt(e.target.value || '0', 10) || 0));
                    updateSectionField('deductions_data', 'num_supported_persons', count);
                    if (supportedPeople.length > count) updateSectionField('personal_data', 'supported_persons', supportedPeople.slice(0,count));
                  }}
                  className="h-8 text-xs mt-1 rounded-lg"
                  placeholder="0"
                />
              </div>
            </div>
            {supportEntries.map((person: any, index) => (
              <div key={index} className="grid grid-cols-2 gap-2 border rounded-lg p-2">
                {([
                  ['first_name', 'Vorname', 'First name'], ['last_name', 'Nachname', 'Last name'],
                  ['birth_year', 'Geburtsjahr', 'Birth year'], ['address', 'Adresse', 'Address'],
                  ['support_amount', 'Unterstützungsbetrag (CHF)', 'Support amount (CHF)']
                ] as const).map(([key,de,en]) => {
                  const numeric = key === 'birth_year' || key === 'support_amount';
                  return <label key={key}>{isGerman ? de : en} · {index+1}
                    <Input type={numeric ? 'number' : 'text'} value={person[key] ?? ''}
                      onChange={e => updateSectionField('personal_data','supported_persons',supportEntries.map((item,i)=>i===index?{...item,[key]:numeric?(e.target.value===''?null:Number(e.target.value)):e.target.value}:item))} />
                  </label>
                })}
              </div>
            ))}
            <p className="text-[11px] text-slate-500 -mt-1">
              {isGerman ? 'Die Berechnung prüft die gesetzlichen Mindestbeträge getrennt für Kanton und Bund.' : 'The calculation checks statutory minimum amounts separately for canton and federal tax.'}
            </p>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-slate-600 font-medium">
                  {isGerman ? 'Pensionskassenrente (CHF)' : 'Occupational Pension (CHF)'}
                </label>
                <Input
                  type="number"
                  value={incData.pk_pension || ''}
                  onChange={(e) => updateSectionField('income_data', 'pk_pension', Math.trunc(Number(e.target.value) || 0))}
                  className="h-8 text-xs mt-1 rounded-lg"
                  placeholder="0.00"
                />
              </div>
              <div>
                <label className="text-slate-600 font-medium">
                  {isGerman ? 'Kinder-/Familienzulagen und Taggelder (CHF)' : 'Child allowances and daily benefits (CHF)'}
                </label>
                <Input
                  type="number"
                  value={incData.daily_allowances || ''}
                  onChange={(e) => updateSectionField('income_data', 'daily_allowances', Math.trunc(Number(e.target.value) || 0))}
                  className="h-8 text-xs mt-1 rounded-lg"
                  placeholder="0.00"
                />
              </div>
            </div>

            <div>
              <label className="text-slate-600 font-medium">
                {isGerman ? 'Erhaltener Ehegattenunterhalt (CHF)' : 'Spousal maintenance received (CHF)'}
              </label>
              <Input
                type="number"
                value={incData.alimony_received || ''}
                onChange={(e) => updateSectionField('income_data', 'alimony_received', Math.trunc(Number(e.target.value) || 0))}
                className="h-8 text-xs mt-1 rounded-lg"
                placeholder="0.00"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              {([
                ['unemployment_income', 'Arbeitslosenentschädigung (CHF)', 'Unemployment insurance (CHF)'],
                ['child_alimony_received', 'Erhaltener Unterhalt für minderjährige Kinder (CHF)', 'Maintenance received for minor children (CHF)'],
                ['other_pension_2', 'Weitere Rente – steuerbarer Betrag (CHF)', 'Additional pension – taxable amount (CHF)'],
                ['qualified_participations_income', 'Davon qualifizierte Beteiligungserträge im Privatvermögen (CHF)', 'Of which qualified private participation income (CHF)'],
                ['capital_payments', 'Kapitalleistungen aus Vorsorge im Steuerjahr, inkl. Person 2 (CHF)', 'Total pension capital payments in tax year, including partner 2 (CHF)'],
                ...(isMarried ? [
                  ['side_job_income_spouse', 'Nebenerwerb Person 2 (CHF)', 'Partner 2 secondary employment (CHF)'],
                  ['ahv_pension_spouse', 'AHV-/IV-Rente Person 2 (CHF)', 'Partner 2 OASI/DI pension (CHF)'],
                  ['pk_pension_spouse', 'Pensionskassenrente Person 2 (CHF)', 'Partner 2 pension (CHF)'],
                  ['other_pension_2_spouse', 'Weitere Rente Person 2 – steuerbarer Betrag (CHF)', 'Partner 2 additional pension – taxable amount (CHF)'],
                  ['unemployment_income_spouse', 'Arbeitslosenentschädigung Person 2 (CHF)', 'Partner 2 unemployment insurance (CHF)'],
                  ['daily_allowances_spouse', 'Zulagen und Taggelder Person 2 (CHF)', 'Partner 2 allowances (CHF)'],
                ] : [])
              ] as [string,string,string][]).map(([key,de,en]) => (
                <label key={key} className="grid gap-1 text-slate-600 font-medium">
                  {isGerman ? de : en}
                  <Input type="number" min={0} step={1} value={incData[key] ?? ''}
                    onChange={e => updateSectionField('income_data',key,Math.max(0,Math.trunc(Number(e.target.value) || 0)))} />
                </label>
              ))}
            </div>
            <p className="text-[11px] text-slate-500">{isGerman
              ? 'Qualifizierte Beteiligungserträge (mindestens 10% Beteiligung) sind bereits im Wertschriftenertrag enthalten. Gib alle steuerbaren Vorsorgekapitalleistungen des Jahres für beide Personen an; sie werden separat besteuert.'
              : 'Qualified private participation income (at least 10% ownership) is included in securities income. Enter all taxable pension capital payouts received in the year by both partners; these are taxed separately.'}</p>
            {extraIncome.map((item: any, index: number) => (
              <div key={index} className="grid grid-cols-2 gap-2">
                <label>{isGerman ? 'Weitere Einkünfte – Bezeichnung' : 'Other income – description'}
                  <Input value={item.description || ''} onChange={e => updateSectionField('income_data','other_income_items',extraIncome.map((v:any,i:number)=>i===index?{...v,description:e.target.value}:v))} />
                </label>
                <label>{isGerman ? 'Betrag (CHF)' : 'Amount (CHF)'}
                  <Input type="number" min={0} value={item.amount ?? ''} onChange={e => updateSectionField('income_data','other_income_items',extraIncome.map((v:any,i:number)=>i===index?{...v,amount:Math.max(0,Math.trunc(Number(e.target.value)||0))}:v))} />
                </label>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => updateSectionField('income_data','other_income_items',[...extraIncome,{description:'',amount:0}])}>{isGerman ? 'Weitere Einkünfte hinzufügen' : 'Add other income'}</Button>
          </CardContent>
        </Card>

        {/* ── 2. Beruf & Abzüge ── */}
        <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs">
          <CardHeader className="bg-slate-50/70 border-b pb-3">
            <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Shield className="h-4 w-4 text-[#1E7B52]" />
              <span>{isGerman ? 'Beruf & weitere Abzüge' : 'Work & Deductions'}</span>
            </CardTitle>
            <CardDescription className="text-xs text-slate-500">
              {isGerman
                ? 'Vorsorge Säule 3a, Weiterbildung, Versicherungen und Spenden.'
                : 'Pillar 3a, training, insurance, and donations.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-4 space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-slate-700 font-semibold block mb-1">
                  {isGerman ? 'Säule 3a (anwendbarer Maximalbetrag gemäss Steuerregeln)' : 'Pillar 3a (applicable maximum under tax rules)'}
                  <DeductionSavingsHint amount={savingsByDed.pillar3a} isGerman={isGerman} />
                </label>
                <Input
                  type="number"
                  value={dedData.pillar3a_contributions || ''}
                  onChange={(e) => updateSectionField('deductions_data', 'pillar3a_contributions', Math.trunc(Number(e.target.value) || 0))}
                  className="h-8 text-xs font-semibold rounded-lg"
                  placeholder="0.00"
                />
              </div>
              <div>
                <label className="text-slate-700 font-semibold block mb-1">
                  {isGerman ? 'Einkauf Pensionskasse (2. Säule)' : 'Pension Fund Buy-in (2nd Pillar)'}
                </label>
                <Input
                  type="number"
                  value={dedData.pension_buyin || ''}
                  onChange={(e) => updateSectionField('deductions_data', 'pension_buyin', Math.trunc(Number(e.target.value) || 0))}
                  className="h-8 text-xs font-semibold rounded-lg"
                  placeholder="0.00"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-slate-600 font-medium">
                  {isGerman ? 'Krankenkassenprämien (CHF)' : 'Health Insurance Premiums (CHF)'}
                  <DeductionSavingsHint amount={savingsByDed.health_insurance} isGerman={isGerman} />
                </label>
                <Input
                  type="number"
                  value={dedData.health_insurance_premiums || ''}
                  onChange={(e) => updateSectionField('deductions_data', 'health_insurance_premiums', Math.trunc(Number(e.target.value) || 0))}
                  className="h-8 text-xs mt-1 rounded-lg"
                  placeholder="0.00"
                />
              </div>
              <div>
                <label className="text-slate-600 font-medium">
                  {isGerman ? 'Weiterbildungskosten (CHF)' : 'Continuing Education (CHF)'}
                  <DeductionSavingsHint amount={savingsByDed.education} isGerman={isGerman} />
                </label>
                <Input
                  type="number"
                  value={dedData.education_expenses || ''}
                  onChange={(e) => updateSectionField('deductions_data', 'education_expenses', Math.trunc(Number(e.target.value) || 0))}
                  className="h-8 text-xs mt-1 rounded-lg"
                  placeholder="0.00"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-slate-600 font-medium">
                  {isGerman ? 'Kinderbetreuung durch Dritte (CHF)' : 'Childcare Costs (CHF)'}
                  <DeductionSavingsHint amount={savingsByDed.childcare} isGerman={isGerman} />
                </label>
                <Input
                  type="number"
                  value={dedData.childcare_costs || ''}
                  onChange={(e) => updateSectionField('deductions_data', 'childcare_costs', Math.trunc(Number(e.target.value) || 0))}
                  className="h-8 text-xs mt-1 rounded-lg"
                  placeholder="0.00"
                />
              </div>
              <div>
                <label className="text-slate-600 font-medium">
                  {isGerman ? 'Gemeinnützige Spenden (CHF)' : 'Charitable Donations (CHF)'}
                  <DeductionSavingsHint amount={savingsByDed.donations} isGerman={isGerman} />
                </label>
                <Input
                  type="number"
                  value={dedData.donations || ''}
                  onChange={(e) => updateSectionField('deductions_data', 'donations', Math.trunc(Number(e.target.value) || 0))}
                  className="h-8 text-xs mt-1 rounded-lg"
                  placeholder="0.00"
                />
                {donationsMin !== null && dedData.donations > 0 && dedData.donations < donationsMin && (
                  <p role="status" className="mt-1 text-xs text-amber-800">
                    {isGerman
                      ? `Spenden unter CHF ${donationsMin} werden bei der Bundessteuer nicht abgezogen.`
                      : `Donations below CHF ${donationsMin} are not deductible for federal tax.`}
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-slate-600 font-medium">
                  {isGerman ? 'Schuldzinsen (Privatkredit, ohne Leasing)' : 'Debt Interest Paid (Loans, excluding leasing)'}
                  <DeductionSavingsHint amount={savingsByDed.interest_expenses} isGerman={isGerman} />
                </label>
                <Input
                  type="number"
                  value={dedData.debt_interest || liabData.debt_interest || ''}
                  onChange={(e) => updateSectionField('deductions_data', 'debt_interest', Math.trunc(Number(e.target.value) || 0))}
                  className="h-8 text-xs mt-1 rounded-lg"
                  placeholder="0.00"
                />
              </div>
              <div>
                <label className="text-slate-600 font-medium">
                  {isGerman ? 'Krankheits- & Unfallkosten (CHF)' : 'Medical & Dental Expenses (CHF)'}
                  <DeductionSavingsHint amount={savingsByDed.medical_expenses} isGerman={isGerman} />
                </label>
                <Input
                  type="number"
                  value={dedData.medical_expenses || ''}
                  min={0}
                  step={1}
                  onChange={(e) => updateSectionField('deductions_data', 'medical_expenses', Math.max(0, Math.trunc(Number(e.target.value) || 0)))}
                  className="h-8 text-xs mt-1 rounded-lg"
                  placeholder="0.00"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {([
                ['alimony_paid','Bezahlter Ehegattenunterhalt (CHF)','Spousal maintenance paid (CHF)'],
                ['kid_alimony_paid','Bezahlter Unterhalt für minderjährige Kinder (CHF)','Minor child maintenance paid (CHF)'],
                ['depot_fees','Kosten der Vermögensverwaltung (CHF)','Wealth management expenses (CHF)'],
                ['handicap_costs','Behinderungsbedingte Kosten (CHF)','Disability expenses (CHF)'],
              ] as const).map(([key,de,en]) => (
                <label key={key} className="grid gap-1">{isGerman ? de : en}
                  <Input type="number" min={0} step={1} value={dedData[key] ?? ''} onChange={e=>updateSectionField('deductions_data',key,Math.max(0,Math.trunc(Number(e.target.value)||0)))} />
                </label>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* ── 3. Wertschriften- und Guthabenverzeichnis mit Verrechnungsantrag ── */}
      <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs overflow-hidden">
        <CardHeader className="bg-slate-50/70 border-b pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <CardTitle className="text-sm sm:text-base font-bold text-slate-900 flex items-center gap-2">
              <Coins className="h-4 w-4 text-[#1E7B52]" />
              <span>
                {isGerman
                  ? 'Wertschriften- und Guthabenverzeichnis'
                  : 'Securities and Bank Accounts Register'}
              </span>
            </CardTitle>
            <CardDescription className="text-xs text-slate-500 mt-0.5">
              {isGerman
                ? 'Bankkonten, Aktien und Fonds per 31.12. inkl. Verrechnungssteuer-Rückerstattung.'
                : 'Bank accounts, stocks, and funds as of Dec 31st with withholding tax reclaim.'}
            </CardDescription>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={addSecurity}
            className="text-xs font-semibold text-slate-700 hover:text-[#1E7B52] flex items-center gap-1.5 h-8 rounded-xl"
          >
            <Plus className="h-3.5 w-3.5 text-[#1E7B52]" />
            {isGerman ? 'Position hinzufügen' : 'Add line item'}
          </Button>
        </CardHeader>

        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b bg-slate-100/70 text-slate-600 font-bold">
                  <th className="text-left py-2.5 px-4 min-w-[200px]">
                    {isGerman ? 'Bezeichnung / Bank / IBAN' : 'Description / Bank / IBAN'}
                  </th>
                  <th className="text-right py-2.5 px-3 min-w-[130px]">
                    {isGerman ? 'Steuerwert 31.12. (CHF)' : 'Taxable Value 31.12. (CHF)'}
                  </th>
                  <th className="text-right py-2.5 px-3 min-w-[130px]">
                    {isGerman ? 'Ertrag mit VSt (CHF)' : 'Yield with WHT (CHF)'}
                  </th>
                  <th className="text-right py-2.5 px-3 min-w-[130px]">
                    {isGerman ? 'Ertrag ohne VSt (CHF)' : 'Yield without WHT (CHF)'}
                  </th>
                  <th className="text-center py-2.5 px-2 w-10"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {securitiesList.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400 italic">
                      {isGerman
                        ? 'Noch keine Konten oder Wertschriften erfasst. Klicke auf «Position hinzufügen», um Bankkonten oder Aktien manuell einzutragen.'
                        : 'No accounts or securities registered yet. Click "Add line item" to add bank accounts or shares manually.'}
                    </td>
                  </tr>
                ) : (
                  securitiesList.map((pos, idx) => (
                    <tr key={idx} className="hover:bg-slate-50/50">
                      <td className="py-2 px-4">
                        <Input
                          value={pos.name || ''}
                          onChange={(e) => updateSecurity(idx, 'name', e.target.value)}
                          placeholder={isGerman ? 'z. B. Sparkonto UBS oder Nestlé N' : 'e.g. UBS Savings or Nestlé Shares'}
                          className="h-7 text-xs font-medium rounded-lg"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <Input
                          type="number"
                          value={securityTaxValue(pos)}
                          onChange={(e) => updateSecurity(idx, 'tax_value', Math.trunc(Number(e.target.value) || 0))}
                          placeholder="0.00"
                          className="h-7 text-xs text-right font-mono rounded-lg"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <Input
                          type="number"
                          value={pos.gross_revenue_with_tax ?? pos.mit ?? ''}
                          onChange={(e) => updateSecurity(idx, 'gross_revenue_with_tax', Math.trunc(Number(e.target.value) || 0))}
                          placeholder="0.00"
                          className="h-7 text-xs text-right font-mono rounded-lg"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <Input
                          type="number"
                          value={pos.gross_revenue_without_tax ?? pos.ohne ?? ''}
                          onChange={(e) => updateSecurity(idx, 'gross_revenue_without_tax', Math.trunc(Number(e.target.value) || 0))}
                          placeholder="0.00"
                          className="h-7 text-xs text-right font-mono rounded-lg"
                        />
                      </td>
                      <td className="py-2 px-2 text-center">
                        <button
                          type="button"
                          onClick={() => removeSecurity(idx)}
                          className="text-slate-400 hover:text-red-600 transition-colors p-1 cursor-pointer"
                          title={isGerman ? 'Position löschen' : 'Delete line item'}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* ── 4. Weitere steuerbare Vermögenswerte ── */}
      <Card className="border-[#ECE8DF] bg-white rounded-2xl shadow-xs">
        <CardHeader className="bg-slate-50/70 border-b pb-3">
          <CardTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Coins className="h-4 w-4 text-[#1E7B52]" />
            <span>{isGerman ? 'Weitere steuerbare Vermögenswerte' : 'Other taxable assets'}</span>
          </CardTitle>
          <CardDescription className="text-xs text-slate-500">
            {isGerman ? 'Nur Werte per 31. Dezember eintragen, die noch nicht im Wertschriftenverzeichnis stehen.' : 'Enter only 31 December values not already included in the securities register.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="text-slate-700 font-semibold block mb-1">{isGerman ? 'Bargeld (CHF)' : 'Cash (CHF)'}</label>
            <Input type="number" value={wData.cash_value || wData.cash || ''} onChange={e => updateSectionField('wealth_data', 'cash_value', Math.trunc(Number(e.target.value) || 0))} className="h-8 text-xs rounded-lg" placeholder="0.00" />
          </div>
          <div>
            <label className="text-slate-700 font-semibold block mb-1">{isGerman ? 'Gold / Edelmetalle (CHF)' : 'Gold / precious metals (CHF)'}</label>
            <Input type="number" value={wData.gold_value || ''} onChange={e => updateSectionField('wealth_data', 'gold_value', Math.trunc(Number(e.target.value) || 0))} className="h-8 text-xs rounded-lg" placeholder="0.00" />
          </div>
          <div>
            <label className="text-slate-700 font-semibold block mb-1">{isGerman ? 'Rückkaufswert Lebensversicherung (CHF)' : 'Life-insurance surrender value (CHF)'}</label>
            <Input type="number" value={wData.life_insurance_value || ''} onChange={e => updateSectionField('wealth_data', 'life_insurance_value', Math.trunc(Number(e.target.value) || 0))} className="h-8 text-xs rounded-lg" placeholder="0.00" />
          </div>
          <div>
            <label className="text-slate-700 font-semibold block mb-1">{isGerman ? 'Eigenes Auto (kein Leasing), Steuerwert CHF' : 'Owned car (not leased), taxable value CHF'}</label>
            <Input type="number" value={(wData.vehicles || [])[0]?.value || ''} onChange={e => updateSectionField('wealth_data', 'vehicles', [{ vehicle_type: 'car', value: Math.trunc(Number(e.target.value) || 0) }])} className="h-8 text-xs rounded-lg" placeholder="0.00" />
          </div>
          <div>
            <label className="text-slate-700 font-semibold block mb-1">{isGerman ? 'Erbschaft / Schenkung, am Jahresende noch vorhandener Wert (CHF)' : 'Inheritance / gift value still held at year end (CHF)'}</label>
            <Input type="number" value={wData.inheritance_gift_value || ''} onChange={e => updateSectionField('wealth_data', 'inheritance_gift_value', Math.trunc(Number(e.target.value) || 0))} className="h-8 text-xs rounded-lg" placeholder="0.00" />
            {cantonCode === 'ZH' && (
              <label className="mt-2 block text-xs">
                {isGerman ? 'Im Steuerjahr erhaltene Erbschaften und Schenkungen (Ziffer 50, CHF)' : 'Inheritance and gifts received during the tax year (item 50, CHF)'}
                <Input type="number" min={0} value={wData.inheritance_gift_received || ''} onChange={e => updateSectionField('wealth_data', 'inheritance_gift_received', Number(e.target.value))} />
              </label>
            )}
          </div>
          <p className="text-[11px] text-slate-500 self-end">{isGerman ? 'Krypto bitte als eigene Position im Wertschriftenverzeichnis erfassen.' : 'Please add crypto as its own line in the securities register.'}</p>
        </CardContent>
      </Card>
    </div>
  );
}

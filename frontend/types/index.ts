/**
 * TypeScript types for SunTax platform, aligned with backend Pydantic schemas.
 */

// ─── Enums ───────────────────────────────────────────────────────────────────

export enum DocumentType {
  SALARY_CERTIFICATE = 'salary_certificate',
  SALARY_STATEMENT = 'salary_certificate',
  BANK_STATEMENT = 'bank_statement',
  SECURITIES_STATEMENT = 'securities_statement',
  PILLAR3A = 'pillar3a',
  INSURANCE = 'insurance',
  INSURANCE_CERTIFICATE = 'insurance',
  MORTGAGE = 'mortgage',
  MORTGAGE_STATEMENT = 'mortgage',
  DONATION = 'donation',
  CHARITABLE_DONATION = 'donation',
  MEDICAL = 'medical',
  MEDICAL_EXPENSES = 'medical',
  COMMUTING = 'commuting',
  EDUCATION = 'education',
  CHILDCARE = 'childcare',
  PROPERTY = 'property',
  REAL_ESTATE_DOCUMENT = 'property',
  SELF_EMPLOYMENT = 'self_employment',
  BUSINESS_INCOME = 'self_employment',
  FOREIGN_INCOME = 'foreign_income',
  PREVIOUS_TAX_RETURN = 'previous_tax_return',
  TAX_ASSESSMENT = 'tax_assessment',
  PENSION_STATEMENT = 'pension_statement',
  DIVIDEND_STATEMENT = 'dividend_statement',
  INTEREST_STATEMENT = 'interest_statement',
  RENTAL_INCOME = 'rental_income',
  OTHER = 'other',
}

export const DOCUMENT_CATEGORIES = [
  { value: 'salary_certificate', label: 'Salary Certificate' },
  { value: 'qualified_participation_form', label: 'Qualified Participation Form (345)' },
  { value: 'capital_payment_certificate', label: 'Pension Capital Payment Certificate' },
  { value: 'bank_statement', label: 'Bank Statement' },
  { value: 'securities_statement', label: 'Securities Statement' },
  { value: 'pillar3a', label: 'Pillar 3a Certificate' },
  { value: 'insurance', label: 'Insurance Policy' },
  { value: 'mortgage', label: 'Mortgage Statement' },
  { value: 'donation', label: 'Donation Receipt' },
  { value: 'medical', label: 'Medical Expenses' },
  { value: 'commuting', label: 'Commuting / Travel' },
  { value: 'education', label: 'Continuing Education' },
  { value: 'childcare', label: 'Childcare Costs' },
  { value: 'property', label: 'Real Estate / Property' },
  { value: 'self_employment', label: 'Self-Employment' },
  { value: 'foreign_income', label: 'Foreign Income' },
  { value: 'previous_tax_return', label: 'Previous Tax Return' },
  { value: 'tax_assessment', label: 'Tax Assessment' },
  { value: 'other', label: 'Other Document' },
] as const;

export enum ProcessingStatus {
  QUEUED = 'queued',
  PENDING = 'pending',
  PROCESSING = 'processing',
  NEEDS_REVIEW = 'needs_review',
  COMPLETED = 'completed',
  FAILED = 'failed',
  MANUAL_REVIEW = 'manual_review',
}

export enum TaxReturnStatus {
  DRAFT = 'draft',
  DOCUMENTS_UPLOADED = 'documents_uploaded',
  PROCESSING = 'processing',
  QUESTIONS_PENDING = 'questions_pending',
  CALCULATING = 'calculating',
  REVIEW = 'review',
  COMPLETED = 'completed',
  CONFIRMED = 'confirmed',
  DOSSIER_READY = 'dossier_ready',
  READY_FOR_DOWNLOAD = 'ready_for_download',
  READY_FOR_POSTAL_FILING = 'ready_for_postal_filing',
  SUBMITTED = 'submitted',
  ACCEPTED = 'accepted',
  ERROR = 'error',
}

export enum ConfidenceLevel {
  HIGH = 'high',
  MEDIUM = 'medium',
  LOW = 'low',
  UNCERTAIN = 'uncertain',
}

// ─── Core Entities ────────────────────────────────────────────────────────────

export interface User {
  id: string;
  email: string;
  full_name: string;
  is_active: boolean;
  is_verified: boolean;
  is_admin: boolean;
  totp_enabled?: boolean;
  created_at: string;
  updated_at: string;
}

export interface Canton {
  code: string;         // e.g. 'ZH', 'BE', 'GE'
  name: string;
  name_de: string;      // German name
  name_fr: string;      // French name
  name_it: string;      // Italian name
  name_en: string;      // English name
  supported: boolean;
}

export interface Municipality {
  code: string;
  id: number;
  name: string;
  canton_code: string;
  bfs_number: number;   // Swiss Federal Statistical Office number
  tax_multiplier?: number;
}

export interface TaxReturn {
  id: string;
  user_id: string;
  canton_code: string;
  municipality_id: number;
  municipality_code?: string;
  municipality_name?: string;
  tax_year: number;
  status: TaxReturnStatus;
  payment_status?: string;
  payment_method?: string;
  payment_amount?: number;
  paid_at?: string;
  partner2_email?: string;
  partner2_phone?: string;
  partner2_confirmation_token?: string;
  partner2_confirmed_at?: string;
  partner2_confirmed_name?: string;
  created_at: string;
  updated_at: string;
  submitted_at?: string;
  confirmed_at?: string;
  completion_percentage: number;
}

// ─── Documents ────────────────────────────────────────────────────────────────

export interface Document {
  id: string;
  tax_return_id: string;
  user_id: string;
  original_filename: string;
  file_size_bytes: number;
  mime_type: string;
  document_type: DocumentType | null;
  processing_status: string;
  classification_confidence: number | null;
  is_duplicate_suspect: boolean;
  extracted_data: Record<string, unknown> | null;
  extraction_confidence?: Record<string, unknown> | null;
  uploaded_at: string;
  processed_at?: string | null;
  download_url?: string;
}

export interface DocumentUploadResponse {
  document: Document;
  task_id: string;
}

// ─── Tax Profile Data ─────────────────────────────────────────────────────────

export interface ExtractedField<T = string | number | boolean | null> {
  value: T;
  confidence: ConfidenceLevel;
  source_document_id?: string;
  source_document_name?: string;
  is_manually_entered: boolean;
  has_conflict: boolean;
  conflict_values?: Array<{ value: T; document_id: string; document_name: string }>;
}

export interface PersonalData {
  first_name: ExtractedField<string>;
  last_name: ExtractedField<string>;
  date_of_birth: ExtractedField<string>;
  ahv_number: ExtractedField<string>;    // Swiss social security number
  civil_status: ExtractedField<string>;  // single, married, divorced, widowed
  address_street: ExtractedField<string>;
  address_zip: ExtractedField<string>;
  address_city: ExtractedField<string>;
  nationality: ExtractedField<string>;
  permit_type: ExtractedField<string | null>;  // B, C, L, etc.
  profession: ExtractedField<string>;
  employer_name: ExtractedField<string>;
  denomination: ExtractedField<string | null>;  // for church tax
}

export interface IncomeData {
  gross_salary: ExtractedField<number>;
  net_salary: ExtractedField<number>;
  bonus: ExtractedField<number>;
  overtime_pay: ExtractedField<number>;
  self_employment_income: ExtractedField<number>;
  rental_income: ExtractedField<number>;
  dividend_income: ExtractedField<number>;
  interest_income: ExtractedField<number>;
  pension_income: ExtractedField<number>;
  other_income: ExtractedField<number>;
  total_income: ExtractedField<number>;
}

export interface SecurityPosition {
  isin: string;
  name: string;
  quantity: number;
  price_chf: number;
  total_value_chf: number;
  dividend_chf: number;
  currency: string;
}

export interface RealEstateProperty {
  address: string;
  canton: string;
  municipality: string;
  official_value: number;
  rental_value: number;         // Eigenmietwert
  net_rental_income: number;
  mortgage_debt: number;
  is_primary_residence: boolean;
  ownership_percentage: number;
}

export interface WealthData {
  bank_accounts: ExtractedField<number>;
  securities_value: ExtractedField<number>;
  securities_positions: SecurityPosition[];
  real_estate_value: ExtractedField<number>;
  real_estate_properties: RealEstateProperty[];
  vehicle_value: ExtractedField<number>;
  life_insurance_value: ExtractedField<number>;
  pension_pillar3a: ExtractedField<number>;
  other_assets: ExtractedField<number>;
  total_assets: ExtractedField<number>;
  total_debts: ExtractedField<number>;
  net_wealth: ExtractedField<number>;
}

export interface DeductionsData {
  // Standard deductions
  professional_expenses: ExtractedField<number>;
  commute_costs: ExtractedField<number>;
  meal_allowance: ExtractedField<number>;
  other_professional_expenses: ExtractedField<number>;
  // Insurance premiums
  health_insurance_premiums: ExtractedField<number>;
  accident_insurance_premiums: ExtractedField<number>;
  // Pillar 3a contributions
  pillar3a_contributions: ExtractedField<number>;
  // Pillar 2 contributions
  pillar2_contributions: ExtractedField<number>;
  // Debt interest
  debt_interest: ExtractedField<number>;
  // Charitable donations
  donations: ExtractedField<number>;
  // Medical expenses (above deductible)
  medical_expenses: ExtractedField<number>;
  // Childcare / alimony
  childcare_costs: ExtractedField<number>;
  alimony_paid: ExtractedField<number>;
  // Other
  other_deductions: ExtractedField<number>;
  total_deductions: ExtractedField<number>;
  [key: string]: any;
}

export interface TaxProfile {
  id: string;
  tax_return_id: string;
  personal_data: Partial<PersonalData> | Record<string, any>;
  income_data: Partial<IncomeData> | Record<string, any>;
  wealth_data: Partial<WealthData> | Record<string, any>;
  deductions_data: Partial<DeductionsData> | Record<string, any>;
  liabilities_data?: Record<string, unknown> | null;
  tax_questions?: TaxQuestion[] | null;
  tax_flags?: TaxFlag[] | null;
  completeness_score?: number | null;
  notes?: string | null;
  is_complete?: boolean;
  completion_percentage?: number;
  updated_at: string;
  // Aliases support profile payloads created by earlier processing versions.
  questions?: TaxQuestion[];
  flags?: TaxFlag[];
  income?: Record<string, unknown>;
  wealth?: Record<string, unknown>;
  deductions?: Record<string, unknown>;
  liabilities?: Record<string, unknown>;
  securities?: Array<Record<string, unknown>>;
}

// ─── Questions ────────────────────────────────────────────────────────────────

export enum QuestionCategory {
  PERSONAL = 'personal',
  INCOME = 'income',
  WEALTH = 'wealth',
  DEDUCTIONS = 'deductions',
  LIABILITIES = 'liabilities',
  SPECIAL = 'special',
}

export interface TaxQuestion {
  id: string;
  tax_return_id: string;
  category: QuestionCategory;
  question_text: string;
  question_text_de: string;
  field_key: string;
  answer: string | null;
  answer_type: 'text' | 'number' | 'boolean' | 'date' | 'select';
  options?: string[];  // For select type
  is_required: boolean;
  is_answered: boolean;
  help_text?: string;
  created_at: string;
}

export interface TaxFlag {
  id: string;
  tax_return_id: string;
  flag_type: 'warning' | 'error' | 'info' | 'suggestion';
  title: string;
  description: string;
  field_key?: string;
  is_resolved: boolean;
  created_at: string;
}

// ─── Tax Calculation ──────────────────────────────────────────────────────────

export interface TaxBracket {
  taxable_income_from: number;
  taxable_income_to: number | null;
  rate_percent: number;
  tax_amount: number;
}

export interface TaxComponent {
  label: string;
  taxable_amount: number;
  rate_applied: number;
  tax_amount: number;
  deductions_applied: number;
  brackets?: TaxBracket[];
  legal_basis?: string;
}

export interface TaxCalculation {
  id: string;
  tax_return_id: string;
  tax_year: number;
  canton_code: string;
  municipality_id: number;

  // Input figures
  gross_income: number;
  total_deductions: number;
  taxable_income: number;
  total_wealth: number;
  total_debts: number;
  taxable_wealth: number;

  // Federal tax (Direkte Bundessteuer)
  federal_income_tax: number;
  federal_tax_components: TaxComponent[];

  // Cantonal tax (Kantonssteuer)
  cantonal_income_tax: number;
  cantonal_wealth_tax: number;
  cantonal_tax_components: TaxComponent[];
  cantonal_multiplier: number;

  // Municipal tax (Gemeindesteuer)
  municipal_income_tax: number;
  municipal_wealth_tax: number;
  municipal_multiplier: number;

  // Church tax (Kirchensteuer)
  church_tax: number | null;

  // Total
  total_tax: number;
  effective_tax_rate: number;

  calculation_date: string;
  is_estimate: boolean;
  flags: TaxFlag[];
}

// ─── API Request/Response ─────────────────────────────────────────────────────

export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  access_token: string;
  refresh_token: string;
  token_type?: string;
  expires_in?: number;
  user?: User;
  two_factor_required?: boolean;
  two_factor_enrollment_required?: boolean;
  temp_token?: string;
  two_factor_setup_secret?: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
  full_name: string;
  terms_accepted?: boolean;
}

export interface TaxReturnCreateRequest {
  canton_code: string;
  municipality_code?: string;
  municipality_name?: string;
  tax_year: number;
}

export interface ProfileUpdateRequest {
  full_name?: string;
  email?: string;
}

export interface PasswordChangeRequest {
  current_password: string;
  new_password: string;
}

export interface ApiError {
  detail: string;
  code?: string;
  field?: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  size: number;
  pages: number;
}

// ─── WebSocket Messages ───────────────────────────────────────────────────────

export type WSMessageType =
  | 'document_processing_started'
  | 'document_processing_progress'
  | 'document_processing_completed'
  | 'document_processing_failed'
  | 'tax_profile_updated'
  | 'question_generated'
  | 'calculation_completed'
  | 'status_changed'
  | 'ai_message'
  | 'ai_message_chunk'
  | 'ai_message_done'
  | 'error';

export interface WSMessage {
  type: WSMessageType;
  payload: Record<string, unknown>;
  timestamp: string;
}

export interface DocumentProgressPayload {
  document_id: string;
  progress: number;
  stage: string;
  message?: string;
}

export interface AIMessagePayload {
  message_id: string;
  content: string;
  is_final: boolean;
}

// ─── AI Tax Guide & Submission ───────────────────────────────────────────────

export interface ChecklistItem {
  id: string;
  title: string;
  description: string;
  status: 'completed' | 'in_progress' | 'pending' | 'action_needed';
  category: string;
  action_tab: string;
}

export interface DeductionOpportunity {
  title: string;
  max_amount_chf: number | null;
  estimated_saving_chf: number | null;
  description: string;
  status: 'claimed' | 'available' | 'optimized';
}

export interface AiTaxGuideResponse {
  tax_return_id: string;
  canton_code: string;
  canton_name: string;
  tax_year: number;
  readiness_score: number;
  current_phase: 'documents' | 'deductions' | 'questions' | 'calculation' | 'submission' | 'completed';
  phase_title: string;
  next_recommended_action: string;
  next_tab: string;
  ai_summary: string;
  checklist: ChecklistItem[];
  deduction_opportunities: DeductionOpportunity[];
  official_submission_instructions: string;
  is_ready_to_submit: boolean;
}

// ─── Document Review & Retry ──────────────────────────────────────────────────

export interface FieldReviewItem {
  field_name: string;
  value: any;
  status: 'needs_review' | 'approved' | 'rejected' | 'edited';
  confidence?: number | null;
  source_document_id?: string;
  source_document_name?: string;
}

export interface DocumentReviewRequest {
  document_type?: string;
  fields?: Record<string, any>;
  field_statuses?: Record<string, string>;
  apply_to_profile?: boolean;
}

export interface DocumentRetryResponse {
  id: string;
  processing_status: string;
  message: string;
}

// ─── Tax Opportunities ────────────────────────────────────────────────────────

export interface TaxOpportunity {
  id: string;
  area: string;
  title: string;
  description: string;
  current_amount_chf: number;
  max_allowed_chf: number | null;
  estimated_tax_saving_chf: number;
  missing_action: string;
  status: 'available' | 'incomplete' | 'applied';
  is_estimate: boolean;
  legal_reference?: string;
}

import axios, {
  type AxiosInstance,
  type AxiosRequestConfig,
  type InternalAxiosRequestConfig,
} from 'axios';
import {
  getAccessToken,
  getRefreshToken,
  setTokens,
  clearTokens,
  setCurrentUser,
} from '@/lib/auth';
import type {
  LoginRequest,
  LoginResponse,
  RegisterRequest,
  User,
  TaxReturn,
  TaxReturnCreateRequest,
  Document as TaxDocument,
  TaxProfile,
  TaxCalculation,
  TaxQuestion,
  Canton,
  Municipality,
  ProfileUpdateRequest,
  PasswordChangeRequest,
  DocumentUploadResponse,
  PaginatedResponse,
  AiTaxGuideResponse,
  DocumentReviewRequest,
  DocumentRetryResponse,
  TaxOpportunity,
} from '@/types';

// ─── Axios Instance ───────────────────────────────────────────────────────────

const BASE_URL =
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000/api/v1';

const apiClient: AxiosInstance = axios.create({
  baseURL: BASE_URL,
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
  timeout: 30_000,
});

// ─── Request Interceptor ──────────────────────────────────────────────────────

apiClient.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    const token = getAccessToken();
    if (config.method === 'get') config.timeout = Math.max(config.timeout ?? 0, 90_000);
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error),
);

// ─── Response Interceptor (401 → refresh → retry) ────────────────────────────

let isRefreshing = false;
let failedQueue: Array<{
  resolve: (value: string) => void;
  reject: (error: unknown) => void;
}> = [];

function processQueue(error: unknown, token: string | null = null): void {
  failedQueue.forEach(({ resolve, reject }) => {
    if (error) {
      reject(error);
    } else if (token) {
      resolve(token);
    }
  });
  failedQueue = [];
}

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config as AxiosRequestConfig & {
      _retry?: boolean;
      _retriedRead?: boolean;
    };

    if (!originalRequest || axios.isCancel(error)) return Promise.reject(error);
    const transient = !error.response || [502, 503, 504].includes(error.response.status);
    if (transient && originalRequest.method === 'get' && !originalRequest._retriedRead) {
      originalRequest._retriedRead = true;
      await new Promise(resolve => setTimeout(resolve, 1000));
      return apiClient(originalRequest);
    }

    const isSignInRequest = originalRequest?.url?.startsWith('/auth/login');
    if (error.response?.status === 401 && !isSignInRequest && !originalRequest._retry) {
      // A parallel request can return its 401 after the first refresh finished.
      const currentToken = getAccessToken();
      if (currentToken && originalRequest.headers?.Authorization !== 'Bearer ' + currentToken) {
        originalRequest._retry = true;
        return apiClient(originalRequest);
      }
      originalRequest._retry = true;
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        }).then((token) => {
          if (originalRequest.headers) {
            originalRequest.headers['Authorization'] = `Bearer ${token}`;
          }
          return apiClient(originalRequest);
        });
      }

      isRefreshing = true;

      const refreshToken = getRefreshToken();

      if (!refreshToken) {
        clearTokens();
        processQueue(error);
        isRefreshing = false;
        if (typeof window !== 'undefined') {
          window.location.href = '/login';
        }
        return Promise.reject(error);
      }

      try {
        const response = await axios.post<{ access_token: string; refresh_token: string }>(
          `${BASE_URL}/auth/refresh`,
          { refresh_token: refreshToken },
          { timeout: 90_000 },
        );
        const { access_token, refresh_token } = response.data;
        setTokens(access_token, refresh_token);
        processQueue(null, access_token);

        if (originalRequest.headers) {
          originalRequest.headers['Authorization'] = `Bearer ${access_token}`;
        }
        return apiClient(originalRequest);
      } catch (refreshError) {
        processQueue(refreshError);
        if (axios.isAxiosError(refreshError) && [400, 401, 403, 422].includes(refreshError.response?.status ?? 0)) {
          clearTokens();
          if (typeof window !== 'undefined') window.location.replace('/login');
        }
        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
      }
    }

    return Promise.reject(error);
  },
);

// ─── Auth API ─────────────────────────────────────────────────────────────────

export const authApi = {
  /**
   * Authenticates the user and stores tokens.
   */
  async login(data: LoginRequest): Promise<LoginResponse> {
    const response = await apiClient.post<LoginResponse>('/auth/login', data, { timeout: 120_000 });
    if (response.data.two_factor_required || response.data.two_factor_enrollment_required) {
      return response.data;
    }
    const { access_token, refresh_token } = response.data;
    if (access_token && refresh_token) {
      setTokens(access_token, refresh_token);
      const userResponse = await apiClient.get<User>('/auth/me');
      setCurrentUser(userResponse.data);
      return { ...response.data, user: userResponse.data };
    }
    return response.data;
  },

  /**
   * Registers a new user account.
   */
  async register(data: RegisterRequest): Promise<{ message: string }> {
    const response = await apiClient.post<{ message: string }>('/auth/register', data);
    return response.data;
  },

  /**
   * Logs out the user and clears tokens.
   */
  async logout(): Promise<void> {
    try {
      await apiClient.post('/auth/logout');
    } finally {
      clearTokens();
    }
  },

  /**
   * Refreshes the access token using the refresh token.
   */
  async refreshToken(refreshToken: string): Promise<{ access_token: string; refresh_token: string }> {
    const response = await apiClient.post<{ access_token: string; refresh_token: string }>(
      '/auth/refresh',
      { refresh_token: refreshToken },
    );
    return response.data;
  },

  /**
   * Returns the currently authenticated user.
   */
  async getMe(): Promise<User> {
    const response = await apiClient.get<User>('/auth/me');
    setCurrentUser(response.data);
    return response.data;
  },

  /**
   * Sends a password reset email.
   */
  async forgotPassword(email: string): Promise<{ message: string }> {
    const response = await apiClient.post<{ message: string }>('/auth/forgot-password', { email });
    return response.data;
  },

  /**
   * Resets the password with a token from email.
   */
  async resetPassword(token: string, password: string): Promise<{ message: string }> {
    const response = await apiClient.post<{ message: string }>('/auth/reset-password', {
      token,
      password,
    });
    return response.data;
  },

  /**
   * Verifies the user's email with a token from the verification link.
   */
  async verifyEmail(token: string): Promise<{ message: string }> {
    const response = await apiClient.post<{ message: string }>('/auth/verify-email', { token });
    return response.data;
  },

  /**
   * Submit 2FA challenge code to finalize login.
   */
  async login2fa(temp_token: string, code: string): Promise<LoginResponse> {
    const response = await apiClient.post<LoginResponse>('/auth/login/2fa', { temp_token, code }, { timeout: 120_000 });
    if (response.data.access_token && response.data.refresh_token) {
      setTokens(response.data.access_token, response.data.refresh_token);
      const userResponse = await apiClient.get<User>('/auth/me');
      setCurrentUser(userResponse.data);
      return { ...response.data, user: userResponse.data };
    }
    return response.data;
  },

  /**
   * Initiates Two-Factor Authentication setup.
   */
  async setup2fa(): Promise<{ secret: string; provisioning_uri: string }> {
    const response = await apiClient.post<{ secret: string; provisioning_uri: string }>('/auth/2fa/setup');
    return response.data;
  },

  /**
   * Verifies TOTP code and activates Two-Factor Authentication.
   */
  async verify2fa(code: string): Promise<{ message: string }> {
    const response = await apiClient.post<{ message: string }>('/auth/2fa/verify', { code });
    return response.data;
  },

  /**
   * Disables Two-Factor Authentication.
   */
  async disable2fa(password: string): Promise<{ message: string }> {
    const response = await apiClient.post<{ message: string }>('/auth/2fa/disable', { password });
    return response.data;
  },

  /**
   * Fetches user security and FDPIC compliance status.
   */
  async getSecurityStatus(): Promise<{
    two_factor_enabled: boolean;
    account_locked: boolean;
    failed_login_attempts: number;
    token_lifetime_minutes: number;
    encryption_standard: string;
    data_protection_act: string;
  }> {
    const response = await apiClient.get('/auth/security-status');
    return response.data;
  },

  /**
   * Updates the current user's profile.
   */
  async updateProfile(data: ProfileUpdateRequest): Promise<User> {
    const response = await apiClient.patch<User>('/auth/me', data);
    setCurrentUser(response.data);
    return response.data;
  },

  /**
   * Changes the user's password.
   */
  async changePassword(data: PasswordChangeRequest): Promise<{ message: string }> {
    const response = await apiClient.post<{ message: string }>('/auth/change-password', data);
    return response.data;
  },

  /**
   * Permanently deletes the user's account.
   */
  async deleteAccount(password: string): Promise<void> {
    await apiClient.delete('/auth/me', { data: { password } });
    clearTokens();
  },

  /**
   * Requests a data export (GDPR).
   */
  async exportData(): Promise<Blob> {
    const response = await apiClient.get('/auth/me/export', {
      responseType: 'blob',
    });
    return response.data;
  },
};

// ─── Tax Returns API ──────────────────────────────────────────────────────────

export const taxReturnsApi = {
  /**
   * Lists all tax returns for the current user.
   */
  async list(params?: { page?: number; page_size?: number }): Promise<PaginatedResponse<TaxReturn>> {
    const response = await apiClient.get<PaginatedResponse<TaxReturn>>('/tax-returns', {
      params,
    });
    return response.data;
  },

  /**
   * Creates a new tax return.
   */
  async create(data: TaxReturnCreateRequest): Promise<TaxReturn> {
    const response = await apiClient.post<TaxReturn>('/tax-returns', data);
    return response.data;
  },

  /**
   * Gets a single tax return by ID.
   */
  async get(id: string): Promise<TaxReturn> {
    const response = await apiClient.get<TaxReturn>(`/tax-returns/${id}`);
    return response.data;
  },

  /**
   * Deletes a tax return by ID.
   */
  async delete(id: string): Promise<void> {
    await apiClient.delete(`/tax-returns/${id}`);
  },

  /**
   * Confirms the tax return draft.
   */
  async confirm(id: string, confirmationText?: string, two_factor_code?: string): Promise<{ message: string; status: string }> {
    const response = await apiClient.post<{ message: string; status: string }>(
      `/tax-returns/${id}/confirm`,
      {
        confirmation_text: confirmationText || "I have reviewed my tax return and confirm that all information provided is complete and accurate. I accept full responsibility for the information submitted.",
        confirmed: true,
        two_factor_code,
      },
    );
    return response.data;
  },

  /**
   * Submits a tax return draft confirmation.
   */
  async submit(id: string): Promise<TaxReturn> {
    const res = await this.confirm(id);
    return this.get(id);
  },

  /**
   * Applies approved document data to the tax profile.
   */
  async applyAllDocuments(taxReturnId: string): Promise<{ message: string; applied_fields: string[] }> {
    const response = await apiClient.post<{ message: string; applied_fields: string[] }>(
      `/tax-returns/${taxReturnId}/apply-documents`,
    );
    return response.data;
  },

  /**
   * Gets rule-based tax deduction opportunities.
   */
  async getOpportunities(taxReturnId: string): Promise<TaxOpportunity[]> {
    const response = await apiClient.get<TaxOpportunity[]>(
      `/tax-returns/${taxReturnId}/opportunities`,
    );
    return response.data;
  },

  /**
   * Creates a payment checkout session for the CHF 39 filing fee (TWINT or Card).
   * Includes automatic fallback to /payment/initiate if /payment/checkout is blocked by browser ad-blockers.
   */
  async createPaymentCheckout(taxReturnId: string, method: string = 'twint'): Promise<any> {
    try {
      const response = await apiClient.post(`/tax-returns/${taxReturnId}/payment/checkout`, { method });
      return response.data;
    } catch (err: any) {
      if (!err.response || err.message?.includes('Network Error')) {
        const fallback = await apiClient.post(`/tax-returns/${taxReturnId}/payment/initiate`, { method });
        return fallback.data;
      }
      throw err;
    }
  },

  /**
   * Simulates provider confirmation strictly in sandbox/dev environments.
   */
  async simulateSandboxPayment(taxReturnId: string, method: string = 'twint'): Promise<any> {
    const response = await apiClient.post(`/tax-returns/${taxReturnId}/payment/sandbox-simulate`, { method });
    return response.data;
  },

  /**
   * Confirms payment of CHF 39 fee with payment provider verification.
   */
  async confirmPayment(
    taxReturnId: string,
    params: { method?: string; gateway_id?: string; transaction_id?: string } | string = 'twint'
  ): Promise<any> {
    const payload = typeof params === 'string' ? { method: params } : params;
    const response = await apiClient.post(`/tax-returns/${taxReturnId}/payment/confirm`, payload);
    return response.data;
  },

  /**
   * Gets payment status for tax return.
   */
  async getPaymentStatus(taxReturnId: string): Promise<{ payment_status: string; is_paid: boolean; sandbox_available: boolean; amount_chf: number }> {
    const response = await apiClient.get(`/tax-returns/${taxReturnId}/payment/status`);
    return response.data;
  },

  /**
   * Suggests default tax year, canton, and municipality.
   */
  async suggestDefaults(): Promise<{
    suggested_tax_year: number;
    suggested_canton: string;
    suggested_municipality_code: string;
    suggested_municipality_name: string;
    reason: string;
  }> {
    const response = await apiClient.get('/tax-returns/suggest-defaults');
    return response.data;
  },

  /**
   * Invite Partner 2 for personal confirmation (Art. 113 DBG).
   */
  async partner2Invite(id: string, data: { email: string; phone?: string }): Promise<any> {
    const response = await apiClient.post(`/tax-returns/${id}/partner2/invite`, data);
    return response.data;
  },

  /**
   * Check Partner 2 confirmation status.
   */
  async partner2Status(id: string): Promise<{
    tax_return_id: string;
    is_confirmed: boolean;
    confirmed_at: string | null;
    confirmed_name: string | null;
    partner2_email: string | null;
    token_expires_at: string | null;
    is_token_expired: boolean;
  }> {
    const response = await apiClient.get(`/tax-returns/${id}/partner2/status`);
    return response.data;
  },

  /**
   * Public endpoint to load return summary for Partner 2.
   */
  async getPartnerReturn(token: string): Promise<any> {
    const response = await apiClient.get(`/tax-returns/partner-confirm/${token}`);
    return response.data;
  },

  /**
   * Public endpoint for Partner 2 to confirm and sign.
   */
  async confirmPartnerReturn(token: string, data: { confirmed: boolean; full_name: string }): Promise<any> {
    const response = await apiClient.post(`/tax-returns/partner-confirm/${token}`, data);
    return response.data;
  },

  /**
   * Evaluate required vs keep_only receipts and missing personal details (Addendum 1 Section 4).
   */
  async getReceiptCheck(id: string): Promise<any> {
    const response = await apiClient.get(`/tax-returns/${id}/receipt-check`);
    return response.data;
  },

  /**
   * Get legal tax tips for tax return (Addendum 1 tax_tips_de.json).
   */
  async getTaxTips(id: string, lang: string = 'de'): Promise<any> {
    const response = await apiClient.get(`/tax-returns/${id}/tax-tips?lang=${encodeURIComponent(lang)}`);
    return response.data;
  },

  /**
   * Transmit / finalize eCH-0119 dossier via modular per-canton adapter (Addendum 1 Section 2).
   */
  async submitCanton(id: string, accessCode?: string): Promise<any> {
    const response = await apiClient.post(`/tax-returns/${id}/submit-canton`, {
      access_code: accessCode,
    });
    return response.data;
  },
};

// ─── Cantons API ──────────────────────────────────────────────────────────────

export const cantonsApi = {
  /**
   * Lists all supported Swiss cantons.
   */
  async list(): Promise<Canton[]> {
    const response = await apiClient.get<Canton[]>('/cantons');
    return response.data;
  },

  /**
   * Resolves a Swiss postal code (PLZ) to canton and BFS municipality code.
   */
  async lookupPlz(plz: string): Promise<{
    plz: string;
    canton?: string;
    default_canton: string;
    default_bfs: string;
    default_name: string;
    availability?: Record<string, string>;
    municipalities: Array<{ bfs: string; name: string; canton: string; availability?: Record<string, string> }>;
  }> {
    const response = await apiClient.get(`/cantons/plz/${plz}`);
    return response.data;
  },

  /**
   * Gets availability status ('available' vs 'coming_soon') from data config.
   */
  async getAvailability(cantonCode: string, taxYear: number = 2025): Promise<{
    canton_code: string;
    name: string;
    tax_year: number;
    availability: 'available' | 'coming_soon' | string;
    is_available: boolean;
    message: string;
  }> {
    const response = await apiClient.get(`/cantons/${cantonCode}/availability`, {
      params: { tax_year: taxYear },
    });
    return response.data;
  },

  /**
   * Subscribes user email to waitlist for a coming_soon canton.
   */
  async joinWaitlist(data: {
    email: string;
    canton_code: string;
    tax_year?: number;
    postal_code?: string;
  }): Promise<{ status: string; message: string; canton_code: string }> {
    const response = await apiClient.post('/waitlist', data);
    return response.data;
  },

  /**
   * Gets municipalities for a specific canton, optionally filtered by search term.
   */
  async getMunicipalities(
    cantonCode: string,
    search?: string,
  ): Promise<Municipality[]> {
    const response = await apiClient.get<Municipality[]>(
      `/cantons/${cantonCode}/municipalities`,
      { params: { search } },
    );
    return response.data;
  },
};

// ─── Documents API ────────────────────────────────────────────────────────────

export const documentsApi = {
  /**
   * Uploads a document file for a tax return.
   */
  async upload(
    taxReturnId: string,
    file: File,
    onProgress?: (progress: number) => void,
  ): Promise<DocumentUploadResponse> {
    const formData = new FormData();
    formData.append('files', file);

    const response = await apiClient.post<DocumentUploadResponse[]>(
      `/documents/upload`,
      formData,
      {
        headers: { 'Content-Type': 'multipart/form-data' },
        params: taxReturnId ? { tax_return_id: taxReturnId } : undefined,
        onUploadProgress: (progressEvent) => {
          if (onProgress && progressEvent.total) {
            const percent = Math.round(
              (progressEvent.loaded * 100) / progressEvent.total,
            );
            onProgress(percent);
          }
        },
      },
    );
    return response.data[0]!;
  },

  /**
   * Lists all documents for a tax return.
   */
  async list(taxReturnId?: string): Promise<TaxDocument[]> {
    const response = await apiClient.get<{ items: TaxDocument[] }>('/documents', {
      params: taxReturnId ? { tax_return_id: taxReturnId } : undefined,
    });
    return response.data.items;
  },

  async count(): Promise<number> {
    const response = await apiClient.get<{ total: number }>('/documents', { params: { page_size: 1 } });
    return response.data.total;
  },

  /**
   * Gets a single document by ID.
   */
  async get(documentId: string): Promise<TaxDocument> {
    const response = await apiClient.get<TaxDocument>(`/documents/${documentId}`);
    return response.data;
  },

  /**
   * Deletes a document by ID.
   */
  async delete(documentId: string): Promise<void> {
    await apiClient.delete(`/documents/${documentId}`);
  },

  async getFile(documentId: string): Promise<Blob> {
    const response = await apiClient.get<Blob>(`/documents/${documentId}/file`, {
      responseType: 'blob',
    });
    return response.data;
  },

  /**
   * Gets the processing status of a document.
   */
  async getStatus(documentId: string): Promise<{ status: string; progress: number; message?: string }> {
    const response = await apiClient.get<{ status: string; progress: number; message?: string }>(
      `/documents/${documentId}/status`,
    );
    return response.data;
  },

  /**
   * Retries OCR processing on a document.
   */
  async retry(documentId: string): Promise<DocumentRetryResponse> {
    const response = await apiClient.post<DocumentRetryResponse>(
      `/documents/${documentId}/retry`,
    );
    return response.data;
  },

  /**
   * Reviews and edits extracted fields for a document.
   */
  async review(
    documentId: string,
    payload: DocumentReviewRequest,
  ): Promise<TaxDocument> {
    const response = await apiClient.put<TaxDocument>(
      `/documents/${documentId}/review`,
      payload,
    );
    return response.data;
  },

  /**
   * Merges approved extracted data from this document into the tax profile.
   */
  async apply(documentId: string, taxReturnId?: string): Promise<{ message: string; applied_fields: string[] }> {
    const response = await apiClient.post<{ message: string; applied_fields: string[] }>(
      `/documents/${documentId}/apply`, undefined, { params: { tax_return_id: taxReturnId } },
    );
    return response.data;
  },
};

// ─── Tax Profile API ──────────────────────────────────────────────────────────

export const taxProfileApi = {
  /**
   * Gets the tax profile for a tax return.
   */
  async get(taxReturnId: string): Promise<TaxProfile> {
    const response = await apiClient.get<TaxProfile>(
      `/tax-returns/${taxReturnId}/profile`,
    );
    const profile = response.data
    return {
      ...profile,
      questions: profile.tax_questions ?? profile.questions ?? [],
      flags: profile.tax_flags ?? profile.flags ?? [],
      income: profile.income_data ?? profile.income ?? {},
      wealth: profile.wealth_data ?? profile.wealth ?? {},
      deductions: profile.deductions_data ?? profile.deductions ?? {},
      liabilities: profile.liabilities_data ?? profile.liabilities ?? {},
      securities: (profile.wealth_data as any)?.securities ?? profile.securities ?? [],
    };
  },

  /**
   * Updates fields in the tax profile.
   */
  async update(
    taxReturnId: string,
    sectionOrProfile: 'personal_data' | 'income_data' | 'wealth_data' | 'deductions_data' | TaxProfile,
    data?: Record<string, unknown>,
  ): Promise<TaxProfile> {
    const response = await apiClient.patch<TaxProfile>(
      `/tax-returns/${taxReturnId}/profile`,
      typeof sectionOrProfile === 'string'
        ? { [sectionOrProfile]: data ?? {} }
        : {
            personal_data: sectionOrProfile.personal_data,
            income_data: sectionOrProfile.income_data,
            wealth_data: sectionOrProfile.wealth_data,
            deductions_data: sectionOrProfile.deductions_data,
            liabilities_data: sectionOrProfile.liabilities_data,
            notes: sectionOrProfile.notes,
          },
    );
    return response.data;
  },

  /**
   * Gets AI-generated questions for a tax return.
   */
  async getQuestions(taxReturnId: string, previewLanguage?: "de" | "en"): Promise<TaxQuestion[]> {
    const response = await apiClient.get<TaxQuestion[]>(
      `/tax-returns/${taxReturnId}/questions`,
      { params: previewLanguage ? { preview: true, language: previewLanguage } : undefined },
    );
    return response.data;
  },

  /**
   * Submits an answer to a question.
   */
  async answerQuestion(
    taxReturnId: string,
    questionId: string,
    answer: string,
  ): Promise<TaxQuestion> {
    const response = await apiClient.post<TaxQuestion>(
      `/tax-returns/${taxReturnId}/questions/${questionId}/answer`,
      { answer },
    );
    return response.data;
  },

  /**
   * Submits all answers and triggers profile update.
   */
  async submitAnswers(
    taxReturnId: string,
    answers: Record<string, string>,
  ): Promise<{ message: string }> {
    const response = await apiClient.post<{ message: string }>(
      `/tax-returns/${taxReturnId}/questions/submit`,
      { answers },
    );
    return response.data;
  },

  async answerQuestions(taxReturnId: string, answers: Record<string, string>): Promise<{ message: string }> {
    return this.submitAnswers(taxReturnId, answers);
  },

  async applyAllDocuments(taxReturnId: string): Promise<{ message: string; applied_fields: string[] }> {
    return taxReturnsApi.applyAllDocuments(taxReturnId);
  },

  async getOpportunities(taxReturnId: string): Promise<TaxOpportunity[]> {
    return taxReturnsApi.getOpportunities(taxReturnId);
  },
};

// ─── Tax Engine API ───────────────────────────────────────────────────────────

export const taxEngineApi = {
  /**
   * Triggers a tax calculation for a tax return.
   */
  async calculate(taxReturnId: string): Promise<{ task_id: string; message: string }> {
    const response = await apiClient.post<{ task_id: string; message: string }>(
      `/tax-returns/${taxReturnId}/calculate`,
    );
    return response.data;
  },

  /**
   * Gets the most recent calculation result for a tax return.
   */
  async getCalculation(taxReturnId: string): Promise<TaxCalculation> {
    const response = await apiClient.get<TaxCalculation>(
      `/tax-returns/${taxReturnId}/calculation`,
    );
    return response.data;
  },

  async getFilingGuide(taxReturnId: string): Promise<{
    mode: string;
    source: string | null;
    attachments_checklist?: string[];
    signature_instruction?: string;
    rows: Array<{ page: number; number: string; de: string; en: string;
      ziffer?: string; form_label?: string; plain_label?: string; source_label?: string; text?: string; text_en?: string;
      amount?: number | null; canton?: number | null; federal?: number | null }>;
  }> {
    const response = await apiClient.get(`/tax-returns/${taxReturnId}/filing-guide`);
    return response.data;
  },

  /**
   * Exports the tax return as a PDF.
   */
  async exportPdf(taxReturnId: string, lang: 'de' | 'en' = 'de'): Promise<Blob> {
    const response = await apiClient.post(`/tax-returns/${taxReturnId}/export/pdf`, undefined, {
      params: { lang },
      responseType: 'blob',
    });
    return response.data;
  },

  /**
   * Exports the tax return as an eCH-0119-format XML file. Export does not
   * prove filing or acceptance by a canton.
   */
  async exportXml(taxReturnId: string): Promise<Blob> {
    const response = await apiClient.post(`/tax-returns/${taxReturnId}/export/xml`, undefined, {
      responseType: 'blob',
    });
    return response.data;
  },

  /**
   * Exports a draft tax dossier ZIP package for the supported filing flow.
   */
  async exportDossier(taxReturnId: string, lang: 'de' | 'en' = 'de'): Promise<Blob> {
    const response = await apiClient.get(`/tax-returns/${taxReturnId}/export/dossier`, {
      params: { lang },
      responseType: 'blob',
    });
    return response.data;
  },

  async confirm(taxReturnId: string, confirmation_text: string, two_factor_code?: string): Promise<{ message: string; status: string }> {
    const response = await apiClient.post<{ message: string; status: string }>(
      `/tax-returns/${taxReturnId}/confirm`,
      { confirmation_text, confirmed: true, two_factor_code },
    );
    return response.data;
  },

  async calculateCommuting(taxReturnId: string, payload: any): Promise<any> {
    const response = await apiClient.post(`/tax-returns/${taxReturnId}/tools/commuting`, payload);
    return response.data;
  },

  async lookupIctax(taxReturnId: string, payload: { identifier: string; quantity?: number }): Promise<any> {
    const response = await apiClient.post(`/tax-returns/${taxReturnId}/tools/ictax`, payload);
    return response.data;
  },

  async evaluateCrypto(taxReturnId: string, payload: { symbol: string; quantity: number }): Promise<any> {
    const response = await apiClient.post(`/tax-returns/${taxReturnId}/tools/crypto`, payload);
    return response.data;
  },

  async getInfoTexts(canton: string = 'ZH', taxYear: number = 2025): Promise<Record<string, any>> {
    const response = await apiClient.get('/rules/info-texts', {
      params: { canton, tax_year: taxYear },
    });
    return response.data;
  },

  async getDeductionRules(canton: string = 'ZH', taxYear: number = 2025): Promise<any> {
    const response = await apiClient.get('/rules/deduction-rules', {
      params: { canton, tax_year: taxYear },
    });
    return response.data;
  },

};

// ─── AI Assistant API ─────────────────────────────────────────────────────────

export const aiAssistantApi = {
  /**
   * Retrieves the AI Submission Guide and readiness audit for a tax return.
   */
  async getGuide(taxReturnId: string): Promise<AiTaxGuideResponse> {
    const response = await apiClient.get<AiTaxGuideResponse>(
      `/tax-returns/${taxReturnId}/guide`,
    );
    return response.data;
  },

  /**
   * Sends a message to the AI tax assistant.
   * For streaming, use the WebSocket connection instead.
   */
  async sendMessage(
    taxReturnId: string,
    message: string,
  ): Promise<{ message: string; response: string; suggestions?: string[]; next_step?: string }> {
    const response = await apiClient.post<{ message: string; response: string; suggestions?: string[]; next_step?: string }>(
      `/tax-returns/${taxReturnId}/chat`,
      { message },
    );
    return response.data;
  },

  /**
   * Gets the chat history for a tax return's assistant.
   */
  async getHistory(
    taxReturnId: string,
  ): Promise<Array<{ id: string; role: 'user' | 'assistant'; content: string; created_at: string }>> {
    const response = await apiClient.get<
      Array<{ id: string; role: 'user' | 'assistant'; content: string; created_at: string }>
    >(`/tax-returns/${taxReturnId}/chat/history`);
    return response.data;
  },

  /**
   * Clears the chat history for a tax return's assistant.
   */
  async clearHistory(taxReturnId: string): Promise<void> {
    await apiClient.delete(`/tax-returns/${taxReturnId}/chat/history`);
  },
};

// Compatibility facade used by the application pages and feature components.
// Keep the domain clients above as the single implementation; this object
// provides the stable `api.<domain>.<method>` contract used by the UI.
export const configApi = {
  async getBrand(): Promise<Record<string, any>> {
    const response = await apiClient.get('/config/brand');
    return response.data;
  },

  async getDeTexts(): Promise<Record<string, any>> {
    const response = await apiClient.get('/i18n/de');
    return response.data;
  },
};

export const rulesApi = {
  async getCommuteDistance(home: { lat: number; lon: number }, work: { lat: number; lon: number }) {
    const response = await apiClient.post<{ kilometres: number }>('/rules/commute-distance', {
      home: { lat: home.lat, lon: home.lon },
      work: { lat: work.lat, lon: work.lon },
    });
    return response.data.kilometres;
  },

  async getDeductionRules(canton: string = 'ZH', taxYear: number = 2025): Promise<any> {
    const response = await apiClient.get('/rules/deduction-rules', {
      params: { canton, tax_year: taxYear },
    });
    return response.data;
  },

  async getCantonsOverview(taxYear: number = 2025): Promise<any> {
    const response = await apiClient.get('/rules/cantons-overview', {
      params: { tax_year: taxYear },
    });
    return response.data;
  },

  async getQuestions(taxYear: number = 2025, canton: string = 'ZH'): Promise<any> {
    const response = await apiClient.get('/rules/questions', {
      params: { tax_year: taxYear, canton },
    });
    return response.data;
  },

  async getReceipts(taxYear: number = 2025, canton: string = 'ZH'): Promise<any> {
    const response = await apiClient.get('/rules/receipts', {
      params: { tax_year: taxYear, canton },
    });
    return response.data;
  },
};

export const api = {
  auth: authApi,
  taxReturns: taxReturnsApi,
  cantons: cantonsApi,
  documents: documentsApi,
  taxProfile: taxProfileApi,
  taxEngine: taxEngineApi,
  aiAssistant: aiAssistantApi,
  config: configApi,
  rules: rulesApi,
};

export default apiClient;

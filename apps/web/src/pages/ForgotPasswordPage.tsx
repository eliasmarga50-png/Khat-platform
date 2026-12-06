import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { authApi } from '../api/auth.ts';
import { normalizeApiError } from '../api/client.ts';
import { AuthLayout } from '../components/layout/AuthLayout.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Input } from '../components/ui/Input.tsx';
import { forgotPasswordSchema, validateForm, type FieldErrors } from '../lib/validation.ts';

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [errors, setErrors] = useState<FieldErrors<{ email: string }>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setServerError(null);
    const parsed = validateForm(forgotPasswordSchema, { email });
    if (!parsed.success) {
      setErrors(parsed.errors);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      await authApi.forgotPassword(parsed.data.email);
      setSubmitted(true);
    } catch (error) {
      setServerError(normalizeApiError(error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout title="Reset your password" subtitle="We will send reset instructions if the account exists">
      {submitted ? (
        <div className="space-y-4 text-center">
          <p className="text-sm text-slate-700">
            If an active account matches <span className="font-semibold">{email}</span>, a password
            reset link has been sent.
          </p>
          <Link
            to="/login"
            className="inline-block text-sm font-semibold text-brand-600 hover:text-brand-700"
          >
            Back to sign in
          </Link>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
          {serverError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
              {serverError}
            </div>
          )}
          <Input
            label="Email address"
            name="email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={errors.email}
          />
          <Button type="submit" loading={submitting} className="w-full">
            Send reset link
          </Button>
          <p className="text-center text-xs text-slate-600">
            <Link to="/login" className="font-semibold text-brand-600 hover:text-brand-700">
              Back to sign in
            </Link>
          </p>
        </form>
      )}
    </AuthLayout>
  );
}

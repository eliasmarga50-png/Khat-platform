import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { authApi } from '../api/auth.ts';
import { normalizeApiError } from '../api/client.ts';
import { AuthLayout } from '../components/layout/AuthLayout.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Input } from '../components/ui/Input.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { resetPasswordSchema, validateForm, type FieldErrors } from '../lib/validation.ts';

export function ResetPasswordPage() {
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const hashToken = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token') ?? '';

  const [token, setToken] = useState(hashToken);
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors<{ token: string; password: string }>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setServerError(null);
    const parsed = validateForm(resetPasswordSchema, { token, password });
    if (!parsed.success) {
      setErrors(parsed.errors);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      await authApi.resetPassword(parsed.data.token, parsed.data.password);
      pushToast({ variant: 'success', title: 'Password updated', description: 'Please sign in.' });
      navigate('/login', { replace: true });
    } catch (error) {
      setServerError(normalizeApiError(error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout title="Set a new password" subtitle="Choose a strong password for your account">
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
        {serverError && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
            {serverError}
          </div>
        )}
        <Input
          label="Reset token"
          name="token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          error={errors.token}
        />
        <Input
          label="New password"
          name="password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.password}
          hint="Minimum 12 characters with letters and at least one number"
        />
        <Button type="submit" loading={submitting} className="w-full">
          Reset password
        </Button>
        <p className="text-center text-xs text-slate-600">
          <Link to="/login" className="font-semibold text-brand-600 hover:text-brand-700">
            Back to sign in
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
}

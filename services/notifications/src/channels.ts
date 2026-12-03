import type { Logger } from 'pino';
import type { NotificationsEnv } from './config.js';

export interface EmailMessage {
    to: string;
    subject: string;
    text: string;
}

export interface SmsMessage {
    to: string;
    message: string;
}

export interface EmailAdapter {
    send(input: EmailMessage): Promise<void>;
}

export interface SmsAdapter {
    send(input: SmsMessage): Promise<void>;
}

export function createEmailAdapter(env: NotificationsEnv, logger: Logger): EmailAdapter {
    return {
        async send(input: EmailMessage): Promise<void> {
            if (env.EMAIL_DRIVER === 'log') {
                logger.info({ channel: 'EMAIL', to: input.to, subject: input.subject }, 'email dispatched (log driver)');
                return;
            }
            if (!env.EMAIL_WEBHOOK_URL) {
                throw new Error('EMAIL_WEBHOOK_URL is required when EMAIL_DRIVER=webhook');
            }
            const response = await fetch(env.EMAIL_WEBHOOK_URL, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    ...(env.EMAIL_API_KEY ? { authorization: `Bearer ${env.EMAIL_API_KEY}` } : {}),
                },
                body: JSON.stringify({
                    from: env.EMAIL_FROM,
                    to: input.to,
                    subject: input.subject,
                    text: input.text,
                }),
                signal: AbortSignal.timeout(10_000),
            });
            if (!response.ok) {
                throw new Error(`Email provider responded with status ${response.status}`);
            }
        },
    };
}

export function createSmsAdapter(env: NotificationsEnv, logger: Logger): SmsAdapter {
    return {
        async send(input: SmsMessage): Promise<void> {
            if (env.SMS_DRIVER === 'log') {
                logger.info({ channel: 'SMS', to: input.to }, 'sms dispatched (log driver)');
                return;
            }
            if (!env.SMS_WEBHOOK_URL) {
                throw new Error('SMS_WEBHOOK_URL is required when SMS_DRIVER=webhook');
            }
            const response = await fetch(env.SMS_WEBHOOK_URL, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    ...(env.SMS_API_KEY ? { authorization: `Bearer ${env.SMS_API_KEY}` } : {}),
                },
                body: JSON.stringify({
                    senderId: env.SMS_SENDER_ID,
                    to: input.to,
                    message: input.message,
                }),
                signal: AbortSignal.timeout(10_000),
            });
            if (!response.ok) {
                throw new Error(`SMS provider responded with status ${response.status}`);
            }
        },
    };
}


import { createECDH, ECDH } from 'node:crypto';
import webpush from 'web-push';
import { z } from 'zod';

export const site = 'https://alem-do-sisu.vercel.app';
export const emailReady = () =>
  Boolean(process.env.RESEND_API_KEY?.trim() && process.env.ALERT_FROM?.trim());

export function vapid() {
  try {
    const pair = z
      .object({ publicKey: z.string(), privateKey: z.string() })
      .parse(JSON.parse(process.env.ALERT_VAPID || '{}'));
    const ec = createECDH('prime256v1');
    ec.setPrivateKey(Buffer.from(pair.privateKey, 'base64url'));
    if (ec.getPublicKey().toString('base64url') !== pair.publicKey) return null;
    return { ...pair, subject: site };
  } catch {
    return null;
  }
}

export const subscriptionSchema = z.object({
  endpoint: z
    .string()
    .max(1800)
    .refine((value) => {
      try {
        const u = new URL(value);
        if (
          u.protocol !== 'https:' ||
          u.port ||
          u.username ||
          u.password ||
          u.hash ||
          u.href !== value
        )
          return false;
        return (
          (u.hostname === 'fcm.googleapis.com' && /^\/(fcm|wp)\/send\/.+/u.test(u.pathname)) ||
          (/^(?:[a-z0-9-]+\.)?push\.services\.mozilla\.com$/u.test(u.hostname) &&
            u.pathname.startsWith('/wpush/')) ||
          (/^(?:[a-z0-9-]+\.)?push\.apple\.com$/u.test(u.hostname) && u.pathname.length > 1) ||
          (/^(?:[a-z0-9-]+\.)+notify\.windows\.com$/u.test(u.hostname) && u.pathname.length > 1)
        );
      } catch {
        return false;
      }
    }),
  keys: z.object({
    auth: z.string().regex(/^[\w-]{22}$/u),
    p256dh: z
      .string()
      .regex(/^[\w-]{87}$/u)
      .refine((key) => {
        try {
          return ECDH.convertKey(Buffer.from(key, 'base64url'), 'prime256v1').length === 65;
        } catch {
          return false;
        }
      }),
  }),
});

export async function email(to: string, subject: string, text: string, key: string) {
  if (!emailReady()) throw new Error('Email disabled');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + process.env.RESEND_API_KEY?.trim(),
      'Idempotency-Key': key,
    },
    body: JSON.stringify({ from: process.env.ALERT_FROM?.trim(), to: [to], subject, text }),
  });
  if (!response.ok) throw new Error('Email delivery failed');
}

export async function sendAlert(
  sub: { channel: string; address: string; credentials: unknown; cancelToken: string; id: string },
  processId: string,
  acronym: string,
  notice: string,
) {
  const path = '/oportunidades/' + processId;
  const title = 'Novo edital de ' + acronym;
  if (sub.channel === 'email') {
    await email(
      sub.address,
      title,
      notice +
        '\n\nConfira o edital em ' +
        site +
        path +
        '\n\nVocê escolheu receber avisos desta instituição no Além do SiSU.\nCancelar os alertas por e-mail em ' +
        site +
        '/alertas#cancelar=' +
        sub.cancelToken,
      sub.id + '-' + processId,
    );
    return;
  }
  const vapidDetails = vapid();
  if (!vapidDetails) throw new Error('Push disabled');
  const target = subscriptionSchema.parse({ endpoint: sub.address, keys: sub.credentials });
  await webpush.sendNotification(target, JSON.stringify({ title, body: notice, path }), {
    vapidDetails,
    TTL: 86400,
    timeout: 8000,
    topic: processId.replaceAll('-', ''),
  });
}

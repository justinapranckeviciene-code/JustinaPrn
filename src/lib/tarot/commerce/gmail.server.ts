import nodemailer from 'nodemailer';

type Env = Record<string, string | undefined>;
export const gmailEnabled = (env: Env) => env['TAROT_EMAIL_MODE'] === 'gmail' && Boolean(env['GMAIL_SMTP_USER'] && env['GMAIL_SMTP_APP_PASSWORD']);
export function gmailCodeMessage(sender: string, recipient: string, code: string, reference: string) {
  if (!/^\d{8}$/.test(code) || !/^[a-f0-9]{64}$/.test(reference)) throw new Error('Invalid email code');
  return {
    from: { name: 'mom_justina TARO', address: sender }, to: recipient,
    // A unique subject prevents normal Gmail conversation grouping. Never reply to an old message.
    subject: `Tavo TARO prisijungimo kodas · ${reference.slice(0, 12)}`,
    text: `Tavo vienkartinis TARO kodas: ${code}\n\nGrįžk į tą patį TARO langą ir įvesk šį kodą. Jokių nuorodų spausti nereikia.\nKodas galioja 10 minučių. Nesidalink juo su kitais.\n\nJei prisijungimo neprašei, šį laišką ignoruok.`,
    html: `<div style="font-family:Arial,sans-serif;color:#211b2c;max-width:520px"><p>Tavo vienkartinis TARO prisijungimo kodas:</p><p style="font-size:32px;font-weight:bold;letter-spacing:4px">${code}</p><p>Grįžk į tą patį TARO langą ir įvesk kodą. Jokių nuorodų spausti nereikia.</p><p>Kodas galioja 10 minučių. Nesidalink juo su kitais.</p><p>Jei prisijungimo neprašei, šį laišką ignoruok.</p></div>`,
  };
}
export async function sendGmailCode(env: Env, recipient: string, code: string, reference: string) {
  if (!gmailEnabled(env)) throw new Error('Gmail is not configured');
  const sender = env['GMAIL_SMTP_USER']!;
  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: sender, pass: env['GMAIL_SMTP_APP_PASSWORD']!.replace(/\s/g, '') },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
    logger: false, debug: false, tls: { minVersion: 'TLSv1.2' },
  });
  try {
    const result = await transporter.sendMail(gmailCodeMessage(sender, recipient, code, reference));
    if (!result.accepted?.length || result.rejected?.length) throw new Error('Email was not accepted');
  } finally { transporter.close(); }
}

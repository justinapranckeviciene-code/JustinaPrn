import {afterEach,describe,expect,it,vi} from 'vitest';
const mocks=vi.hoisted(()=>({sendMail:vi.fn(),close:vi.fn(),createTransport:vi.fn()}));
vi.mock('nodemailer',()=>({default:{createTransport:mocks.createTransport}}));
import {gmailEnabled,gmailCodeMessage,sendGmailCode} from './gmail.server';
afterEach(()=>{vi.clearAllMocks();});
describe('Gmail code message',()=>{
  it('keeps sending disabled without the explicit mode and application credential',()=>{
    expect(gmailEnabled({})).toBe(false);
    expect(gmailEnabled({TAROT_EMAIL_MODE:'gmail',GMAIL_SMTP_USER:'sender@example.invalid'})).toBe(false);
  });
  it('puts the code in text and HTML, with unique subjects and no reply threading',()=>{
    const a=gmailCodeMessage('sender@example.invalid','reader@example.com','12345678','a'.repeat(64));
    const b=gmailCodeMessage('sender@example.invalid','reader@example.com','87654321','b'.repeat(64));
    expect(a.text).toContain('12345678');expect(a.html).toContain('12345678');expect(a.html).not.toContain('<a ');
    expect(a.subject).not.toBe(b.subject);expect(a.subject).not.toContain('12345678');
    expect(a).not.toHaveProperty('inReplyTo');expect(a).not.toHaveProperty('references');
  });
  it('uses encrypted Gmail SMTP, accepts only accepted delivery and closes the connection',async()=>{
    mocks.createTransport.mockReturnValue({sendMail:mocks.sendMail,close:mocks.close});
    mocks.sendMail.mockResolvedValue({accepted:['reader@example.com'],rejected:[]});
    await sendGmailCode({TAROT_EMAIL_MODE:'gmail',GMAIL_SMTP_USER:'sender@example.invalid',GMAIL_SMTP_APP_PASSWORD:'fake app password'},'reader@example.com','12345678','a'.repeat(64));
    expect(mocks.createTransport).toHaveBeenCalledWith(expect.objectContaining({host:'smtp.gmail.com',port:465,secure:true,logger:false,debug:false}));
    expect(mocks.close).toHaveBeenCalledOnce();
  });
  it('fails closed when the provider rejects the recipient',async()=>{
    mocks.createTransport.mockReturnValue({sendMail:mocks.sendMail,close:mocks.close});mocks.sendMail.mockResolvedValue({accepted:[],rejected:['reader@example.com']});
    await expect(sendGmailCode({TAROT_EMAIL_MODE:'gmail',GMAIL_SMTP_USER:'sender@example.invalid',GMAIL_SMTP_APP_PASSWORD:'fake app password'},'reader@example.com','12345678','a'.repeat(64))).rejects.toThrow();
    expect(mocks.close).toHaveBeenCalledOnce();
  });
});

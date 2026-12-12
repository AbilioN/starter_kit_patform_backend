import type { Locale } from '../../domain/locale.js';

/**
 * The three e-mails the platform sends, in en/pt/es/fr. Portuguese is
 * European Portuguese, like the backend's `lang/pt`.
 */

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

interface Copy {
  greeting: (name: string) => string;
  verify: { subject: string; intro: string; expiry: string; ignore: string };
  reset: { subject: string; intro: string; expiry: string; ignore: string };
  invitation: {
    subject: (business: string) => string;
    intro: (business: string) => string;
    button: string;
    openLink: string;
    mobile: string;
    expires: (date: string) => string;
    /** When the invitation was sent with a proposal (docs/32 §4.1). */
    proposalSubject: (business: string) => string;
    proposalIntro: (business: string, title: string) => string;
  };
}

const COPY: Record<Locale, Copy> = {
  en: {
    greeting: (name) => `Hello ${name},`,
    verify: {
      subject: 'Your verification code',
      intro: 'Use this code to verify your e-mail address:',
      expiry: 'The code expires in 15 minutes.',
      ignore: 'If you did not create an account, you can ignore this e-mail.',
    },
    reset: {
      subject: 'Your password reset code',
      intro: 'Use this code to choose a new password:',
      expiry: 'The code expires in 15 minutes.',
      ignore: 'If you did not ask to reset your password, you can ignore this e-mail; your password has not changed.',
    },
    invitation: {
      subject: (business) => `An invitation from ${business}`,
      intro: (business) => `${business} has invited you to its customer portal.`,
      button: 'Accept the invitation',
      openLink: 'Open this link to accept it:',
      mobile: 'Using the mobile app? Choose "I have an invitation" and paste this code:',
      expires: (date) => `The invitation expires on ${date}.`,
      proposalSubject: (business) => `A proposal from ${business}`,
      proposalIntro: (business, title) =>
        `${business} has sent you a proposal: ${title}. Create your account to read it and reply.`,
    },
  },
  pt: {
    greeting: (name) => `Olá ${name},`,
    verify: {
      subject: 'O seu código de verificação',
      intro: 'Utilize este código para confirmar o seu endereço de e-mail:',
      expiry: 'O código expira dentro de 15 minutos.',
      ignore: 'Se não criou uma conta, pode ignorar este e-mail.',
    },
    reset: {
      subject: 'O seu código para redefinir a palavra-passe',
      intro: 'Utilize este código para escolher uma nova palavra-passe:',
      expiry: 'O código expira dentro de 15 minutos.',
      ignore: 'Se não pediu para redefinir a palavra-passe, pode ignorar este e-mail; a sua palavra-passe não foi alterada.',
    },
    invitation: {
      subject: (business) => `Um convite de ${business}`,
      intro: (business) => `${business} enviou-lhe um convite para o seu portal de clientes.`,
      button: 'Aceitar o convite',
      openLink: 'Abra esta ligação para o aceitar:',
      mobile: 'Está a utilizar a aplicação móvel? Escolha «Tenho um convite» e cole este código:',
      expires: (date) => `O convite expira a ${date}.`,
      proposalSubject: (business) => `Uma proposta de ${business}`,
      proposalIntro: (business, title) =>
        `${business} enviou-lhe uma proposta: ${title}. Crie a sua conta para a ler e responder.`,
    },
  },
  es: {
    greeting: (name) => `Hola, ${name}:`,
    verify: {
      subject: 'Tu código de verificación',
      intro: 'Usa este código para verificar tu dirección de correo electrónico:',
      expiry: 'El código caduca en 15 minutos.',
      ignore: 'Si no has creado una cuenta, puedes ignorar este correo.',
    },
    reset: {
      subject: 'Tu código para restablecer la contraseña',
      intro: 'Usa este código para elegir una nueva contraseña:',
      expiry: 'El código caduca en 15 minutos.',
      ignore: 'Si no has pedido restablecer la contraseña, puedes ignorar este correo; tu contraseña no ha cambiado.',
    },
    invitation: {
      subject: (business) => `Una invitación de ${business}`,
      intro: (business) => `${business} te ha invitado a su portal de clientes.`,
      button: 'Aceptar la invitación',
      openLink: 'Abre este enlace para aceptarla:',
      mobile: '¿Usas la aplicación móvil? Elige «Tengo una invitación» y pega este código:',
      expires: (date) => `La invitación caduca el ${date}.`,
      proposalSubject: (business) => `Una propuesta de ${business}`,
      proposalIntro: (business, title) =>
        `${business} te ha enviado una propuesta: ${title}. Crea tu cuenta para leerla y responder.`,
    },
  },
  fr: {
    greeting: (name) => `Bonjour ${name},`,
    verify: {
      subject: 'Votre code de vérification',
      intro: 'Utilisez ce code pour vérifier votre adresse e-mail :',
      expiry: 'Le code expire dans 15 minutes.',
      ignore: "Si vous n'avez pas créé de compte, vous pouvez ignorer cet e-mail.",
    },
    reset: {
      subject: 'Votre code de réinitialisation du mot de passe',
      intro: 'Utilisez ce code pour choisir un nouveau mot de passe :',
      expiry: 'Le code expire dans 15 minutes.',
      ignore:
        "Si vous n'avez pas demandé à réinitialiser votre mot de passe, vous pouvez ignorer cet e-mail ; votre mot de passe n'a pas changé.",
    },
    invitation: {
      subject: (business) => `Une invitation de ${business}`,
      intro: (business) => `${business} vous invite à rejoindre son portail client.`,
      button: "Accepter l'invitation",
      openLink: "Ouvrez ce lien pour l'accepter :",
      mobile: "Vous utilisez l'application mobile ? Choisissez « J'ai une invitation » et collez ce code :",
      expires: (date) => `L'invitation expire le ${date}.`,
      proposalSubject: (business) => `Une proposition de ${business}`,
      proposalIntro: (business, title) =>
        `${business} vous a envoyé une proposition : ${title}. Créez votre compte pour la lire et y répondre.`,
    },
  },
};

const INTL_LOCALE: Record<Locale, string> = { en: 'en-GB', pt: 'pt-PT', es: 'es-ES', fr: 'fr-FR' };

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function layout(paragraphs: string[]): string {
  return [
    '<!DOCTYPE html>',
    '<html><body style="font-family: Arial, Helvetica, sans-serif; color: #1f2933; line-height: 1.5;">',
    ...paragraphs.map((p) => `<p>${p}</p>`),
    '</body></html>',
  ].join('\n');
}

function codeMail(kind: 'verify' | 'reset', input: { to: string; name: string; code: string; locale: Locale }): OutgoingMail {
  const copy = COPY[input.locale];
  const section = copy[kind];
  const text = [copy.greeting(input.name), '', section.intro, '', input.code, '', section.expiry, section.ignore, ''].join('\n');
  const html = layout([
    escapeHtml(copy.greeting(input.name)),
    escapeHtml(section.intro),
    `<strong style="font-size: 28px; letter-spacing: 6px;">${escapeHtml(input.code)}</strong>`,
    `${escapeHtml(section.expiry)}<br>${escapeHtml(section.ignore)}`,
  ]);
  return { to: input.to, subject: section.subject, text, html };
}

export function verificationCodeMail(input: { to: string; name: string; code: string; locale: Locale }): OutgoingMail {
  return codeMail('verify', input);
}

export function resetCodeMail(input: { to: string; name: string; code: string; locale: Locale }): OutgoingMail {
  return codeMail('reset', input);
}

export function invitationMail(input: {
  to: string;
  name: string;
  business: string;
  url: string;
  token: string;
  expiresAt: Date;
  locale: Locale;
  /** Set when a proposal is waiting behind the invitation. */
  proposalTitle?: string | null;
}): OutgoingMail {
  const copy = COPY[input.locale];
  const date = new Intl.DateTimeFormat(INTL_LOCALE[input.locale], { dateStyle: 'long', timeZone: 'UTC' }).format(
    input.expiresAt,
  );
  const inv = copy.invitation;
  const intro = input.proposalTitle ? inv.proposalIntro(input.business, input.proposalTitle) : inv.intro(input.business);
  const subject = input.proposalTitle ? inv.proposalSubject(input.business) : inv.subject(input.business);
  const text = [
    copy.greeting(input.name),
    '',
    intro,
    '',
    inv.openLink,
    input.url,
    '',
    inv.mobile,
    input.token,
    '',
    inv.expires(date),
    '',
  ].join('\n');
  const html = layout([
    escapeHtml(copy.greeting(input.name)),
    escapeHtml(intro),
    `<a href="${escapeHtml(input.url)}" style="display: inline-block; padding: 10px 18px; background: #1f6feb; color: #ffffff; text-decoration: none; border-radius: 6px;">${escapeHtml(inv.button)}</a>`,
    `${escapeHtml(inv.openLink)}<br><a href="${escapeHtml(input.url)}">${escapeHtml(input.url)}</a>`,
    `${escapeHtml(inv.mobile)}<br><code style="font-size: 16px;">${escapeHtml(input.token)}</code>`,
    escapeHtml(inv.expires(date)),
  ]);
  return { to: input.to, subject, text, html };
}

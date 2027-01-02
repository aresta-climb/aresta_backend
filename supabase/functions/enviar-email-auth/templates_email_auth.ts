// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  classificarOrigemEmailAuth,
  ORIGEM_EMAIL_AUTH_APP,
  ORIGEM_EMAIL_AUTH_EDITOR,
  type OrigemEmailAuth,
} from "../../../aresta_api/openapi/generated/ts/identidade_perfil.ts";
import {
  CATALOGO_IDIOMAS_OFICIAIS_ARESTA,
  type IdiomaOficialAresta,
  IDIOMAS_OFICIAIS_ARESTA,
  type MetadadosIdiomaAresta,
} from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";
import { ROTA_VERIFICAR_OTP_AUTH } from "../../../aresta_api/openapi/generated/ts/perfil.ts";
import type { EventoHookEnviarEmailAuth } from "../../../aresta_api/openapi/generated/ts/perfil_admin.ts";

export type AcaoEmailAuthSuportada =
  | "magiclink"
  | "email"
  | "signup"
  | "recovery"
  | "email_change"
  | "reauthentication"
  | "invite";

const ACOES_SUPORTADAS: readonly AcaoEmailAuthSuportada[] = [
  "magiclink",
  "email",
  "signup",
  "recovery",
  "email_change",
  "reauthentication",
  "invite",
] as const;

const CONJUNTO_ACOES_SUPORTADAS = new Set<string>(ACOES_SUPORTADAS);
const CONJUNTO_IDIOMAS_OFICIAIS = new Set<string>(IDIOMAS_OFICIAIS_ARESTA);
const MAPA_METADADOS_IDIOMA = new Map<
  IdiomaOficialAresta,
  MetadadosIdiomaAresta
>(
  CATALOGO_IDIOMAS_OFICIAIS_ARESTA.map((item) => [item.codigo_base, item]),
);

const EMAIL_CONTATO_ARESTA = "contato@arestaclimb.com";

type VarianteConteudoEmail =
  | "otp_login"
  | "otp_login_app"
  | "otp_login_editor"
  | "signup"
  | "signup_app"
  | "signup_editor"
  | "recovery"
  | "reauthentication"
  | "invite"
  | "email_change_simples"
  | "email_change_atual"
  | "email_change_novo";

interface BlocoTextoAcao {
  assunto: string;
  titulo: string;
  instrucao: string;
  rotuloBotao?: string;
}

interface DicionarioEmailAuth {
  acoes: Record<VarianteConteudoEmail, BlocoTextoAcao>;
  rotuloCodigo: string;
  notaLinkAlternativo: string;
  notaValidade: string;
  notaIgnorar: string;
  rodapeDuvidas: string;
  assinatura: string;
}

export interface DespachoEmailAuth {
  idiomaResolvido: IdiomaOficialAresta;
  acao: AcaoEmailAuthSuportada;
  chaveIdempotencia: string;
  destinatarioEmail: string;
  assunto: string;
  html: string;
  texto: string;
}

export interface OpcoesMontarDespachosEmailAuth {
  evento: EventoHookEnviarEmailAuth;
  idiomaPerfil: string | null | undefined;
  supabaseUrl: string;
  webhookId: string;
}

/**
 * Erro de validação de payload ou ação do hook de e-mail (mapeado para HTTP 400).
 */
export class ErroPayloadEmailAuth extends Error {
  public readonly codigo: string;

  constructor(codigo: string, mensagem: string) {
    super(mensagem);
    this.name = "ErroPayloadEmailAuth";
    this.codigo = codigo;
  }
}

const DICIONARIOS_EMAIL_AUTH: Record<IdiomaOficialAresta, DicionarioEmailAuth> =
  {
    pt: {
      acoes: {
        otp_login: {
          assunto: "Seu código de acesso ao Aresta Climb",
          titulo: "Código de acesso ao Aresta Climb",
          instrucao:
            "Digite o código de 6 dígitos abaixo no aplicativo ou no Aresta Editor para entrar na sua conta:",
        },
        otp_login_app: {
          assunto: "Seu código de acesso ao app Aresta Climb",
          titulo: "Código de acesso ao app Aresta Climb",
          instrucao:
            "Digite o código de 6 dígitos abaixo no aplicativo Aresta Climb para entrar na sua conta:",
        },
        otp_login_editor: {
          assunto: "Seu código de acesso ao Aresta Editor",
          titulo: "Código de acesso ao Aresta Editor",
          instrucao:
            "Digite o código de 6 dígitos abaixo no Aresta Editor para entrar na sua conta:",
        },
        signup: {
          assunto: "Confirme seu cadastro no Aresta Climb",
          titulo: "Bem-vindo ao Aresta Climb",
          instrucao:
            "Digite o código de 6 dígitos abaixo no aplicativo ou no Aresta Editor para confirmar seu e-mail e ativar sua conta:",
        },
        signup_app: {
          assunto: "Confirme seu cadastro no app Aresta Climb",
          titulo: "Bem-vindo ao Aresta Climb",
          instrucao:
            "Digite o código de 6 dígitos abaixo no aplicativo Aresta Climb para confirmar seu e-mail e ativar sua conta:",
        },
        signup_editor: {
          assunto: "Confirme seu cadastro no Aresta Editor",
          titulo: "Bem-vindo ao Aresta Editor",
          instrucao:
            "Digite o código de 6 dígitos abaixo no Aresta Editor para confirmar seu e-mail e ativar sua conta:",
        },
        recovery: {
          assunto: "Recuperação de acesso à sua conta Aresta Climb",
          titulo: "Recuperação de conta",
          instrucao:
            "Use o código ou o link abaixo para recuperar o acesso à sua conta Aresta Climb:",
          rotuloBotao: "Recuperar acesso",
        },
        reauthentication: {
          assunto: "Confirme sua identidade no Aresta Climb",
          titulo: "Confirmação de identidade",
          instrucao:
            "Digite o código de verificação abaixo para confirmar esta ação sensível na sua conta:",
        },
        invite: {
          assunto: "Você recebeu um convite para o Aresta Climb",
          titulo: "Convite para o Aresta Climb",
          instrucao:
            "Use o código ou o link abaixo para aceitar o convite e criar seu acesso:",
          rotuloBotao: "Aceitar convite",
        },
        email_change_simples: {
          assunto: "Confirme a alteração de e-mail no Aresta Climb",
          titulo: "Confirmação de novo e-mail",
          instrucao:
            "Confirme a alteração do endereço de e-mail da sua conta Aresta Climb usando o código ou o link abaixo:",
          rotuloBotao: "Confirmar novo e-mail",
        },
        email_change_atual: {
          assunto: "Autorize a troca de e-mail da sua conta Aresta Climb",
          titulo: "Confirmação no e-mail atual",
          instrucao:
            "Recebemos uma solicitação para alterar o e-mail da sua conta. Confirme no seu endereço atual usando o código ou o link abaixo:",
          rotuloBotao: "Autorizar troca de e-mail",
        },
        email_change_novo: {
          assunto: "Confirme seu novo endereço de e-mail no Aresta Climb",
          titulo: "Confirmação no novo e-mail",
          instrucao:
            "Para concluir a alteração do e-mail da sua conta Aresta Climb, confirme este novo endereço usando o código ou o link abaixo:",
          rotuloBotao: "Confirmar novo endereço",
        },
      },
      rotuloCodigo: "Seu código de verificação",
      notaLinkAlternativo:
        "Se o botão não funcionar, copie e abra o link abaixo:",
      notaValidade:
        "Por segurança, este código expira automaticamente em até 1 hora.",
      notaIgnorar:
        "Se você não solicitou este e-mail, pode ignorá-lo com segurança.",
      rodapeDuvidas: `Precisa de ajuda? Escreva para ${EMAIL_CONTATO_ARESTA}.`,
      assinatura: "Equipe Aresta Climb",
    },
    en: {
      acoes: {
        otp_login: {
          assunto: "Your Aresta Climb sign-in code",
          titulo: "Aresta Climb sign-in code",
          instrucao:
            "Enter the 6-digit code below in the app or Aresta Editor to sign in to your account:",
        },
        otp_login_app: {
          assunto: "Your Aresta Climb app sign-in code",
          titulo: "Aresta Climb app sign-in code",
          instrucao:
            "Enter the 6-digit code below in the Aresta Climb app to sign in to your account:",
        },
        otp_login_editor: {
          assunto: "Your Aresta Editor sign-in code",
          titulo: "Aresta Editor sign-in code",
          instrucao:
            "Enter the 6-digit code below in Aresta Editor to sign in to your account:",
        },
        signup: {
          assunto: "Confirm your Aresta Climb account",
          titulo: "Welcome to Aresta Climb",
          instrucao:
            "Enter the 6-digit code below in the app or Aresta Editor to verify your email address and activate your account:",
        },
        signup_app: {
          assunto: "Confirm your Aresta Climb app account",
          titulo: "Welcome to Aresta Climb",
          instrucao:
            "Enter the 6-digit code below in the Aresta Climb app to verify your email address and activate your account:",
        },
        signup_editor: {
          assunto: "Confirm your Aresta Editor account",
          titulo: "Welcome to Aresta Editor",
          instrucao:
            "Enter the 6-digit code below in Aresta Editor to verify your email address and activate your account:",
        },
        recovery: {
          assunto: "Recover access to your Aresta Climb account",
          titulo: "Account recovery",
          instrucao:
            "Use the code or link below to recover access to your Aresta Climb account:",
          rotuloBotao: "Recover access",
        },
        reauthentication: {
          assunto: "Confirm your identity on Aresta Climb",
          titulo: "Identity confirmation",
          instrucao:
            "Enter the verification code below to confirm this sensitive action on your account:",
        },
        invite: {
          assunto: "You have been invited to Aresta Climb",
          titulo: "Invitation to Aresta Climb",
          instrucao:
            "Use the code or link below to accept your invitation and set up access:",
          rotuloBotao: "Accept invitation",
        },
        email_change_simples: {
          assunto: "Confirm your email change on Aresta Climb",
          titulo: "Confirm new email address",
          instrucao:
            "Confirm the email change for your Aresta Climb account using the code or link below:",
          rotuloBotao: "Confirm new email",
        },
        email_change_atual: {
          assunto: "Approve the email change on your Aresta Climb account",
          titulo: "Confirmation on current email",
          instrucao:
            "We received a request to change your account email. Approve it from your current address using the code or link below:",
          rotuloBotao: "Approve email change",
        },
        email_change_novo: {
          assunto: "Confirm your new email address on Aresta Climb",
          titulo: "Confirmation on new email",
          instrucao:
            "To finish updating your Aresta Climb account email, confirm this new address using the code or link below:",
          rotuloBotao: "Confirm new address",
        },
      },
      rotuloCodigo: "Your verification code",
      notaLinkAlternativo:
        "If the button does not work, copy and open this link:",
      notaValidade:
        "For your security, this code expires automatically within 1 hour.",
      notaIgnorar:
        "If you did not request this email, you can safely ignore it.",
      rodapeDuvidas: `Need help? Write to ${EMAIL_CONTATO_ARESTA}.`,
      assinatura: "The Aresta Climb Team",
    },
    es: {
      acoes: {
        otp_login: {
          assunto: "Tu código de acceso a Aresta Climb",
          titulo: "Código de acceso a Aresta Climb",
          instrucao:
            "Introduce el código de 6 dígitos en la aplicación o en Aresta Editor para iniciar sesión:",
        },
        otp_login_app: {
          assunto: "Tu código de acceso a la app Aresta Climb",
          titulo: "Código de acceso a la app Aresta Climb",
          instrucao:
            "Introduce el código de 6 dígitos en la aplicación Aresta Climb para iniciar sesión:",
        },
        otp_login_editor: {
          assunto: "Tu código de acceso a Aresta Editor",
          titulo: "Código de acceso a Aresta Editor",
          instrucao:
            "Introduce el código de 6 dígitos en Aresta Editor para iniciar sesión:",
        },
        signup: {
          assunto: "Confirma tu registro en Aresta Climb",
          titulo: "Bienvenido a Aresta Climb",
          instrucao:
            "Introduce el código de 6 dígitos en la aplicación o en Aresta Editor para confirmar tu correo y activar tu cuenta:",
        },
        signup_app: {
          assunto: "Confirma tu registro en la app Aresta Climb",
          titulo: "Bienvenido a Aresta Climb",
          instrucao:
            "Introduce el código de 6 dígitos en la aplicación Aresta Climb para confirmar tu correo y activar tu cuenta:",
        },
        signup_editor: {
          assunto: "Confirma tu registro en Aresta Editor",
          titulo: "Bienvenido a Aresta Editor",
          instrucao:
            "Introduce el código de 6 dígitos en Aresta Editor para confirmar tu correo y activar tu cuenta:",
        },
        recovery: {
          assunto: "Recuperación de acceso a tu cuenta Aresta Climb",
          titulo: "Recuperación de cuenta",
          instrucao:
            "Usa el código o el enlace siguiente para recuperar el acceso a tu cuenta de Aresta Climb:",
          rotuloBotao: "Recuperar acceso",
        },
        reauthentication: {
          assunto: "Confirma tu identidad en Aresta Climb",
          titulo: "Confirmación de identidad",
          instrucao:
            "Introduce el código de verificación siguiente para confirmar esta acción en tu cuenta:",
        },
        invite: {
          assunto: "Has recibido una invitación a Aresta Climb",
          titulo: "Invitación a Aresta Climb",
          instrucao:
            "Usa el código o el enlace siguiente para aceptar la invitación y configurar tu acceso:",
          rotuloBotao: "Aceptar invitación",
        },
        email_change_simples: {
          assunto: "Confirma el cambio de correo en Aresta Climb",
          titulo: "Confirmación de nuevo correo",
          instrucao:
            "Confirma el cambio de correo electrónico de tu cuenta Aresta Climb con el código o enlace siguiente:",
          rotuloBotao: "Confirmar nuevo correo",
        },
        email_change_atual: {
          assunto: "Autoriza el cambio de correo en tu cuenta Aresta Climb",
          titulo: "Confirmación en el correo actual",
          instrucao:
            "Recibimos una solicitud para cambiar el correo de tu cuenta. Autorízala desde tu dirección actual con el código o enlace siguiente:",
          rotuloBotao: "Autorizar cambio",
        },
        email_change_novo: {
          assunto: "Confirma tu nueva dirección de correo en Aresta Climb",
          titulo: "Confirmación en el nuevo correo",
          instrucao:
            "Para completar el cambio de correo en Aresta Climb, confirma esta nueva dirección con el código o enlace siguiente:",
          rotuloBotao: "Confirmar nueva dirección",
        },
      },
      rotuloCodigo: "Tu código de verificación",
      notaLinkAlternativo:
        "Si el botón no funciona, copia y abre el enlace siguiente:",
      notaValidade:
        "Por seguridad, este código caduca automáticamente en 1 hora.",
      notaIgnorar:
        "Si no solicitaste este correo, puedes ignorarlo con seguridad.",
      rodapeDuvidas: `¿Necesitas ayuda? Escribe a ${EMAIL_CONTATO_ARESTA}.`,
      assinatura: "Equipo de Aresta Climb",
    },
    fr: {
      acoes: {
        otp_login: {
          assunto: "Votre code de connexion Aresta Climb",
          titulo: "Code de connexion Aresta Climb",
          instrucao:
            "Saisissez le code à 6 chiffres ci-dessous dans l'application ou Aresta Editor pour vous connecter :",
        },
        otp_login_app: {
          assunto: "Votre code de connexion à l'app Aresta Climb",
          titulo: "Code de connexion à l'app Aresta Climb",
          instrucao:
            "Saisissez le code à 6 chiffres ci-dessous dans l'application Aresta Climb pour vous connecter :",
        },
        otp_login_editor: {
          assunto: "Votre code de connexion Aresta Editor",
          titulo: "Code de connexion Aresta Editor",
          instrucao:
            "Saisissez le code à 6 chiffres ci-dessous dans Aresta Editor pour vous connecter :",
        },
        signup: {
          assunto: "Confirmez votre inscription sur Aresta Climb",
          titulo: "Bienvenue sur Aresta Climb",
          instrucao:
            "Saisissez le code à 6 chiffres ci-dessous dans l'application ou Aresta Editor pour confirmer votre adresse e-mail et activer votre compte :",
        },
        signup_app: {
          assunto: "Confirmez votre inscription sur l'app Aresta Climb",
          titulo: "Bienvenue sur Aresta Climb",
          instrucao:
            "Saisissez le code à 6 chiffres ci-dessous dans l'application Aresta Climb pour confirmer votre adresse e-mail et activer votre compte :",
        },
        signup_editor: {
          assunto: "Confirmez votre inscription sur Aresta Editor",
          titulo: "Bienvenue sur Aresta Editor",
          instrucao:
            "Saisissez le code à 6 chiffres ci-dessous dans Aresta Editor pour confirmer votre adresse e-mail et activer votre compte :",
        },
        recovery: {
          assunto: "Récupération d'accès à votre compte Aresta Climb",
          titulo: "Récupération de compte",
          instrucao:
            "Utilisez le code ou le lien ci-dessous pour récupérer l'accès à votre compte Aresta Climb :",
          rotuloBotao: "Récupérer l'accès",
        },
        reauthentication: {
          assunto: "Confirmez votre identité sur Aresta Climb",
          titulo: "Confirmation d'identité",
          instrucao:
            "Saisissez le code de vérification ci-dessous pour confirmer cette action sensible sur votre compte :",
        },
        invite: {
          assunto: "Vous êtes invité sur Aresta Climb",
          titulo: "Invitation à Aresta Climb",
          instrucao:
            "Utilisez le code ou le lien ci-dessous pour accepter l'invitation et créer votre accès :",
          rotuloBotao: "Accepter l'invitation",
        },
        email_change_simples: {
          assunto: "Confirmez votre changement d'e-mail sur Aresta Climb",
          titulo: "Confirmation de la nouvelle adresse",
          instrucao:
            "Confirmez la modification de l'adresse e-mail de votre compte Aresta Climb avec le code ou le lien ci-dessous :",
          rotuloBotao: "Confirmer le nouvel e-mail",
        },
        email_change_atual: {
          assunto:
            "Autorisez le changement d'e-mail de votre compte Aresta Climb",
          titulo: "Confirmation sur l'e-mail actuel",
          instrucao:
            "Nous avons reçu une demande de changement d'e-mail. Autorisez-la depuis votre adresse actuelle via le code ou le lien ci-dessous :",
          rotuloBotao: "Autoriser le changement",
        },
        email_change_novo: {
          assunto: "Confirmez votre nouvelle adresse e-mail sur Aresta Climb",
          titulo: "Confirmation sur le nouvel e-mail",
          instrucao:
            "Pour finaliser le changement d'e-mail de votre compte Aresta Climb, confirmez cette nouvelle adresse via le code ou le lien ci-dessous :",
          rotuloBotao: "Confirmer la nouvelle adresse",
        },
      },
      rotuloCodigo: "Votre code de vérification",
      notaLinkAlternativo:
        "Si le bouton ne fonctionne pas, copiez et ouvrez le lien ci-dessous :",
      notaValidade:
        "Par sécurité, ce code expire automatiquement au bout d'une heure.",
      notaIgnorar:
        "Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet e-mail.",
      rodapeDuvidas: `Besoin d'aide ? Écrivez à ${EMAIL_CONTATO_ARESTA}.`,
      assinatura: "L'équipe Aresta Climb",
    },
    de: {
      acoes: {
        otp_login: {
          assunto: "Dein Anmeldecode für Aresta Climb",
          titulo: "Anmeldecode für Aresta Climb",
          instrucao:
            "Gib den folgenden 6-stelligen Code in der App oder im Aresta Editor ein, um dich anzumelden:",
        },
        otp_login_app: {
          assunto: "Dein Anmeldecode für die Aresta Climb-App",
          titulo: "Anmeldecode für die Aresta Climb-App",
          instrucao:
            "Gib den folgenden 6-stelligen Code in der Aresta Climb-App ein, um dich anzumelden:",
        },
        otp_login_editor: {
          assunto: "Dein Anmeldecode für Aresta Editor",
          titulo: "Anmeldecode für Aresta Editor",
          instrucao:
            "Gib den folgenden 6-stelligen Code im Aresta Editor ein, um dich anzumelden:",
        },
        signup: {
          assunto: "Bestätige dein Aresta Climb-Konto",
          titulo: "Willkommen bei Aresta Climb",
          instrucao:
            "Gib den folgenden 6-stelligen Code in der App oder im Aresta Editor ein, um deine E-Mail-Adresse zu bestätigen und dein Konto zu aktivieren:",
        },
        signup_app: {
          assunto: "Bestätige dein Konto in der Aresta Climb-App",
          titulo: "Willkommen bei Aresta Climb",
          instrucao:
            "Gib den folgenden 6-stelligen Code in der Aresta Climb-App ein, um deine E-Mail-Adresse zu bestätigen und dein Konto zu aktivieren:",
        },
        signup_editor: {
          assunto: "Bestätige dein Aresta Editor-Konto",
          titulo: "Willkommen bei Aresta Editor",
          instrucao:
            "Gib den folgenden 6-stelligen Code im Aresta Editor ein, um deine E-Mail-Adresse zu bestätigen und dein Konto zu aktivieren:",
        },
        recovery: {
          assunto: "Zugang zu deinem Aresta Climb-Konto wiederherstellen",
          titulo: "Kontowiederherstellung",
          instrucao:
            "Nutze den Code oder Link unten, um wieder Zugang zu deinem Aresta Climb-Konto zu erhalten:",
          rotuloBotao: "Zugang wiederherstellen",
        },
        reauthentication: {
          assunto: "Bestätige deine Identität bei Aresta Climb",
          titulo: "Identitätsbestätigung",
          instrucao:
            "Gib den folgenden Bestätigungscode ein, um diese Aktion in deinem Konto zu autorisieren:",
        },
        invite: {
          assunto: "Einladung zu Aresta Climb",
          titulo: "Einladung zu Aresta Climb",
          instrucao:
            "Nutze den Code oder Link unten, um deine Einladung anzunehmen:",
          rotuloBotao: "Einladung annehmen",
        },
        email_change_simples: {
          assunto: "Bestätige deine neue E-Mail-Adresse bei Aresta Climb",
          titulo: "Neue E-Mail-Adresse bestätigen",
          instrucao:
            "Bestätige die Änderung deiner E-Mail-Adresse für Aresta Climb über den Code oder Link unten:",
          rotuloBotao: "Neue E-Mail bestätigen",
        },
        email_change_atual: {
          assunto: "E-Mail-Änderung für dein Aresta Climb-Konto genehmigen",
          titulo: "Bestätigung der aktuellen E-Mail",
          instrucao:
            "Wir haben eine Anfrage zur Änderung deiner E-Mail-Adresse erhalten. Bestätige sie über deine aktuelle Adresse:",
          rotuloBotao: "Änderung genehmigen",
        },
        email_change_novo: {
          assunto: "Bestätige deine neue E-Mail-Adresse bei Aresta Climb",
          titulo: "Bestätigung der neuen E-Mail",
          instrucao:
            "Um die Änderung deiner E-Mail-Adresse abzuschließen, bestätige diese neue Adresse über den Code oder Link unten:",
          rotuloBotao: "Neue Adresse bestätigen",
        },
      },
      rotuloCodigo: "Dein Bestätigungscode",
      notaLinkAlternativo:
        "Falls der Button nicht funktioniert, kopiere diesen Link in deinen Browser:",
      notaValidade:
        "Aus Sicherheitsgründen läuft dieser Code nach 1 Stunde automatisch ab.",
      notaIgnorar:
        "Falls du diese E-Mail nicht angefordert hast, kannst du sie einfach ignorieren.",
      rodapeDuvidas: `Brauchst du Hilfe? Schreib an ${EMAIL_CONTATO_ARESTA}.`,
      assinatura: "Dein Aresta Climb-Team",
    },
    it: {
      acoes: {
        otp_login: {
          assunto: "Il tuo codice di accesso ad Aresta Climb",
          titulo: "Codice di accesso ad Aresta Climb",
          instrucao:
            "Inserisci il codice a 6 cifre qui sotto nell'app o in Aresta Editor per accedere al tuo account:",
        },
        otp_login_app: {
          assunto: "Il tuo codice di accesso all'app Aresta Climb",
          titulo: "Codice di accesso all'app Aresta Climb",
          instrucao:
            "Inserisci il codice a 6 cifre qui sotto nell'app Aresta Climb per accedere al tuo account:",
        },
        otp_login_editor: {
          assunto: "Il tuo codice di accesso ad Aresta Editor",
          titulo: "Codice di accesso ad Aresta Editor",
          instrucao:
            "Inserisci il codice a 6 cifre qui sotto in Aresta Editor per accedere al tuo account:",
        },
        signup: {
          assunto: "Conferma la registrazione su Aresta Climb",
          titulo: "Benvenuto su Aresta Climb",
          instrucao:
            "Inserisci il codice a 6 cifre qui sotto nell'app o in Aresta Editor per confermare il tuo indirizzo email e attivare l'account:",
        },
        signup_app: {
          assunto: "Conferma la registrazione sull'app Aresta Climb",
          titulo: "Benvenuto su Aresta Climb",
          instrucao:
            "Inserisci il codice a 6 cifre qui sotto nell'app Aresta Climb per confermare il tuo indirizzo email e attivare l'account:",
        },
        signup_editor: {
          assunto: "Conferma la registrazione su Aresta Editor",
          titulo: "Benvenuto su Aresta Editor",
          instrucao:
            "Inserisci il codice a 6 cifre qui sotto in Aresta Editor per confermare il tuo indirizzo email e attivare l'account:",
        },
        recovery: {
          assunto: "Recupero accesso al tuo account Aresta Climb",
          titulo: "Recupero account",
          instrucao:
            "Usa il codice o il link qui sotto per recuperare l'accesso al tuo account Aresta Climb:",
          rotuloBotao: "Recupera accesso",
        },
        reauthentication: {
          assunto: "Conferma la tua identità su Aresta Climb",
          titulo: "Conferma identità",
          instrucao:
            "Inserisci il codice di verifica qui sotto per confermare questa operazione sul tuo account:",
        },
        invite: {
          assunto: "Sei stato invitato su Aresta Climb",
          titulo: "Invito ad Aresta Climb",
          instrucao:
            "Usa il codice o il link qui sotto per accettare l'invito e configurare l'accesso:",
          rotuloBotao: "Accetta invito",
        },
        email_change_simples: {
          assunto: "Conferma il cambio email su Aresta Climb",
          titulo: "Conferma nuovo indirizzo email",
          instrucao:
            "Conferma la modifica dell'indirizzo email del tuo account Aresta Climb usando il codice o il link qui sotto:",
          rotuloBotao: "Conferma nuova email",
        },
        email_change_atual: {
          assunto: "Autorizza il cambio email del tuo account Aresta Climb",
          titulo: "Conferma sull'email attuale",
          instrucao:
            "Abbiamo ricevuto una richiesta per cambiare l'email del tuo account. Autorizzala dal tuo indirizzo attuale:",
          rotuloBotao: "Autorizza cambio email",
        },
        email_change_novo: {
          assunto: "Conferma il tuo nuovo indirizzo email su Aresta Climb",
          titulo: "Conferma sulla nuova email",
          instrucao:
            "Per completare il cambio email del tuo account Aresta Climb, conferma questo nuovo indirizzo:",
          rotuloBotao: "Conferma nuovo indirizzo",
        },
      },
      rotuloCodigo: "Il tuo codice di verifica",
      notaLinkAlternativo:
        "Se il pulsante non funziona, copia e apri il link seguente:",
      notaValidade:
        "Per sicurezza, questo codice scade automaticamente entro 1 ora.",
      notaIgnorar:
        "Se non hai richiesto questa email, puoi ignorarla in tutta sicurezza.",
      rodapeDuvidas: `Hai bisogno di aiuto? Scrivi a ${EMAIL_CONTATO_ARESTA}.`,
      assinatura: "Il team di Aresta Climb",
    },
    nl: {
      acoes: {
        otp_login: {
          assunto: "Je inlogcode voor Aresta Climb",
          titulo: "Inlogcode voor Aresta Climb",
          instrucao:
            "Voer de onderstaande 6-cijferige code in de app of Aresta Editor in om in te loggen:",
        },
        otp_login_app: {
          assunto: "Je inlogcode voor de Aresta Climb-app",
          titulo: "Inlogcode voor de Aresta Climb-app",
          instrucao:
            "Voer de onderstaande 6-cijferige code in de Aresta Climb-app in om in te loggen:",
        },
        otp_login_editor: {
          assunto: "Je inlogcode voor Aresta Editor",
          titulo: "Inlogcode voor Aresta Editor",
          instrucao:
            "Voer de onderstaande 6-cijferige code in Aresta Editor in om in te loggen:",
        },
        signup: {
          assunto: "Bevestig je Aresta Climb-account",
          titulo: "Welkom bij Aresta Climb",
          instrucao:
            "Voer de onderstaande 6-cijferige code in de app of Aresta Editor in om je e-mailadres te bevestigen en je account te activeren:",
        },
        signup_app: {
          assunto: "Bevestig je account in de Aresta Climb-app",
          titulo: "Welkom bij Aresta Climb",
          instrucao:
            "Voer de onderstaande 6-cijferige code in de Aresta Climb-app in om je e-mailadres te bevestigen en je account te activeren:",
        },
        signup_editor: {
          assunto: "Bevestig je Aresta Editor-account",
          titulo: "Welkom bij Aresta Editor",
          instrucao:
            "Voer de onderstaande 6-cijferige code in Aresta Editor in om je e-mailadres te bevestigen en je account te activeren:",
        },
        recovery: {
          assunto: "Herstel de toegang tot je Aresta Climb-account",
          titulo: "Accountherstel",
          instrucao:
            "Gebruik de onderstaande code of link om weer toegang te krijgen tot je Aresta Climb-account:",
          rotuloBotao: "Toegang herstellen",
        },
        reauthentication: {
          assunto: "Bevestig je identiteit op Aresta Climb",
          titulo: "Identiteitsbevestiging",
          instrucao:
            "Voer de onderstaande verificatiecode in om deze actie op je account te bevestigen:",
        },
        invite: {
          assunto: "Je bent uitgenodigd voor Aresta Climb",
          titulo: "Uitnodiging voor Aresta Climb",
          instrucao:
            "Gebruik de onderstaande code of link om je uitnodiging te accepteren:",
          rotuloBotao: "Uitnodiging accepteren",
        },
        email_change_simples: {
          assunto: "Bevestig je e-mailwijziging bij Aresta Climb",
          titulo: "Nieuw e-mailadres bevestigen",
          instrucao:
            "Bevestig de wijziging van het e-mailadres voor je Aresta Climb-account met de onderstaande code of link:",
          rotuloBotao: "Nieuwe e-mail bevestigen",
        },
        email_change_atual: {
          assunto: "Keur de e-mailwijziging van je Aresta Climb-account goed",
          titulo: "Bevestiging op huidig e-mailadres",
          instrucao:
            "We hebben een verzoek ontvangen om het e-mailadres van je account te wijzigen. Keur dit goed vanaf je huidige adres:",
          rotuloBotao: "Wijziging goedkeuren",
        },
        email_change_novo: {
          assunto: "Bevestig je nieuwe e-mailadres bij Aresta Climb",
          titulo: "Bevestiging op nieuw e-mailadres",
          instrucao:
            "Bevestig dit nieuwe adres via de onderstaande code of link om de wijziging te voltooien:",
          rotuloBotao: "Nieuw adres bevestigen",
        },
      },
      rotuloCodigo: "Je verificatiecode",
      notaLinkAlternativo: "Werkt de knop niet? Kopieer en open deze link:",
      notaValidade:
        "Om veiligheidsredenen verloopt deze code automatisch binnen 1 uur.",
      notaIgnorar:
        "Heb je deze e-mail niet aangevraagd? Dan kun je hem veilig negeren.",
      rodapeDuvidas: `Hulp nodig? Mail naar ${EMAIL_CONTATO_ARESTA}.`,
      assinatura: "Het Aresta Climb-team",
    },
    ja: {
      acoes: {
        otp_login: {
          assunto: "Aresta Climb ログイン用認証コード",
          titulo: "Aresta Climb ログインコード",
          instrucao:
            "アプリまたは Aresta Editor に以下の6桁のコードを入力してログインしてください。",
        },
        otp_login_app: {
          assunto: "Aresta Climb アプリ ログイン用認証コード",
          titulo: "Aresta Climb アプリ ログインコード",
          instrucao:
            "Aresta Climb アプリに以下の6桁のコードを入力してログインしてください。",
        },
        otp_login_editor: {
          assunto: "Aresta Editor ログイン用認証コード",
          titulo: "Aresta Editor ログインコード",
          instrucao:
            "Aresta Editor に以下の6桁のコードを入力してログインしてください。",
        },
        signup: {
          assunto: "Aresta Climb アカウント登録の確認",
          titulo: "Aresta Climb へようこそ",
          instrucao:
            "メールアドレスを確認してアカウントを有効化するため、アプリまたは Aresta Editor に以下の6桁のコードを入力してください。",
        },
        signup_app: {
          assunto: "Aresta Climb アプリ アカウント登録の確認",
          titulo: "Aresta Climb へようこそ",
          instrucao:
            "メールアドレスを確認してアカウントを有効化するため、Aresta Climb アプリに以下の6桁のコードを入力してください。",
        },
        signup_editor: {
          assunto: "Aresta Editor アカウント登録の確認",
          titulo: "Aresta Editor へようこそ",
          instrucao:
            "メールアドレスを確認してアカウントを有効化するため、Aresta Editor に以下の6桁のコードを入力してください。",
        },
        recovery: {
          assunto: "Aresta Climb アカウントへのアクセス回復",
          titulo: "アカウントの回復",
          instrucao:
            "Aresta Climb アカウントへのアクセスを回復するには、以下のコードまたはリンクをご利用ください。",
          rotuloBotao: "アクセスを回復する",
        },
        reauthentication: {
          assunto: "Aresta Climb 本人確認コード",
          titulo: "本人確認",
          instrucao:
            "アカウントの操作を完了するため、以下の確認コードを入力してください。",
        },
        invite: {
          assunto: "Aresta Climb への招待が届いています",
          titulo: "Aresta Climb への招待",
          instrucao:
            "招待を受け入れてアクセスを設定するには、以下のコードまたはリンクをご利用ください。",
          rotuloBotao: "招待を受け入れる",
        },
        email_change_simples: {
          assunto: "Aresta Climb メールアドレス変更の確認",
          titulo: "新しいメールアドレスの確認",
          instrucao:
            "以下のコードまたはリンクから Aresta Climb アカウントのメールアドレス変更を確認してください。",
          rotuloBotao: "新しいメールアドレスを確認",
        },
        email_change_atual: {
          assunto: "Aresta Climb メールアドレス変更の承認（現在のアドレス）",
          titulo: "現在のメールアドレスでの確認",
          instrucao:
            "アカウントのメールアドレス変更リクエストを受け付けました。現在のアドレスから以下のコードまたはリンクで承認してください。",
          rotuloBotao: "変更を承認する",
        },
        email_change_novo: {
          assunto: "Aresta Climb 新しいメールアドレスの確認",
          titulo: "新しいメールアドレスでの確認",
          instrucao:
            "メールアドレスの変更を完了するため、以下のコードまたはリンクからこの新しいアドレスを確認してください。",
          rotuloBotao: "新しいアドレスを確認",
        },
      },
      rotuloCodigo: "認証コード",
      notaLinkAlternativo:
        "ボタンが開かない場合は、以下のリンクをコピーしてブラウザで開いてください。",
      notaValidade:
        "セキュリティのため、このコードは1時間以内に自動的に期限切れになります。",
      notaIgnorar:
        "このメールに心当たりがない場合は、このまま破棄してください。",
      rodapeDuvidas:
        `ご不明な点は ${EMAIL_CONTATO_ARESTA} までお問い合わせください。`,
      assinatura: "Aresta Climb チーム",
    },
    ar: {
      acoes: {
        otp_login: {
          assunto: "رمز الدخول الخاص بك إلى Aresta Climb",
          titulo: "رمز الدخول إلى Aresta Climb",
          instrucao:
            "أدخل الرمز المكون من 6 أرقام أدناه في التطبيق أو في Aresta Editor لتسجيل الدخول إلى حسابك:",
        },
        otp_login_app: {
          assunto: "رمز الدخول الخاص بك إلى تطبيق Aresta Climb",
          titulo: "رمز الدخول إلى تطبيق Aresta Climb",
          instrucao:
            "أدخل الرمز المكون من 6 أرقام أدناه في تطبيق Aresta Climb لتسجيل الدخول إلى حسابك:",
        },
        otp_login_editor: {
          assunto: "رمز الدخول الخاص بك إلى Aresta Editor",
          titulo: "رمز الدخول إلى Aresta Editor",
          instrucao:
            "أدخل الرمز المكون من 6 أرقام أدناه في Aresta Editor لتسجيل الدخول إلى حسابك:",
        },
        signup: {
          assunto: "تأكيد تسجيلك في Aresta Climb",
          titulo: "مرحبًا بك في Aresta Climb",
          instrucao:
            "أدخل الرمز المكون من 6 أرقام أدناه في التطبيق أو في Aresta Editor لتأكيد بريدك الإلكتروني وتفعيل حسابك:",
        },
        signup_app: {
          assunto: "تأكيد تسجيلك في تطبيق Aresta Climb",
          titulo: "مرحبًا بك في Aresta Climb",
          instrucao:
            "أدخل الرمز المكون من 6 أرقام أدناه في تطبيق Aresta Climb لتأكيد بريدك الإلكتروني وتفعيل حسابك:",
        },
        signup_editor: {
          assunto: "تأكيد تسجيلك في Aresta Editor",
          titulo: "مرحبًا بك في Aresta Editor",
          instrucao:
            "أدخل الرمز المكون من 6 أرقام أدناه في Aresta Editor لتأكيد بريدك الإلكتروني وتفعيل حسابك:",
        },
        recovery: {
          assunto: "استعادة الوصول إلى حسابك في Aresta Climb",
          titulo: "استعادة الحساب",
          instrucao:
            "استخدم الرمز أو الرابط أدناه لاستعادة الوصول إلى حسابك في Aresta Climb:",
          rotuloBotao: "استعادة الوصول",
        },
        reauthentication: {
          assunto: "تأكيد هويتك في Aresta Climb",
          titulo: "تأكيد الهوية",
          instrucao: "أدخل رمز التحقق أدناه لتأكيد هذا الإجراء في حسابك:",
        },
        invite: {
          assunto: "لقد تلقيت دعوة للانضمام إلى Aresta Climb",
          titulo: "دعوة إلى Aresta Climb",
          instrucao: "استخدم الرمز أو الرابط أدناه لقبول الدعوة وإعداد حسابك:",
          rotuloBotao: "قبول الدعوة",
        },
        email_change_simples: {
          assunto: "تأكيد تغيير البريد الإلكتروني في Aresta Climb",
          titulo: "تأكيد البريد الإلكتروني الجديد",
          instrucao:
            "أكد تغيير عنوان البريد الإلكتروني لحسابك في Aresta Climb باستخدام الرمز أو الرابط أدناه:",
          rotuloBotao: "تأكيد البريد الجديد",
        },
        email_change_atual: {
          assunto: "الموافقة على تغيير البريد الإلكتروني لحسابك في Aresta Climb",
          titulo: "التأكيد عبر البريد الحالي",
          instrucao:
            "تلقينا طلبًا لتغيير البريد الإلكتروني لحسابك. وافق على الطلب من عنوانك الحالي باستخدام الرمز أو الرابط أدناه:",
          rotuloBotao: "الموافقة على التغيير",
        },
        email_change_novo: {
          assunto: "تأكيد بريدك الإلكتروني الجديد في Aresta Climb",
          titulo: "التأكيد عبر البريد الجديد",
          instrucao:
            "لإكمال تغيير البريد الإلكتروني لحسابك في Aresta Climb، أكد هذا العنوان الجديد باستخدام الرمز أو الرابط أدناه:",
          rotuloBotao: "تأكيد العنوان الجديد",
        },
      },
      rotuloCodigo: "رمز التحقق الخاص بك",
      notaLinkAlternativo:
        "إذا لم يعمل الزر، انسخ الرابط التالي وافتحه في المتصفح:",
      notaValidade:
        "لحماية حسابك، تنتهي صلاحية هذا الرمز تلقائيًا خلال ساعة واحدة.",
      notaIgnorar: "إذا لم تطلب هذا البريد الإلكتروني، يمكنك تجاهله بأمان.",
      rodapeDuvidas:
        `هل تحتاج إلى مساعدة؟ تواصل معنا عبر ${EMAIL_CONTATO_ARESTA}.`,
      assinatura: "فريق Aresta Climb",
    },
  };

export function listarIdiomasTemplateEmailAuth(): readonly IdiomaOficialAresta[] {
  return Object.keys(DICIONARIOS_EMAIL_AUTH) as IdiomaOficialAresta[];
}

export function acoesSuportadasEmailAuth(): readonly AcaoEmailAuthSuportada[] {
  return ACOES_SUPORTADAS;
}

function escaparHtml(texto: string): string {
  return texto
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function normalizarTagBaseParaOficial(valor: string): IdiomaOficialAresta {
  const base = valor.split(/[-_]/)[0].toLowerCase();
  if (CONJUNTO_IDIOMAS_OFICIAIS.has(base)) {
    return base as IdiomaOficialAresta;
  }
  return "pt";
}

/**
 * Resolve o idioma do e-mail seguindo a cascata fechada da PMA-0055 §3.1:
 * 1. `public.perfis.idioma_preferido` (quando preenchido; se fora dos 9 oficiais -> `"pt"`);
 * 2. `user.user_metadata.idioma_preferido` (quando perfil ausente/vazio);
 * 3. Fallback obrigatório: `"pt"` (`pt-BR`), jamais `"en"`.
 */
export function resolverIdiomaEmailAuth(
  idiomaPerfil: string | null | undefined,
  idiomaMetadados: string | null | undefined,
): IdiomaOficialAresta {
  const perfilLimpo = idiomaPerfil?.trim() ?? "";
  if (perfilLimpo) {
    return normalizarTagBaseParaOficial(perfilLimpo);
  }
  const metaLimpo = idiomaMetadados?.trim() ?? "";
  if (metaLimpo) {
    return normalizarTagBaseParaOficial(metaLimpo);
  }
  return "pt";
}

function validarUrlRedirectSegura(
  urlBruta: string | null | undefined,
): string | null {
  const limpo = urlBruta?.trim() ?? "";
  if (!limpo) {
    return null;
  }
  try {
    const analisada = new URL(limpo);
    if (analisada.protocol === "https:" || analisada.protocol === "http:") {
      return analisada.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function construirLinkVerificacao(opcoes: {
  supabaseUrl: string;
  tokenHash: string;
  tipoVerificacao: "email_change" | "invite" | "recovery";
  redirectTo: string | null | undefined;
}): string {
  const base = opcoes.supabaseUrl.trim().replace(/\/+$/, "");
  const params = new URLSearchParams({
    token: opcoes.tokenHash,
    type: opcoes.tipoVerificacao,
  });
  const redirectSeguro = validarUrlRedirectSegura(opcoes.redirectTo);
  if (redirectSeguro) {
    params.set("redirect_to", redirectSeguro);
  }
  return `${base}${ROTA_VERIFICAR_OTP_AUTH}?${params.toString()}`;
}

function renderizarMensagemEmail(opcoes: {
  idioma: IdiomaOficialAresta;
  variante: VarianteConteudoEmail;
  codigoOtp: string | null;
  linkConfirmacao: string | null;
}): { assunto: string; html: string; texto: string } {
  const meta = MAPA_METADADOS_IDIOMA.get(opcoes.idioma)!;
  const dic = DICIONARIOS_EMAIL_AUTH[opcoes.idioma];
  const bloco = dic.acoes[opcoes.variante];
  const dir = meta.eh_rtl ? "rtl" : "ltr";
  const alinhamento = meta.eh_rtl ? "right" : "left";

  const linhasTexto: string[] = [bloco.titulo, "", bloco.instrucao];
  if (opcoes.codigoOtp) {
    linhasTexto.push("", `${dic.rotuloCodigo}: ${opcoes.codigoOtp}`);
  }
  if (opcoes.linkConfirmacao) {
    linhasTexto.push("", `${dic.notaLinkAlternativo}`, opcoes.linkConfirmacao);
  }
  linhasTexto.push(
    "",
    dic.notaValidade,
    dic.notaIgnorar,
    "",
    dic.rodapeDuvidas,
    dic.assinatura,
  );

  const blocoCodigoHtml = opcoes.codigoOtp
    ? `<div style="margin:20px 0;padding:16px 20px;background:#f3f4f6;border-radius:10px;text-align:center;">
      <div style="font-size:12px;color:#4b5563;margin-bottom:8px;">${
      escaparHtml(dic.rotuloCodigo)
    }</div>
      <div dir="ltr" style="direction:ltr;unicode-bidi:isolate;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:30px;font-weight:700;letter-spacing:6px;color:#111827;">${
      escaparHtml(opcoes.codigoOtp)
    }</div>
    </div>`
    : "";

  const blocoLinkHtml = opcoes.linkConfirmacao
    ? `<div style="margin:20px 0;text-align:center;">
      <a href="${
      escaparHtml(opcoes.linkConfirmacao)
    }" style="display:inline-block;padding:12px 24px;background:#166534;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;">${
      escaparHtml(bloco.rotuloBotao!)
    }</a>
    </div>
    <p style="font-size:12px;color:#4b5563;word-break:break-all;">${
      escaparHtml(dic.notaLinkAlternativo)
    }<br><a href="${
      escaparHtml(opcoes.linkConfirmacao)
    }" style="color:#166534;">${escaparHtml(opcoes.linkConfirmacao)}</a></p>`
    : "";

  const html = `<!doctype html>
<html lang="${meta.codigo_bcp47}" dir="${dir}">
<head>
  <meta charset="utf-8">
  <title>${escaparHtml(bloco.assunto)}</title>
</head>
<body style="margin:0;padding:0;background:#ffffff;color:#1f2937;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div role="presentation" lang="${meta.codigo_bcp47}" dir="${dir}" style="direction:${dir};text-align:${alinhamento};line-height:1.6;max-width:600px;margin:0 auto;padding:24px;">
    <h1 style="font-size:20px;margin:0 0 12px;color:#111827;">${
    escaparHtml(bloco.titulo)
  }</h1>
    <p style="margin:0 0 16px;">${escaparHtml(bloco.instrucao)}</p>
    ${blocoCodigoHtml}
    ${blocoLinkHtml}
    <p style="font-size:13px;color:#4b5563;margin:16px 0 6px;">${
    escaparHtml(dic.notaValidade)
  }</p>
    <p style="font-size:13px;color:#4b5563;margin:0 0 16px;">${
    escaparHtml(dic.notaIgnorar)
  }</p>
    <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0;">
    <p style="font-size:12px;color:#6b7280;margin:0 0 6px;">${
    escaparHtml(dic.rodapeDuvidas)
  }</p>
    <p style="font-size:13px;margin:0;"><strong>${
    escaparHtml(dic.assinatura)
  }</strong></p>
  </div>
</body>
</html>`;

  return {
    assunto: bloco.assunto,
    html,
    texto: linhasTexto.join("\n"),
  };
}

function limparTexto(valor: string | null | undefined): string | null {
  const limpo = valor?.trim() ?? "";
  return limpo.length > 0 ? limpo : null;
}

function resolverVarianteSomenteOtp(
  acao: "magiclink" | "email" | "signup" | "reauthentication",
  origem: OrigemEmailAuth,
): VarianteConteudoEmail {
  if (acao === "reauthentication") {
    return "reauthentication";
  }
  if (acao === "signup") {
    if (origem === ORIGEM_EMAIL_AUTH_APP) return "signup_app";
    if (origem === ORIGEM_EMAIL_AUTH_EDITOR) return "signup_editor";
    return "signup";
  }
  if (origem === ORIGEM_EMAIL_AUTH_APP) return "otp_login_app";
  if (origem === ORIGEM_EMAIL_AUTH_EDITOR) return "otp_login_editor";
  return "otp_login";
}

/**
 * Valida o evento do Supabase Send Email Auth Hook e produz 1 despacho (ou 2 no
 * *Secure Email Change* duplo) prontos para envio concorrente no Resend.
 */
export function montarDespachosEmailAuth(
  opcoes: OpcoesMontarDespachosEmailAuth,
): DespachoEmailAuth[] {
  const { evento, idiomaPerfil, supabaseUrl, webhookId } = opcoes;
  const acaoBruta = evento.email_data.email_action_type.trim().toLowerCase();
  if (!CONJUNTO_ACOES_SUPORTADAS.has(acaoBruta)) {
    throw new ErroPayloadEmailAuth(
      "acao_nao_suportada",
      `Tipo de ação de e-mail não suportado: '${acaoBruta}'.`,
    );
  }
  const acao = acaoBruta as AcaoEmailAuthSuportada;
  const idioma = resolverIdiomaEmailAuth(
    idiomaPerfil,
    evento.user.user_metadata?.idioma_preferido,
  );

  const emailAtual = limparTexto(evento.user.email);
  const emailNovo = limparTexto(evento.user.new_email);
  const token = limparTexto(evento.email_data.token);
  const tokenHash = limparTexto(evento.email_data.token_hash);
  const tokenNew = limparTexto(evento.email_data.token_new);
  const tokenHashNew = limparTexto(evento.email_data.token_hash_new);

  // 1. Ações estritamente somente-OTP (jamais emitem /auth/v1/verify)
  if (
    acao === "magiclink" ||
    acao === "email" ||
    acao === "signup" ||
    acao === "reauthentication"
  ) {
    if (!emailAtual) {
      throw new ErroPayloadEmailAuth(
        "destinatario_ausente",
        "Endereço de e-mail do destinatário ausente no evento.",
      );
    }
    if (!token) {
      throw new ErroPayloadEmailAuth(
        "token_otp_ausente",
        `Código OTP obrigatório ausente para ação '${acao}'.`,
      );
    }
    const origem = classificarOrigemEmailAuth(evento.email_data.redirect_to);
    const variante = resolverVarianteSomenteOtp(acao, origem);
    const renderizado = renderizarMensagemEmail({
      idioma,
      variante,
      codigoOtp: token,
      linkConfirmacao: null,
    });
    return [
      {
        idiomaResolvido: idioma,
        acao,
        chaveIdempotencia: `auth-email-${webhookId}`,
        destinatarioEmail: emailAtual,
        ...renderizado,
      },
    ];
  }

  // 2. Troca de e-mail (simples ou duplo Secure Email Change com mapeamento invertido)
  if (acao === "email_change") {
    const ehDuplo = Boolean(
      emailAtual && emailNovo && (tokenNew || tokenHashNew),
    );
    if (ehDuplo) {
      const temCredencialAtual = Boolean(token || tokenHashNew);
      const temCredencialNovo = Boolean(tokenNew || tokenHash);
      if (!temCredencialAtual || !temCredencialNovo) {
        throw new ErroPayloadEmailAuth(
          "credenciais_email_change_incompletas",
          "Credenciais incompletas para confirmação dupla de troca de e-mail.",
        );
      }

      const linkAtual = tokenHashNew
        ? construirLinkVerificacao({
          supabaseUrl,
          tokenHash: tokenHashNew,
          tipoVerificacao: "email_change",
          redirectTo: evento.email_data.redirect_to,
        })
        : null;
      const linkNovo = tokenHash
        ? construirLinkVerificacao({
          supabaseUrl,
          tokenHash,
          tipoVerificacao: "email_change",
          redirectTo: evento.email_data.redirect_to,
        })
        : null;

      const msgAtual = renderizarMensagemEmail({
        idioma,
        variante: "email_change_atual",
        codigoOtp: token,
        linkConfirmacao: linkAtual,
      });
      const msgNovo = renderizarMensagemEmail({
        idioma,
        variante: "email_change_novo",
        codigoOtp: tokenNew,
        linkConfirmacao: linkNovo,
      });

      return [
        {
          idiomaResolvido: idioma,
          acao,
          chaveIdempotencia: `auth-email-${webhookId}-atual`,
          destinatarioEmail: emailAtual!,
          ...msgAtual,
        },
        {
          idiomaResolvido: idioma,
          acao,
          chaveIdempotencia: `auth-email-${webhookId}-novo`,
          destinatarioEmail: emailNovo!,
          ...msgNovo,
        },
      ];
    }

    const destinatarioSimples = emailNovo ?? emailAtual;
    if (!destinatarioSimples) {
      throw new ErroPayloadEmailAuth(
        "destinatario_ausente",
        "Endereço de e-mail ausente para confirmação de troca de e-mail.",
      );
    }
    if (!token && !tokenHash) {
      throw new ErroPayloadEmailAuth(
        "credenciais_ausentes",
        "Token ou token_hash obrigatório ausente para ação 'email_change'.",
      );
    }
    const linkSimples = tokenHash
      ? construirLinkVerificacao({
        supabaseUrl,
        tokenHash,
        tipoVerificacao: "email_change",
        redirectTo: evento.email_data.redirect_to,
      })
      : null;
    const msgSimples = renderizarMensagemEmail({
      idioma,
      variante: "email_change_simples",
      codigoOtp: token,
      linkConfirmacao: linkSimples,
    });
    return [
      {
        idiomaResolvido: idioma,
        acao,
        chaveIdempotencia: `auth-email-${webhookId}`,
        destinatarioEmail: destinatarioSimples,
        ...msgSimples,
      },
    ];
  }

  // 3. Demais ações com link de confirmação (`recovery` e `invite`)
  if (!emailAtual) {
    throw new ErroPayloadEmailAuth(
      "destinatario_ausente",
      "Endereço de e-mail do destinatário ausente no evento.",
    );
  }
  if (!token && !tokenHash) {
    throw new ErroPayloadEmailAuth(
      "credenciais_ausentes",
      `Token ou token_hash obrigatório ausente para ação '${acao}'.`,
    );
  }
  const linkConfirmacao = tokenHash
    ? construirLinkVerificacao({
      supabaseUrl,
      tokenHash,
      tipoVerificacao: acao,
      redirectTo: evento.email_data.redirect_to,
    })
    : null;
  const renderizado = renderizarMensagemEmail({
    idioma,
    variante: acao,
    codigoOtp: token,
    linkConfirmacao,
  });
  return [
    {
      idiomaResolvido: idioma,
      acao,
      chaveIdempotencia: `auth-email-${webhookId}`,
      destinatarioEmail: emailAtual,
      ...renderizado,
    },
  ];
}

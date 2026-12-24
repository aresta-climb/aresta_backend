// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  IDIOMAS_OFICIAIS_ARESTA,
  type IdiomaOficialAresta,
} from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";

/**
 * E-mail transacional renderizado de confirmação de exclusão definitiva de conta.
 */
export interface EmailConfirmacaoExclusao {
  idiomaResolvido: string;
  assunto: string;
  html: string;
  texto: string;
}

interface CopiaIdiomaExclusao {
  assunto: string;
  saudacaoComNome: (nome: string) => string;
  saudacaoSemNome: string;
  paragrafoPrincipal: string;
  paragrafoDadosRemovidos: string;
  paragrafoRetorno: string;
  rodapeDuvidas: string;
  assinatura: string;
}

const CONJUNTO_IDIOMAS_OFICIAIS = new Set<string>(IDIOMAS_OFICIAIS_ARESTA);
const EMAIL_CONTATO_ARESTA = "contato@arestaclimb.com";

const COPIAS_POR_IDIOMA: Record<IdiomaOficialAresta, CopiaIdiomaExclusao> = {
  pt: {
    assunto: "Sua conta no Aresta Climb foi excluída definitivamente",
    saudacaoComNome: (nome) => `Olá, ${nome},`,
    saudacaoSemNome: "Olá,",
    paragrafoPrincipal:
      "Confirmamos que o período de carência de 7 dias foi concluído e a sua conta no Aresta Climb foi excluída de forma definitiva.",
    paragrafoDadosRemovidos:
      "Todos os dados associados à sua conta — incluindo perfil, foto de avatar, cadenas, votos, comentários e alertas de segurança — foram removidos definitivamente dos nossos servidores.",
    paragrafoRetorno:
      "Caso deseje voltar a escalar com a gente no futuro, você poderá criar uma nova conta a qualquer momento.",
    rodapeDuvidas:
      `Se tiver qualquer dúvida sobre privacidade ou proteção de dados, responda a este e-mail ou escreva para ${EMAIL_CONTATO_ARESTA}.`,
    assinatura: "Equipe Aresta Climb",
  },
  en: {
    assunto: "Your Aresta Climb account has been permanently deleted",
    saudacaoComNome: (nome) => `Hello ${nome},`,
    saudacaoSemNome: "Hello,",
    paragrafoPrincipal:
      "We confirm that the 7-day grace period has ended and your Aresta Climb account has been permanently deleted.",
    paragrafoDadosRemovidos:
      "All data associated with your account — including your profile, avatar photo, ticks, votes, comments, and safety alerts — has been permanently removed from our servers.",
    paragrafoRetorno:
      "If you ever want to climb with us again in the future, you are welcome to create a new account at any time.",
    rodapeDuvidas:
      `If you have any questions about privacy or data protection, reply to this email or contact ${EMAIL_CONTATO_ARESTA}.`,
    assinatura: "The Aresta Climb Team",
  },
  es: {
    assunto: "Tu cuenta de Aresta Climb ha sido eliminada definitivamente",
    saudacaoComNome: (nome) => `Hola, ${nome}:`,
    saudacaoSemNome: "Hola:",
    paragrafoPrincipal:
      "Confirmamos que finalizó el período de gracia de 7 días y que tu cuenta de Aresta Climb ha sido eliminada de forma definitiva.",
    paragrafoDadosRemovidos:
      "Todos los datos asociados a tu cuenta —incluidos tu perfil, foto de avatar, encadenes, votos, comentarios y alertas de seguridad— se han eliminado permanentemente de nuestros servidores.",
    paragrafoRetorno:
      "Si en el futuro deseas volver a escalar con nosotros, podrás crear una cuenta nueva en cualquier momento.",
    rodapeDuvidas:
      `Si tienes alguna consulta sobre privacidad o protección de datos, responde a este correo o escribe a ${EMAIL_CONTATO_ARESTA}.`,
    assinatura: "Equipo de Aresta Climb",
  },
  fr: {
    assunto: "Votre compte Aresta Climb a été définitivement supprimé",
    saudacaoComNome: (nome) => `Bonjour ${nome},`,
    saudacaoSemNome: "Bonjour,",
    paragrafoPrincipal:
      "Nous confirmons que le délai de grâce de 7 jours est arrivé à son terme et que votre compte Aresta Climb a été définitivement supprimé.",
    paragrafoDadosRemovidos:
      "Toutes les données associées à votre compte — y compris votre profil, photo d'avatar, réalisations, votes, commentaires et alertes de sécurité — ont été définitivement supprimées de nos serveurs.",
    paragrafoRetorno:
      "Si vous souhaitez revenir grimper avec nous à l'avenir, vous pourrez créer un nouveau compte à tout moment.",
    rodapeDuvidas:
      `Pour toute question relative à la confidentialité ou à la protection des données, répondez à cet e-mail ou écrivez à ${EMAIL_CONTATO_ARESTA}.`,
    assinatura: "L'équipe Aresta Climb",
  },
  de: {
    assunto: "Dein Aresta Climb-Konto wurde endgültig gelöscht",
    saudacaoComNome: (nome) => `Hallo ${nome},`,
    saudacaoSemNome: "Hallo,",
    paragrafoPrincipal:
      "Wir bestätigen, dass die 7-tägige Widerrufsfrist abgelaufen ist und dein Aresta Climb-Konto endgültig gelöscht wurde.",
    paragrafoDadosRemovidos:
      "Alle mit deinem Konto verknüpften Daten — einschließlich Profil, Avatarbild, Begehungen, Bewertungen, Kommentaren und Sicherheitswarnungen — wurden dauerhaft von unseren Servern entfernt.",
    paragrafoRetorno:
      "Falls du in Zukunft wieder mit uns klettern möchtest, kannst du jederzeit ein neues Konto erstellen.",
    rodapeDuvidas:
      `Bei Fragen zum Datenschutz antworte einfach auf diese E-Mail oder schreibe an ${EMAIL_CONTATO_ARESTA}.`,
    assinatura: "Dein Aresta Climb-Team",
  },
  it: {
    assunto: "Il tuo account Aresta Climb è stato eliminato definitivamente",
    saudacaoComNome: (nome) => `Ciao ${nome},`,
    saudacaoSemNome: "Ciao,",
    paragrafoPrincipal:
      "Confermiamo che il periodo di grazia di 7 giorni è terminato e il tuo account Aresta Climb è stato eliminato definitivamente.",
    paragrafoDadosRemovidos:
      "Tutti i dati associati al tuo account — inclusi profilo, foto avatar, salite, voti, commenti e avvisi di sicurezza — sono stati rimossi in modo permanente dai nostri server.",
    paragrafoRetorno:
      "Se in futuro vorrai tornare ad arrampicare con noi, potrai creare un nuovo account in qualsiasi momento.",
    rodapeDuvidas:
      `Per qualsiasi domanda su privacy o protezione dei dati, rispondi a questa email o scrivi a ${EMAIL_CONTATO_ARESTA}.`,
    assinatura: "Il team di Aresta Climb",
  },
  nl: {
    assunto: "Je Aresta Climb-account is definitief verwijderd",
    saudacaoComNome: (nome) => `Hallo ${nome},`,
    saudacaoSemNome: "Hallo,",
    paragrafoPrincipal:
      "We bevestigen dat de bedenktijd van 7 dagen is verstreken en dat je Aresta Climb-account definitief is verwijderd.",
    paragrafoDadosRemovidos:
      "Alle gegevens die aan je account zijn gekoppeld — waaronder je profiel, profielfoto, beklimmingen, stemmen, opmerkingen en veiligheidswaarschuwingen — zijn permanent van onze servers verwijderd.",
    paragrafoRetorno:
      "Als je in de toekomst weer met ons wilt klimmen, kun je op elk moment een nieuw account aanmaken.",
    rodapeDuvidas:
      `Heb je vragen over privacy of gegevensbescherming? Beantwoord deze e-mail of neem contact op via ${EMAIL_CONTATO_ARESTA}.`,
    assinatura: "Het Aresta Climb-team",
  },
  ja: {
    assunto: "Aresta Climbアカウントが完全に削除されました",
    saudacaoComNome: (nome) => `${nome} 様`,
    saudacaoSemNome: "お客様",
    paragrafoPrincipal:
      "7日間の猶予期間が終了し、お客様のAresta Climbアカウントが完全に削除されたことをお知らせいたします。",
    paragrafoDadosRemovidos:
      "プロフィール、アバター画像、完登記録、評価投票、コメント、安全アラートを含むアカウントに関連するすべてのデータは、当社のサーバーから完全に削除されました。",
    paragrafoRetorno:
      "今後またクライミングでご一緒いただける際は、いつでも新しいアカウントを作成していただけます。",
    rodapeDuvidas:
      `プライバシーやデータ保護に関するご質問は、このメールへの返信または ${EMAIL_CONTATO_ARESTA} までお問い合わせください。`,
    assinatura: "Aresta Climb チーム",
  },
  ar: {
    assunto: "تم حذف حسابك في Aresta Climb نهائيًا",
    saudacaoComNome: (nome) => `مرحبًا ${nome}،`,
    saudacaoSemNome: "مرحبًا،",
    paragrafoPrincipal:
      "نؤكد انتهاء فترة السماح البالغة 7 أيام وحذف حسابك في Aresta Climb بشكل نهائي.",
    paragrafoDadosRemovidos:
      "تمت إزالة جميع البيانات المرتبطة بحسابك — بما في ذلك الملف الشخصي وصورة الحساب وسجل التسلق والتصويتات والتعليقات وتنبيهات السلامة — نهائيًا من خوادمنا.",
    paragrafoRetorno:
      "إذا رغبت في العودة إلى التسلق معنا مستقبلاً، يمكنك إنشاء حساب جديد في أي وقت.",
    rodapeDuvidas:
      `إذا كانت لديك أي استفسارات حول الخصوصية أو حماية البيانات، يُرجى الرد على هذه الرسالة أو التواصل عبر ${EMAIL_CONTATO_ARESTA}.`,
    assinatura: "فريق Aresta Climb",
  },
};

/**
 * Lista os códigos de idioma com template cadastrado (usado em CI para garantir paridade 1:1
 * com `IDIOMAS_OFICIAIS_ARESTA` de `aresta_api`).
 */
export function listarIdiomasTemplateEmail(): string[] {
  return Object.keys(COPIAS_POR_IDIOMA);
}

/**
 * Escapa caracteres especiais HTML (`&`, `<`, `>`, `"`, `'`) para interpolação segura
 * de nomes definidos pelo usuário dentro do corpo HTML do e-mail.
 */
export function escaparHtml(texto: string): string {
  return texto
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Resolve o código de idioma base suportado pelos templates de e-mail da PEA-0036:
 * - `null`/vazio -> `"pt"`
 * - idioma base contido nos 9 idiomas oficiais da PEA-0023 -> próprio idioma base
 * - qualquer outro idioma -> `"en"`
 */
export function resolverIdiomaEmailExclusao(
  idiomaPreferido: string | null | undefined,
): IdiomaOficialAresta {
  const limpo = idiomaPreferido?.trim() ?? "";
  if (!limpo) {
    return "pt";
  }
  const base = limpo.split("-")[0].toLowerCase();
  if (CONJUNTO_IDIOMAS_OFICIAIS.has(base)) {
    return base as IdiomaOficialAresta;
  }
  return "en";
}

/**
 * Renderiza assunto, HTML (com `lang`, `dir` e nome escapado) e texto puro do e-mail
 * de confirmação definitiva de exclusão no idioma resolvido do escalador.
 */
export function renderizarEmailConfirmacaoExclusao(opcoes: {
  autorNomePublico: string | null | undefined;
  idiomaPreferido: string | null | undefined;
}): EmailConfirmacaoExclusao {
  const idiomaResolvido = resolverIdiomaEmailExclusao(opcoes.idiomaPreferido);
  const copia = COPIAS_POR_IDIOMA[idiomaResolvido];
  const nomeLimpo = opcoes.autorNomePublico?.trim() ?? "";
  const direcao = idiomaResolvido === "ar" ? "rtl" : "ltr";

  const saudacaoTexto = nomeLimpo
    ? copia.saudacaoComNome(nomeLimpo)
    : copia.saudacaoSemNome;
  const saudacaoHtml = nomeLimpo
    ? copia.saudacaoComNome(escaparHtml(nomeLimpo))
    : copia.saudacaoSemNome;

  const texto = [
    saudacaoTexto,
    "",
    copia.paragrafoPrincipal,
    "",
    copia.paragrafoDadosRemovidos,
    "",
    copia.paragrafoRetorno,
    "",
    copia.rodapeDuvidas,
    "",
    copia.assinatura,
  ].join("\n");

  const html = `<!doctype html>
<html lang="${idiomaResolvido}" dir="${direcao}">
<head>
  <meta charset="utf-8">
  <title>${escaparHtml(copia.assunto)}</title>
</head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;line-height:1.6;color:#1f2937;max-width:600px;margin:0 auto;padding:24px;">
  <p>${saudacaoHtml}</p>
  <p>${escaparHtml(copia.paragrafoPrincipal)}</p>
  <p>${escaparHtml(copia.paragrafoDadosRemovidos)}</p>
  <p>${escaparHtml(copia.paragrafoRetorno)}</p>
  <p style="font-size:13px;color:#4b5563;">${escaparHtml(copia.rodapeDuvidas)}</p>
  <p><strong>${escaparHtml(copia.assinatura)}</strong></p>
</body>
</html>`;

  return {
    idiomaResolvido,
    assunto: copia.assunto,
    html,
    texto,
  };
}

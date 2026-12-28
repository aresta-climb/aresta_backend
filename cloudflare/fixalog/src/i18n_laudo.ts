// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  CATALOGO_IDIOMAS_OFICIAIS_ARESTA,
  IDIOMAS_OFICIAIS_ARESTA,
  type IdiomaOficialAresta,
  type MetadadosIdiomaAresta,
} from "../../../aresta_api/openapi/generated/ts/idiomas_oficiais.ts";

const CONJUNTO_IDIOMAS_OFICIAIS = new Set<string>(IDIOMAS_OFICIAIS_ARESTA);
const MAPA_METADADOS_IDIOMA = new Map<IdiomaOficialAresta, MetadadosIdiomaAresta>(
  CATALOGO_IDIOMAS_OFICIAIS_ARESTA.map((item) => [item.codigo_base, item]),
);
const REGEX_BCP47_SEGURO = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const IDIOMAS_BASE_RTL = new Set(["ar", "he", "fa", "ur"]);

export type ModoIdiomaRequisicaoLaudo = "q" | "al" | "auto";

export interface ResolucaoIdiomaRequisicaoLaudo {
  modo: ModoIdiomaRequisicaoLaudo;
  idioma: IdiomaOficialAresta | null;
  variarPorAcceptLanguage: boolean;
}

export interface MetadadosIdiomaXhtml {
  idiomaEpubBruto: string | null;
  mioloLang: string;
  mioloDir: "ltr" | "rtl";
  possuiLangNoXhtml: boolean;
}

export interface DicionarioLaudoFixalog {
  protocoloMaterial: string;
  protocoloManutencao: string;
  seloIntegro: string;
  atestadoOidc: (provedor: string) => string;
  rotuloAutor: string;
  rotuloVersoes: string;
  rotuloChaveEcdsa: string;
  desdeData: (dataHtml: string) => string;
  formatarContagemLaudos: (total: number) => string;
  baixarEpub: string;
  exportarPdf: string;
  formatarResumoMidias: (fotos: number, videos: number) => string;
  descricaoOgAssinado: (versao: number) => string;
  rotuloSeletorIdioma: string;
  rotuloListaIdiomas: string;
  emAnaliseTituloAba: (titulo: string, versao: number) => string;
  emAnaliseSelo: (versao: number) => string;
  emAnaliseTitulo: string;
  emAnaliseParagrafo1: (tituloHtml: string) => string;
  emAnaliseParagrafo2: string;
  emAnaliseAutorVerificado: string;
  erro400Titulo: string;
  erro400Descricao: string;
  erro404LaudoTitulo: string;
  erro404LaudoDescricao: string;
  erro404VersaoTitulo: string;
  erro404VersaoDescricao: string;
  erro451Titulo: string;
  erro451Descricao: string;
  rotuloCodigoErro: (status: number) => string;
}

const DICIONARIOS_LAUDO_FIXALOG: Record<IdiomaOficialAresta, DicionarioLaudoFixalog> = {
  pt: {
    protocoloMaterial: "Cadastro Técnico de Material",
    protocoloManutencao: "Laudo de Manutenção de Ferragens",
    seloIntegro: "✓ Assinatura XML-DSig ECDSA P-256 Íntegra",
    atestadoOidc: (p) => `Atestado OIDC (${p}) Verificado`,
    rotuloAutor: "Autor",
    rotuloVersoes: "Versões:",
    rotuloChaveEcdsa: "Chave ECDSA:",
    desdeData: (d) => `desde ${d}`,
    formatarContagemLaudos: (n) => `${n} laudo(s) assinado(s) por esta chave`,
    baixarEpub: "Baixar .epub Assinado",
    exportarPdf: "Exportar PDF / Imprimir",
    formatarResumoMidias: (f, v) => `${f} foto(s), ${v} vídeo(s)`,
    descricaoOgAssinado: (ver) => `Assinado digitalmente ECDSA P-256 (Fixalog v${ver})`,
    rotuloSeletorIdioma: "Selecionar idioma",
    rotuloListaIdiomas: "Idiomas disponíveis",
    emAnaliseTituloAba: (t, v) => `Em análise: ${t} — Fixalog v${v}`,
    emAnaliseSelo: (v) => `Processando Laudo v${v}`,
    emAnaliseTitulo: "Laudo em verificação automática de segurança",
    emAnaliseParagrafo1: (t) =>
      `O pacote pericial <strong>${t}</strong> já teve sua assinatura digital ECDSA P-256 validada e está passando pela verificação automática de mídias.`,
    emAnaliseParagrafo2:
      "Esta página será atualizada automaticamente assim que o laudo estiver disponível (geralmente em poucos segundos).",
    emAnaliseAutorVerificado: "Autor verificado",
    erro400Titulo: "Endereço de laudo inválido",
    erro400Descricao: "O identificador ou parâmetro de versão informado na URL é inválido.",
    erro404LaudoTitulo: "Laudo não encontrado",
    erro404LaudoDescricao: "O laudo técnico solicitado não existe ou foi removido pelo autor.",
    erro404VersaoTitulo: "Versão do laudo não encontrada",
    erro404VersaoDescricao: "A versão especificada deste laudo não existe.",
    erro451Titulo: "Laudo indisponível por segurança",
    erro451Descricao: "Laudo bloqueado ou suspenso por violação dos termos de segurança.",
    rotuloCodigoErro: (s) => `HTTP ${s} · Fixalog`,
  },
  en: {
    protocoloMaterial: "Technical Material Registration",
    protocoloManutencao: "Hardware Maintenance Report",
    seloIntegro: "✓ Valid XML-DSig ECDSA P-256 Signature",
    atestadoOidc: (p) => `Verified OIDC Attestation (${p})`,
    rotuloAutor: "Author",
    rotuloVersoes: "Versions:",
    rotuloChaveEcdsa: "ECDSA Key:",
    desdeData: (d) => `since ${d}`,
    formatarContagemLaudos: (n) => `${n} report(s) signed by this key`,
    baixarEpub: "Download Signed .epub",
    exportarPdf: "Export PDF / Print",
    formatarResumoMidias: (f, v) => `${f} photo(s), ${v} video(s)`,
    descricaoOgAssinado: (ver) => `Digitally signed ECDSA P-256 (Fixalog v${ver})`,
    rotuloSeletorIdioma: "Select language",
    rotuloListaIdiomas: "Available languages",
    emAnaliseTituloAba: (t, v) => `Under review: ${t} — Fixalog v${v}`,
    emAnaliseSelo: (v) => `Processing Report v${v}`,
    emAnaliseTitulo: "Report undergoing automated safety check",
    emAnaliseParagrafo1: (t) =>
      `The technical package <strong>${t}</strong> passed ECDSA P-256 digital signature verification and is undergoing automated media safety checks.`,
    emAnaliseParagrafo2:
      "This page will refresh automatically as soon as the report becomes available (usually within seconds).",
    emAnaliseAutorVerificado: "Verified author",
    erro400Titulo: "Invalid report URL",
    erro400Descricao: "The report identifier or version parameter in the URL is invalid.",
    erro404LaudoTitulo: "Report not found",
    erro404LaudoDescricao: "The requested technical report does not exist or was removed by its author.",
    erro404VersaoTitulo: "Report version not found",
    erro404VersaoDescricao: "The requested version of this report does not exist.",
    erro451Titulo: "Report unavailable for safety reasons",
    erro451Descricao: "This report has been blocked or suspended due to a safety policy violation.",
    rotuloCodigoErro: (s) => `HTTP ${s} · Fixalog`,
  },
  es: {
    protocoloMaterial: "Registro Técnico de Material",
    protocoloManutencao: "Informe de Mantenimiento de Anclajes",
    seloIntegro: "✓ Firma XML-DSig ECDSA P-256 Íntegra",
    atestadoOidc: (p) => `Atestación OIDC (${p}) Verificada`,
    rotuloAutor: "Autor",
    rotuloVersoes: "Versiones:",
    rotuloChaveEcdsa: "Clave ECDSA:",
    desdeData: (d) => `desde ${d}`,
    formatarContagemLaudos: (n) => `${n} informe(s) firmado(s) con esta clave`,
    baixarEpub: "Descargar .epub Firmado",
    exportarPdf: "Exportar PDF / Imprimir",
    formatarResumoMidias: (f, v) => `${f} foto(s), ${v} video(s)`,
    descricaoOgAssinado: (ver) => `Firmado digitalmente ECDSA P-256 (Fixalog v${ver})`,
    rotuloSeletorIdioma: "Seleccionar idioma",
    rotuloListaIdiomas: "Idiomas disponibles",
    emAnaliseTituloAba: (t, v) => `En revisión: ${t} — Fixalog v${v}`,
    emAnaliseSelo: (v) => `Procesando Informe v${v}`,
    emAnaliseTitulo: "Informe en verificación automática de seguridad",
    emAnaliseParagrafo1: (t) =>
      `El paquete técnico <strong>${t}</strong> ya validó su firma digital ECDSA P-256 y está pasando por la verificación automática de medios.`,
    emAnaliseParagrafo2:
      "Esta página se actualizará automáticamente en cuanto el informe esté disponible (normalmente en pocos segundos).",
    emAnaliseAutorVerificado: "Autor verificado",
    erro400Titulo: "Dirección de informe no válida",
    erro400Descricao: "El identificador o parámetro de versión indicado en la URL no es válido.",
    erro404LaudoTitulo: "Informe no encontrado",
    erro404LaudoDescricao: "El informe técnico solicitado no existe o fue eliminado por su autor.",
    erro404VersaoTitulo: "Versión del informe no encontrada",
    erro404VersaoDescricao: "La versión solicitada de este informe no existe.",
    erro451Titulo: "Informe no disponible por seguridad",
    erro451Descricao: "Informe bloqueado o suspendido por incumplimiento de los términos de seguridad.",
    rotuloCodigoErro: (s) => `HTTP ${s} · Fixalog`,
  },
  fr: {
    protocoloMaterial: "Fiche Technique de Matériel",
    protocoloManutencao: "Rapport de Maintenance d'Équipement",
    seloIntegro: "✓ Signature XML-DSig ECDSA P-256 Intègre",
    atestadoOidc: (p) => `Attestation OIDC (${p}) Vérifiée`,
    rotuloAutor: "Auteur",
    rotuloVersoes: "Versions :",
    rotuloChaveEcdsa: "Clé ECDSA :",
    desdeData: (d) => `depuis ${d}`,
    formatarContagemLaudos: (n) => `${n} rapport(s) signé(s) par cette clé`,
    baixarEpub: "Télécharger l'.epub Signé",
    exportarPdf: "Exporter PDF / Imprimer",
    formatarResumoMidias: (f, v) => `${f} photo(s), ${v} vidéo(s)`,
    descricaoOgAssinado: (ver) => `Signé numériquement ECDSA P-256 (Fixalog v${ver})`,
    rotuloSeletorIdioma: "Choisir la langue",
    rotuloListaIdiomas: "Langues disponibles",
    emAnaliseTituloAba: (t, v) => `En cours d'analyse : ${t} — Fixalog v${v}`,
    emAnaliseSelo: (v) => `Traitement du Rapport v${v}`,
    emAnaliseTitulo: "Rapport en vérification automatique de sécurité",
    emAnaliseParagrafo1: (t) =>
      `Le dossier technique <strong>${t}</strong> a déjà validé sa signature numérique ECDSA P-256 et fait l'objet d'une vérification automatique des médias.`,
    emAnaliseParagrafo2:
      "Cette page s'actualisera automatiquement dès que le rapport sera disponible (généralement en quelques secondes).",
    emAnaliseAutorVerificado: "Auteur vérifié",
    erro400Titulo: "Adresse de rapport invalide",
    erro400Descricao: "L'identifiant ou le paramètre de version indiqué dans l'URL est invalide.",
    erro404LaudoTitulo: "Rapport introuvable",
    erro404LaudoDescricao: "Le rapport technique demandé n'existe pas ou a été supprimé par son auteur.",
    erro404VersaoTitulo: "Version du rapport introuvable",
    erro404VersaoDescricao: "La version spécifiée de ce rapport n'existe pas.",
    erro451Titulo: "Rapport indisponible pour des raisons de sécurité",
    erro451Descricao: "Ce rapport a été bloqué ou suspendu pour violation des règles de sécurité.",
    rotuloCodigoErro: (s) => `HTTP ${s} · Fixalog`,
  },
  de: {
    protocoloMaterial: "Technische Materialregistrierung",
    protocoloManutencao: "Haken-Wartungsbericht",
    seloIntegro: "✓ Gültige XML-DSig ECDSA P-256 Signatur",
    atestadoOidc: (p) => `Verifizierte OIDC-Bestätigung (${p})`,
    rotuloAutor: "Autor",
    rotuloVersoes: "Versionen:",
    rotuloChaveEcdsa: "ECDSA-Schlüssel:",
    desdeData: (d) => `seit ${d}`,
    formatarContagemLaudos: (n) => `${n} Bericht(e) mit diesem Schlüssel signiert`,
    baixarEpub: "Signierte .epub herunterladen",
    exportarPdf: "PDF exportieren / Drucken",
    formatarResumoMidias: (f, v) => `${f} Foto(s), ${v} Video(s)`,
    descricaoOgAssinado: (ver) => `Digital signiert ECDSA P-256 (Fixalog v${ver})`,
    rotuloSeletorIdioma: "Sprache wählen",
    rotuloListaIdiomas: "Verfügbare Sprachen",
    emAnaliseTituloAba: (t, v) => `In Prüfung: ${t} — Fixalog v${v}`,
    emAnaliseSelo: (v) => `Bericht v${v} wird verarbeitet`,
    emAnaliseTitulo: "Bericht in automatischer Sicherheitsprüfung",
    emAnaliseParagrafo1: (t) =>
      `Das Gutachtenpaket <strong>${t}</strong> hat die digitale ECDSA-P-256-Signaturprüfung bestanden und durchläuft nun die automatische Medienprüfung.`,
    emAnaliseParagrafo2:
      "Diese Seite wird automatisch aktualisiert, sobald der Bericht verfügbar ist (in der Regel innerhalb weniger Sekunden).",
    emAnaliseAutorVerificado: "Verifizierter Autor",
    erro400Titulo: "Ungültige Berichtsadresse",
    erro400Descricao: "Die Kennung oder der Versionsparameter in der URL ist ungültig.",
    erro404LaudoTitulo: "Bericht nicht gefunden",
    erro404LaudoDescricao: "Der angeforderte technische Bericht existiert nicht oder wurde vom Autor entfernt.",
    erro404VersaoTitulo: "Berichtsversion nicht gefunden",
    erro404VersaoDescricao: "Die angegebene Version dieses Berichts existiert nicht.",
    erro451Titulo: "Bericht aus Sicherheitsgründen nicht verfügbar",
    erro451Descricao: "Dieser Bericht wurde wegen Verstoßes gegen die Sicherheitsrichtlinien gesperrt oder ausgesetzt.",
    rotuloCodigoErro: (s) => `HTTP ${s} · Fixalog`,
  },
  it: {
    protocoloMaterial: "Scheda Tecnica Materiale",
    protocoloManutencao: "Rapporto di Manutenzione Ancoraggi",
    seloIntegro: "✓ Firma XML-DSig ECDSA P-256 Integra",
    atestadoOidc: (p) => `Attestazione OIDC (${p}) Verificata`,
    rotuloAutor: "Autore",
    rotuloVersoes: "Versioni:",
    rotuloChaveEcdsa: "Chiave ECDSA:",
    desdeData: (d) => `dal ${d}`,
    formatarContagemLaudos: (n) => `${n} rapporto/i firmato/i da questa chiave`,
    baixarEpub: "Scarica .epub Firmato",
    exportarPdf: "Esporta PDF / Stampa",
    formatarResumoMidias: (f, v) => `${f} foto, ${v} video`,
    descricaoOgAssinado: (ver) => `Firmato digitalmente ECDSA P-256 (Fixalog v${ver})`,
    rotuloSeletorIdioma: "Seleziona lingua",
    rotuloListaIdiomas: "Lingue disponibili",
    emAnaliseTituloAba: (t, v) => `In analisi: ${t} — Fixalog v${v}`,
    emAnaliseSelo: (v) => `Elaborazione Rapporto v${v}`,
    emAnaliseTitulo: "Rapporto in verifica automatica di sicurezza",
    emAnaliseParagrafo1: (t) =>
      `Il pacchetto tecnico <strong>${t}</strong> ha superato la verifica della firma digitale ECDSA P-256 ed è in fase di controllo automatico dei media.`,
    emAnaliseParagrafo2:
      "Questa pagina si aggiornerà automaticamente non appena il rapporto sarà disponibile (di solito in pochi secondi).",
    emAnaliseAutorVerificado: "Autore verificato",
    erro400Titulo: "Indirizzo del rapporto non valido",
    erro400Descricao: "L'identificatore o il parametro di versione indicato nell'URL non è valido.",
    erro404LaudoTitulo: "Rapporto non trovato",
    erro404LaudoDescricao: "Il rapporto tecnico richiesto non esiste o è stato rimosso dall'autore.",
    erro404VersaoTitulo: "Versione del rapporto non trovata",
    erro404VersaoDescricao: "La versione specificata di questo rapporto non esiste.",
    erro451Titulo: "Rapporto non disponibile per motivi di sicurezza",
    erro451Descricao: "Rapporto bloccato o sospeso per violazione dei termini di sicurezza.",
    rotuloCodigoErro: (s) => `HTTP ${s} · Fixalog`,
  },
  nl: {
    protocoloMaterial: "Technische Materiaalregistratie",
    protocoloManutencao: "Onderhoudsrapport Klimankers",
    seloIntegro: "✓ Geldige XML-DSig ECDSA P-256 Handtekening",
    atestadoOidc: (p) => `Geverifieerde OIDC-verklaring (${p})`,
    rotuloAutor: "Auteur",
    rotuloVersoes: "Versies:",
    rotuloChaveEcdsa: "ECDSA-sleutel:",
    desdeData: (d) => `sinds ${d}`,
    formatarContagemLaudos: (n) => `${n} rapport(en) ondertekend met deze sleutel`,
    baixarEpub: "Ondertekende .epub downloaden",
    exportarPdf: "PDF exporteren / Afdrukken",
    formatarResumoMidias: (f, v) => `${f} foto('s), ${v} video('s)`,
    descricaoOgAssinado: (ver) => `Digitaal ondertekend ECDSA P-256 (Fixalog v${ver})`,
    rotuloSeletorIdioma: "Taal kiezen",
    rotuloListaIdiomas: "Beschikbare talen",
    emAnaliseTituloAba: (t, v) => `In controle: ${t} — Fixalog v${v}`,
    emAnaliseSelo: (v) => `Rapport v${v} wordt verwerkt`,
    emAnaliseTitulo: "Rapport ondergaat automatische veiligheidscontrole",
    emAnaliseParagrafo1: (t) =>
      `Het technische pakket <strong>${t}</strong> heeft de ECDSA P-256-handtekeningcontrole doorstaan en ondergaat nu de automatische mediacontrole.`,
    emAnaliseParagrafo2:
      "Deze pagina wordt automatisch vernieuwd zodra het rapport beschikbaar is (meestal binnen enkele seconden).",
    emAnaliseAutorVerificado: "Geverifieerde auteur",
    erro400Titulo: "Ongeldig rapportadres",
    erro400Descricao: "De opgegeven rapport-ID of versieparameter in de URL is ongeldig.",
    erro404LaudoTitulo: "Rapport niet gevonden",
    erro404LaudoDescricao: "Het opgevraagde technische rapport bestaat niet of is door de auteur verwijderd.",
    erro404VersaoTitulo: "Rapportversie niet gevonden",
    erro404VersaoDescricao: "De opgegeven versie van dit rapport bestaat niet.",
    erro451Titulo: "Rapport niet beschikbaar om veiligheidsredenen",
    erro451Descricao: "Dit rapport is geblokkeerd of opgeschort wegens schending van de veiligheidsvoorwaarden.",
    rotuloCodigoErro: (s) => `HTTP ${s} · Fixalog`,
  },
  ja: {
    protocoloMaterial: "技術資材登録レポート",
    protocoloManutencao: "アンカー保守点検レポート",
    seloIntegro: "✓ 有効な XML-DSig ECDSA P-256 署名",
    atestadoOidc: (p) => `OIDC 証明 (${p}) 検証済み`,
    rotuloAutor: "作成者",
    rotuloVersoes: "バージョン:",
    rotuloChaveEcdsa: "ECDSA 鍵:",
    desdeData: (d) => `${d} 以降`,
    formatarContagemLaudos: (n) => `この鍵で署名されたレポート ${n} 件`,
    baixarEpub: "署名済み .epub をダウンロード",
    exportarPdf: "PDF 出力 / 印刷",
    formatarResumoMidias: (f, v) => `写真 ${f} 枚・動画 ${v} 件`,
    descricaoOgAssinado: (ver) => `ECDSA P-256 電子署名済み (Fixalog v${ver})`,
    rotuloSeletorIdioma: "言語を選択",
    rotuloListaIdiomas: "利用可能な言語",
    emAnaliseTituloAba: (t, v) => `確認中: ${t} — Fixalog v${v}`,
    emAnaliseSelo: (v) => `レポート v${v} を処理中`,
    emAnaliseTitulo: "レポートの自動安全性チェックを実行中",
    emAnaliseParagrafo1: (t) =>
      `技術パッケージ <strong>${t}</strong> の ECDSA P-256 電子署名は検証済みで、現在メディアの自動安全性チェックを行っています。`,
    emAnaliseParagrafo2:
      "レポートが公開可能になると、このページは自動的に更新されます（通常は数秒で完了します）。",
    emAnaliseAutorVerificado: "検証済み作成者",
    erro400Titulo: "無効なレポートURL",
    erro400Descricao: "URL に指定されたレポートIDまたはバージョンパラメータが無効です。",
    erro404LaudoTitulo: "レポートが見つかりません",
    erro404LaudoDescricao: "指定された技術レポートは存在しないか、作成者によって削除されました。",
    erro404VersaoTitulo: "レポートのバージョンが見つかりません",
    erro404VersaoDescricao: "このレポートの指定されたバージョンは存在しません。",
    erro451Titulo: "安全上の理由により閲覧できません",
    erro451Descricao: "安全性ポリシー違反のため、このレポートはブロックまたは停止されています。",
    rotuloCodigoErro: (s) => `HTTP ${s} · Fixalog`,
  },
  ar: {
    protocoloMaterial: "التسجيل التقني للمعدات",
    protocoloManutencao: "تقرير صيانة نقاط التثبيت",
    seloIntegro: "✓ توقيع XML-DSig ECDSA P-256 سليم",
    atestadoOidc: (p) => `شهادة OIDC (${p}) موثّقة`,
    rotuloAutor: "المؤلف",
    rotuloVersoes: "الإصدارات:",
    rotuloChaveEcdsa: "مفتاح ECDSA:",
    desdeData: (d) => `منذ ${d}`,
    formatarContagemLaudos: (n) => `${n} تقرير موقّع بهذا المفتاح`,
    baixarEpub: "تنزيل ملف .epub الموقّع",
    exportarPdf: "تصدير PDF / طباعة",
    formatarResumoMidias: (f, v) => `${f} صورة، ${v} فيديو`,
    descricaoOgAssinado: (ver) => `موقّع رقميًا بتقنية ECDSA P-256 (Fixalog v${ver})`,
    rotuloSeletorIdioma: "اختيار اللغة",
    rotuloListaIdiomas: "اللغات المتاحة",
    emAnaliseTituloAba: (t, v) => `قيد الفحص: ${t} — Fixalog v${v}`,
    emAnaliseSelo: (v) => `جارٍ معالجة التقرير v${v}`,
    emAnaliseTitulo: "التقرير قيد الفحص التلقائي للسلامة",
    emAnaliseParagrafo1: (t) =>
      `اجتازت الحزمة التقنية <strong>${t}</strong> التحقق من التوقيع الرقمي ECDSA P-256 وتخضع الآن للفحص التلقائي للوسائط.`,
    emAnaliseParagrafo2:
      "سيتم تحديث هذه الصفحة تلقائيًا بمجرد توفر التقرير (عادةً خلال بضع ثوانٍ).",
    emAnaliseAutorVerificado: "المؤلف الموثّق",
    erro400Titulo: "رابط التقرير غير صالح",
    erro400Descricao: "معرّف التقرير أو معامل الإصدار المحدد في الرابط غير صالح.",
    erro404LaudoTitulo: "التقرير غير موجود",
    erro404LaudoDescricao: "التقرير التقني المطلوب غير موجود أو تم حذفه بواسطة المؤلف.",
    erro404VersaoTitulo: "إصدار التقرير غير موجود",
    erro404VersaoDescricao: "الإصدار المحدد من هذا التقرير غير موجود.",
    erro451Titulo: "التقرير غير متاح لأسباب تتعلق بالسلامة",
    erro451Descricao: "تم حظر هذا التقرير أو تعليقه بسبب مخالفة شروط السلامة.",
    rotuloCodigoErro: (s) => `HTTP ${s} · Fixalog`,
  },
};

export function listarIdiomasDicionarioLaudo(): readonly IdiomaOficialAresta[] {
  return Object.keys(DICIONARIOS_LAUDO_FIXALOG) as IdiomaOficialAresta[];
}

export function obterDicionarioLaudo(
  idioma: IdiomaOficialAresta,
): DicionarioLaudoFixalog {
  return DICIONARIOS_LAUDO_FIXALOG[idioma];
}

export function obterMetadadosIdiomaLaudo(
  idioma: IdiomaOficialAresta,
): MetadadosIdiomaAresta {
  return MAPA_METADADOS_IDIOMA.get(idioma)!;
}

/**
 * Normaliza uma tag de idioma para um dos 9 códigos base oficiais da Aresta,
 * retornando `null` quando vazia ou não suportada.
 */
export function normalizarIdiomaOficial(
  tag: string | null | undefined,
): IdiomaOficialAresta | null {
  const limpo = tag?.trim() ?? "";
  if (!limpo) {
    return null;
  }
  const base = limpo.split(/[-_]/)[0].toLowerCase();
  return CONJUNTO_IDIOMAS_OFICIAIS.has(base) ? (base as IdiomaOficialAresta) : null;
}

/**
 * Negocia o melhor idioma oficial suportado a partir do cabeçalho HTTP `Accept-Language`
 * segundo a RFC 9110 (ordenação decrescente por `q`-value, descartando `q=0` e preservando empates).
 */
export function negociarIdiomaAcceptLanguage(
  cabecalho: string | null | undefined,
): IdiomaOficialAresta | null {
  const texto = cabecalho?.trim() ?? "";
  if (!texto) {
    return null;
  }

  const candidatos: Array<{ idioma: IdiomaOficialAresta; q: number; indice: number }> = [];
  const entradas = texto.split(",");

  for (let i = 0; i < entradas.length; i++) {
    const pedacos = entradas[i].split(";").map((p) => p.trim()).filter(Boolean);
    if (pedacos.length === 0) {
      continue;
    }
    const tag = pedacos[0];
    if (tag === "*") {
      continue;
    }
    const idioma = normalizarIdiomaOficial(tag);
    if (!idioma) {
      continue;
    }
    let q = 1;
    let qValido = true;
    for (let j = 1; j < pedacos.length; j++) {
      const m = /^q=(.+)$/i.exec(pedacos[j]);
      if (m) {
        const valor = Number(m[1].trim());
        if (Number.isNaN(valor) || valor < 0 || valor > 1) {
          qValido = false;
        } else {
          q = valor;
        }
        break;
      }
    }
    if (!qValido || q === 0) {
      continue;
    }
    candidatos.push({ idioma, q, indice: i });
  }

  if (candidatos.length === 0) {
    return null;
  }
  candidatos.sort((a, b) => (b.q !== a.q ? b.q - a.q : a.indice - b.indice));
  return candidatos[0].idioma;
}

function validarTagBcp47Segura(bruta: string | null | undefined): string | null {
  const limpo = bruta?.trim().replaceAll("_", "-") ?? "";
  return REGEX_BCP47_SEGURO.test(limpo) ? limpo : null;
}

function inferirDirecaoPorIdioma(tagBcp47: string): "ltr" | "rtl" {
  const base = tagBcp47.split("-")[0].toLowerCase();
  return IDIOMAS_BASE_RTL.has(base) ? "rtl" : "ltr";
}

/**
 * Extrai `lang` (validado contra regex BCP 47) e `dir` prioritariamente da tag `<html>`
 * do XHTML assinado por XML-DSig, recorrendo a `<dc:language>` de `content.opf` somente
 * como fallback quando o XHTML não declarar idioma.
 */
export function extrairIdiomaEDirecaoXhtml(
  xhtml: string,
  fallbackOpfXml?: string | null,
): MetadadosIdiomaXhtml {
  const matchTagHtml = xhtml.match(/<html\b([^>]*)>/i);
  const attrsHtml = matchTagHtml ? matchTagHtml[1] : "";

  const matchLangXhtml = attrsHtml.match(
    /(?:^|\s)(?:xml:)?lang\s*=\s*(?:"([^"]*)"|'([^']*)')/i,
  );
  const langXhtml = validarTagBcp47Segura(
    matchLangXhtml ? (matchLangXhtml[1] ?? matchLangXhtml[2]) : null,
  );

  const matchDirXhtml = attrsHtml.match(
    /(?:^|\s)dir\s*=\s*(?:"(ltr|rtl)"|'(ltr|rtl)')/i,
  );
  const dirExplicitoXhtml = matchDirXhtml
    ? ((matchDirXhtml[1] ?? matchDirXhtml[2]).toLowerCase() as "ltr" | "rtl")
    : null;

  let idiomaEpubBruto = langXhtml;
  if (!idiomaEpubBruto && fallbackOpfXml) {
    const matchDcLang = fallbackOpfXml.match(
      /<dc:language\b[^>]*>([^<]+)<\/dc:language>/i,
    );
    idiomaEpubBruto = validarTagBcp47Segura(matchDcLang ? matchDcLang[1] : null);
  }

  const mioloLang = idiomaEpubBruto ?? "pt-BR";
  const mioloDir = dirExplicitoXhtml ?? inferirDirecaoPorIdioma(mioloLang);

  return {
    idiomaEpubBruto,
    mioloLang,
    mioloDir,
    possuiLangNoXhtml: Boolean(langXhtml),
  };
}

/**
 * Resolve o modo de negociação da requisição HTTP (`q` para `?lang=`, `al` para
 * `Accept-Language` ou `auto` quando dependerá do idioma do EPUB / fallback `pt`).
 */
export function resolverIdiomaRequisicao(opcoes: {
  queryLang: string | null | undefined;
  acceptLanguage: string | null | undefined;
}): ResolucaoIdiomaRequisicaoLaudo {
  const queryOficial = normalizarIdiomaOficial(opcoes.queryLang);
  if (queryOficial) {
    return {
      modo: "q",
      idioma: queryOficial,
      variarPorAcceptLanguage: false,
    };
  }
  const acceptOficial = negociarIdiomaAcceptLanguage(opcoes.acceptLanguage);
  if (acceptOficial) {
    return {
      modo: "al",
      idioma: acceptOficial,
      variarPorAcceptLanguage: true,
    };
  }
  return {
    modo: "auto",
    idioma: null,
    variarPorAcceptLanguage: true,
  };
}

/**
 * Conclui a cascata de resolução da casca aplicando idioma nativo do EPUB e fallback `"pt"`.
 */
export function resolverIdiomaCascaLaudo(
  resolucaoReq: ResolucaoIdiomaRequisicaoLaudo,
  idiomaEpubBruto: string | null | undefined,
): IdiomaOficialAresta {
  if (resolucaoReq.idioma) {
    return resolucaoReq.idioma;
  }
  return normalizarIdiomaOficial(idiomaEpubBruto) ?? "pt";
}

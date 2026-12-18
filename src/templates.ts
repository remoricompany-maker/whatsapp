export const MESSAGE_KINDS = [
  "text",
  "otp",
  "transaction",
  "contribution",
  "shares",
  "loan",
  "repayment",
  "withdrawal",
  "announcement",
] as const;

export type MessageKind = (typeof MESSAGE_KINDS)[number];

export type MessageTemplateFields = {
  body?: string;
  code?: string;
  amount?: number | string;
  currency?: string;
  reference?: string;
  groupName?: string;
  title?: string;
  status?: string;
  purpose?: "verify_phone" | "reset_password";
};

function money(fields: MessageTemplateFields): string {
  const amount = fields.amount;
  if (amount === undefined || amount === null || amount === "") return "";
  return `${fields.currency ?? "TZS"} ${Number(amount).toLocaleString("sw-TZ")}`;
}

export function buildMessage(kind: MessageKind, fields: MessageTemplateFields): string {
  if (kind !== "otp" && fields.body?.trim()) return fields.body.trim();

  const group = fields.groupName ? ` kwa kikundi ${fields.groupName}` : "";
  const reference = fields.reference ? ` Rejea: ${fields.reference}.` : "";

  switch (kind) {
    case "otp": {
      const code = fields.code ?? "";
      if (fields.purpose === "reset_password") {
        return [
          "🔐 *Ombi la kubadilisha nenosiri*",
          "",
          `Msimbo wako wa uthibitisho ni *${code}*.`,
          "⏳ Unaisha baada ya dakika 10.",
          "⚠️ Ikiwa hukuomba kubadilisha nenosiri, puuza ujumbe huu. Usimpe mtu yeyote msimbo wako.",
        ].join("\n");
      }
      if (fields.purpose === "verify_phone") {
        return [
          "👋 *Karibu VICOBA Kidigitali!*",
          "",
          `Thibitisha namba yako kwa msimbo huu: *${code}*.`,
          "⏳ Unaisha baada ya dakika 10.",
          "🔒 Usishiriki msimbo huu na mtu yeyote.",
        ].join("\n");
      }
      return `🔐 Msimbo wako wa VICOBA Kidigitali ni *${code}*. Unaisha baada ya dakika 10. Usimpe mtu yeyote.`;
    }
    case "contribution":
      return `Mchango wako ${money(fields)} umerekodiwa${group}. Asante.${reference}`;
    case "shares":
      return `Ununuzi wa hisa ${money(fields)} umerekodiwa${group}. Asante.${reference}`;
    case "loan":
      return `Taarifa ya mkopo${group}: ${fields.status ?? "imesasishwa"}. ${money(fields)}.${reference}`;
    case "repayment":
      return `Marejesho ya mkopo ${money(fields)} yamepokelewa${group}. Asante.${reference}`;
    case "withdrawal":
      return `Ombi la kutoa fedha ${money(fields)} limepokelewa.${reference}`;
    case "transaction":
      return `Muamala wako ${money(fields)} umesasishwa.${reference}`;
    case "announcement":
      return `${fields.title ?? "Taarifa kutoka VICOBA Kidigitali"}\n\n${fields.body ?? ""}${reference}`.trim();
    case "text":
    default:
      return fields.body?.trim() ?? "";
  }
}

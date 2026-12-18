const TANZANIA_E164 = /^\+255[67]\d{8}$/;

export function normalizeTanzanianPhone(value: string): string | null {
  const compact = value.trim().replace(/[\s()-]/g, "");
  if (!compact) return null;

  let normalized: string;
  if (compact.startsWith("+255")) {
    normalized = compact;
  } else if (compact.startsWith("255")) {
    normalized = `+${compact}`;
  } else if (compact.startsWith("0")) {
    normalized = `+255${compact.slice(1)}`;
  } else if (/^[67]\d{8}$/.test(compact)) {
    normalized = `+255${compact}`;
  } else {
    normalized = compact;
  }

  return TANZANIA_E164.test(normalized) ? normalized : null;
}

export function toWhatsAppJid(phoneE164: string): string {
  if (!TANZANIA_E164.test(phoneE164)) {
    throw new Error("Invalid E.164 phone number.");
  }
  return `${phoneE164.slice(1)}@s.whatsapp.net`;
}

export function maskPhone(phoneE164: string): string {
  if (phoneE164.length < 8) return "***";
  return `${phoneE164.slice(0, 5)}••••${phoneE164.slice(-3)}`;
}

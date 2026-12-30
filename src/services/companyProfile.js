// companyProfile.js — business name shown in WhatsApp message headers.
// Kept in localStorage (not the synced dataService stores) since it's a
// single cosmetic value, not a record type — no need for IndexedDB/
// Supabase plumbing just for one string.

const KEY = "amihem_crm_company_name";
const DEFAULT_NAME = "Navkar Fabrics";

export function getCompanyName() {
  try {
    return localStorage.getItem(KEY) || DEFAULT_NAME;
  } catch {
    return DEFAULT_NAME;
  }
}

export function setCompanyName(name) {
  try {
    localStorage.setItem(KEY, name || DEFAULT_NAME);
  } catch {
    // localStorage unavailable — silently ignore, falls back to default
  }
}

// Header printed on the Indent / Order form PDF (the agency's own letterhead). Defaults follow the printed indent book.
const HDR_KEY = "amihem_crm_indent_header";
export const DEFAULT_INDENT_HEADER = {
  name: "RP Agency / Rajeev K Jain",
  tagline: "INDENTING AGENT",
  address: "9/1644, Chinar Complex, 1st Floor, Gandhi Nagar, Delhi-110031",
  contact: "rajeevzan@gmail.com, 8506063000",
};
export function getIndentHeader() {
  try {
    return { ...DEFAULT_INDENT_HEADER, ...(JSON.parse(localStorage.getItem(HDR_KEY)) || {}) };
  } catch {
    return { ...DEFAULT_INDENT_HEADER };
  }
}
export function setIndentHeader(h) {
  try {
    localStorage.setItem(HDR_KEY, JSON.stringify({ ...DEFAULT_INDENT_HEADER, ...h }));
  } catch {
    // localStorage unavailable — header falls back to the default
  }
}

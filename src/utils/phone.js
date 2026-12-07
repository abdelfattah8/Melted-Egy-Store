// Egyptian mobile numbers are stored in ONE format: 11 digits starting with 01
// (e.g. 01030644972). Firestore rules reject anything else, so every form normalizes
// before validating/saving: "+20 10 3064 4972", "0020-10-3064-4972", "٠١٠٣٠٦٤٤٩٧٢"
// all become "01030644972".

export function normalizeEgyptPhone(raw) {
  let p = String(raw ?? '')
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660))   // Arabic-Indic digits
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x06F0))   // Eastern Arabic-Indic digits
    .replace(/[\s\-().]/g, '')
  if (p.startsWith('+20'))                     p = '0' + p.slice(3)
  else if (p.startsWith('0020'))               p = '0' + p.slice(4)
  else if (p.startsWith('20') && p.length === 12) p = '0' + p.slice(2)
  return p
}

export function isValidEgyptPhone(p) {
  return /^01\d{9}$/.test(p)
}

export const PHONE_ERROR = 'Enter a valid Egyptian mobile number, e.g. 01012345678 or +20 10 1234 5678'

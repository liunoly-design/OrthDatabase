const exactDi = /^[A-Za-z0-9+./%$*-]{1,100}$/;
const aimPrefix = /^\](?:C1|d2|Q3)/;

/** @param {string} gtin */
function validGtin(gtin) {
  const digits = Array.from(gtin, Number);
  return digits.reduce((sum, digit, index) => sum + digit * (index % 2 === 0 ? 3 : 1), 0) % 10 === 0;
}

/** Return only the lookup DI. Production identifiers stay on the device. @param {string} value */
function scannedDi(value) {
  const text = value.trim();
  if (!text || text.length > 512 || text.includes("://")) return null;
  const gs1 = text.replace(aimPrefix, "");
  const formatted = /^\(01\)(\d{14})(?=$|\(\d{2,4}\))/.exec(gs1);
  const machine = /^01(\d{14})(?=$|\x1d|10|11|13|15|17|21|30|240|241|250|251)/.exec(gs1);
  const gtin = formatted?.[1] ?? machine?.[1];
  if (gtin) return validGtin(gtin) ? gtin : null;
  if (gs1 !== text || /^01\d{14}/.test(text) || text.startsWith("+") && text.includes("/")) return null;
  return exactDi.test(text) ? text : null;
}

module.exports = { scannedDi };

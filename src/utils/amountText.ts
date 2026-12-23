/**
 * Cleans what's typed or pasted into an amount field. When a pasted amount
 * could be read two ways, it's read as the smaller one.
 */

/** 1,234.50 or 1,234,567: commas that can only be thousands separators. */
const GROUPED = /^\d{1,3}(,\d{3})+\.\d*$|^\d{1,3}(,\d{3}){2,}$/;

/** Whole numbers (sats). Pasting "100.50" gives 100, not 10050. */
export function wholeAmountText(text: string, maxLength: number): string {
  const value = text.trim().replace(/,(?=\d{3}(\D|$))/g, "");
  return value.split(/[.,]/)[0].replace(/\D/g, "").slice(0, maxLength);
}

/** Decimals (USDB): digits and one point. A comma works as the point, too. */
export function decimalAmountText(text: string, maxLength: number): string {
  let value = text.replace(/[^\d.,]/g, "");
  if (GROUPED.test(value)) value = value.replace(/,/g, "");
  value = value.replace(/,/g, ".");
  const [whole, ...rest] = value.split(".");
  return (rest.length ? `${whole}.${rest[0]}` : whole).slice(0, maxLength);
}
